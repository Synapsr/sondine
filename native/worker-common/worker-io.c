// worker-io: see worker-io.h. Moved from native/transcribe-worker, unchanged
// in behaviour, so both of Sondine's own workers read and write the protocol
// the same way.
#include "worker-io.h"

#include <ctype.h>
#include <errno.h>
#include <math.h>
#include <pthread.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

static const char * worker_name = "sondine-worker";

void worker_io_set_name(const char * name) { worker_name = name; }

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

static void buf_reserve(buf_t * b, size_t extra) {
    if (b->len + extra + 1 <= b->cap) return;
    size_t cap = b->cap == 0 ? 256 : b->cap;
    while (cap < b->len + extra + 1) cap *= 2;
    char * data = realloc(b->data, cap);
    if (data == NULL) {
        fprintf(stderr, "%s: out of memory\n", worker_name);
        _exit(1);
    }
    b->data = data;
    b->cap  = cap;
}

void buf_put(buf_t * b, const char * s, size_t n) {
    buf_reserve(b, n);
    memcpy(b->data + b->len, s, n);
    b->len += n;
    b->data[b->len] = '\0';
}

void buf_str(buf_t * b, const char * s) { buf_put(b, s, strlen(s)); }

void buf_printf(buf_t * b, const char * fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    char    small[128];
    int     n = vsnprintf(small, sizeof small, fmt, ap);
    va_end(ap);
    if (n < 0) return;
    if ((size_t) n < sizeof small) {
        buf_put(b, small, (size_t) n);
        return;
    }
    buf_reserve(b, (size_t) n);
    va_start(ap, fmt);
    vsnprintf(b->data + b->len, (size_t) n + 1, fmt, ap);
    va_end(ap);
    b->len += (size_t) n;
}

/** Length of the valid UTF-8 sequence at s (at most n bytes), or 0. */
static size_t utf8_sequence(const unsigned char * s, size_t n) {
    unsigned char c = s[0];
    size_t        len;
    uint32_t      cp;
    if (c < 0x80) return 1;
    if (c >= 0xC2 && c <= 0xDF) {
        len = 2;
        cp  = c & 0x1F;
    } else if (c >= 0xE0 && c <= 0xEF) {
        len = 3;
        cp  = c & 0x0F;
    } else if (c >= 0xF0 && c <= 0xF4) {
        len = 4;
        cp  = c & 0x07;
    } else {
        return 0;
    }
    if (n < len) return 0;
    for (size_t i = 1; i < len; i++) {
        if ((s[i] & 0xC0) != 0x80) return 0;
        cp = (cp << 6) | (s[i] & 0x3F);
    }
    if ((len == 3 && cp < 0x800) || (len == 4 && (cp < 0x10000 || cp > 0x10FFFF))) return 0;
    if (cp >= 0xD800 && cp <= 0xDFFF) return 0;
    return len;
}

/** A JSON string; invalid UTF-8 (a token cut inside a character) becomes U+FFFD. */
void buf_json_string(buf_t * b, const char * s) {
    buf_put(b, "\"", 1);
    const unsigned char * p = (const unsigned char *) (s == NULL ? "" : s);
    size_t                n = strlen((const char *) p);
    for (size_t i = 0; i < n;) {
        unsigned char c = p[i];
        if (c == '"' || c == '\\') {
            char esc[2] = { '\\', (char) c };
            buf_put(b, esc, 2);
            i++;
        } else if (c < 0x20) {
            switch (c) {
                case '\n': buf_str(b, "\\n"); break;
                case '\r': buf_str(b, "\\r"); break;
                case '\t': buf_str(b, "\\t"); break;
                default: buf_printf(b, "\\u%04x", c);
            }
            i++;
        } else {
            size_t len = utf8_sequence(p + i, n - i);
            if (len == 0) {
                buf_str(b, "\xEF\xBF\xBD");
                i++;
            } else {
                buf_put(b, (const char *) p + i, len);
                i += len;
            }
        }
    }
    buf_put(b, "\"", 1);
}

static pthread_mutex_t out_lock = PTHREAD_MUTEX_INITIALIZER;

/** Writes one line; the client gone, the worker has nothing left to do. */
void emit(buf_t * line) {
    buf_put(line, "\n", 1);
    pthread_mutex_lock(&out_lock);
    size_t done = 0;
    while (done < line->len) {
        ssize_t n = write(STDOUT_FILENO, line->data + done, line->len - done);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) _exit(0);
        done += (size_t) n;
    }
    pthread_mutex_unlock(&out_lock);
    line->len = 0;
}

void error_body(buf_t * b, const char * code, const char * option, const char * message) {
    buf_str(b, "{\"code\":");
    buf_json_string(b, code);
    buf_str(b, ",\"option\":");
    if (option == NULL) buf_str(b, "null");
    else buf_json_string(b, option);
    buf_str(b, ",\"message\":");
    buf_json_string(b, message);
    buf_str(b, "}");
}

void emit_error(const char * id, const char * code, const char * option, const char * message) {
    buf_t b = { 0 };
    buf_str(&b, "{\"type\":\"error\"");
    if (id != NULL) {
        buf_str(&b, ",\"id\":");
        buf_json_string(&b, id);
    }
    buf_str(&b, ",\"error\":");
    error_body(&b, code, option, message);
    buf_str(&b, "}");
    emit(&b);
    free(b.data);
}

void emit_fatal(const char * code, const char * message) {
    buf_t b = { 0 };
    buf_str(&b, "{\"type\":\"fatal\",\"error\":");
    error_body(&b, code, NULL, message);
    buf_str(&b, "}");
    emit(&b);
    free(b.data);
}

void emit_cancelled(const char * id) {
    buf_t b = { 0 };
    buf_str(&b, "{\"type\":\"cancelled\",\"id\":");
    buf_json_string(&b, id);
    buf_str(&b, "}");
    emit(&b);
    free(b.data);
}

void buf_seconds_ms(buf_t * b, int64_t ms) { buf_printf(b, "%.3f", (double) ms / 1000.0); }

// ---------------------------------------------------------------------------
// Input: one flat JSON object per line
// ---------------------------------------------------------------------------

void skip_ws(cursor_t * c) {
    while (c->p < c->end && (*c->p == ' ' || *c->p == '\t' || *c->p == '\r' || *c->p == '\n')) c->p++;
}

static int hex_digit(char ch) {
    if (ch >= '0' && ch <= '9') return ch - '0';
    if (ch >= 'a' && ch <= 'f') return ch - 'a' + 10;
    if (ch >= 'A' && ch <= 'F') return ch - 'A' + 10;
    return -1;
}

static bool read_hex4(cursor_t * c, uint32_t * out) {
    if (c->end - c->p < 4) return false;
    uint32_t v = 0;
    for (int i = 0; i < 4; i++) {
        int d = hex_digit(c->p[i]);
        if (d < 0) return false;
        v = (v << 4) | (uint32_t) d;
    }
    c->p += 4;
    *out = v;
    return true;
}

/** Decodes the string at c->p (after its quote) in place; NUL-terminated. */
bool parse_string(cursor_t * c, char ** out, size_t * out_len) {
    char * w     = c->p;
    char * start = c->p;
    while (c->p < c->end) {
        unsigned char ch = (unsigned char) *c->p++;
        if (ch == '"') {
            *w       = '\0';
            *out     = start;
            *out_len = (size_t) (w - start);
            return true;
        }
        if (ch < 0x20) return false;
        if (ch != '\\') {
            *w++ = (char) ch;
            continue;
        }
        if (c->p >= c->end) return false;
        char esc = *c->p++;
        switch (esc) {
            case '"': *w++ = '"'; break;
            case '\\': *w++ = '\\'; break;
            case '/': *w++ = '/'; break;
            case 'b': *w++ = '\b'; break;
            case 'f': *w++ = '\f'; break;
            case 'n': *w++ = '\n'; break;
            case 'r': *w++ = '\r'; break;
            case 't': *w++ = '\t'; break;
            case 'u': {
                uint32_t cp;
                if (!read_hex4(c, &cp)) return false;
                if (cp >= 0xD800 && cp <= 0xDBFF) {
                    uint32_t low;
                    if (c->end - c->p < 2 || c->p[0] != '\\' || c->p[1] != 'u') return false;
                    c->p += 2;
                    if (!read_hex4(c, &low) || low < 0xDC00 || low > 0xDFFF) return false;
                    cp = 0x10000 + ((cp - 0xD800) << 10) + (low - 0xDC00);
                } else if (cp >= 0xDC00 && cp <= 0xDFFF) {
                    return false;
                }
                if (cp == 0) return false;
                // Never longer than the six or twelve bytes it was written with.
                if (cp < 0x80) {
                    *w++ = (char) cp;
                } else if (cp < 0x800) {
                    *w++ = (char) (0xC0 | (cp >> 6));
                    *w++ = (char) (0x80 | (cp & 0x3F));
                } else if (cp < 0x10000) {
                    *w++ = (char) (0xE0 | (cp >> 12));
                    *w++ = (char) (0x80 | ((cp >> 6) & 0x3F));
                    *w++ = (char) (0x80 | (cp & 0x3F));
                } else {
                    *w++ = (char) (0xF0 | (cp >> 18));
                    *w++ = (char) (0x80 | ((cp >> 12) & 0x3F));
                    *w++ = (char) (0x80 | ((cp >> 6) & 0x3F));
                    *w++ = (char) (0x80 | (cp & 0x3F));
                }
                break;
            }
            default: return false;
        }
    }
    return false;
}

static bool skip_container(cursor_t * c, char close, int depth) {
    if (depth > 16) return false;
    skip_ws(c);
    if (c->p < c->end && *c->p == close) {
        c->p++;
        return true;
    }
    for (;;) {
        skip_ws(c);
        if (close == '}') {
            char * key;
            size_t len;
            if (c->p >= c->end || *c->p++ != '"' || !parse_string(c, &key, &len)) return false;
            skip_ws(c);
            if (c->p >= c->end || *c->p++ != ':') return false;
        }
        if (!skip_value(c, depth + 1)) return false;
        skip_ws(c);
        if (c->p >= c->end) return false;
        char ch = *c->p++;
        if (ch == close) return true;
        if (ch != ',') return false;
    }
}

bool literal(cursor_t * c, const char * word) {
    size_t n = strlen(word);
    if ((size_t) (c->end - c->p) < n || memcmp(c->p, word, n) != 0) return false;
    c->p += n;
    return true;
}

bool parse_number(cursor_t * c, double * out) {
    char * start = c->p;
    if (c->p < c->end && *c->p == '-') c->p++;
    while (c->p < c->end && (isdigit((unsigned char) *c->p) || *c->p == '.' || *c->p == 'e' ||
                             *c->p == 'E' || *c->p == '+' || *c->p == '-')) {
        c->p++;
    }
    size_t n = (size_t) (c->p - start);
    if (n == 0 || n > 40) return false;
    char tmp[48];
    memcpy(tmp, start, n);
    tmp[n]     = '\0';
    char * end = NULL;
    *out       = strtod(tmp, &end);
    return end == tmp + n && isfinite(*out);
}

bool skip_value(cursor_t * c, int depth) {
    skip_ws(c);
    if (c->p >= c->end) return false;
    switch (*c->p) {
        case '"': {
            char * s;
            size_t n;
            c->p++;
            return parse_string(c, &s, &n);
        }
        case '{': c->p++; return skip_container(c, '}', depth);
        case '[': c->p++; return skip_container(c, ']', depth);
        case 't': return literal(c, "true");
        case 'f': return literal(c, "false");
        case 'n': return literal(c, "null");
        default: {
            double v;
            return parse_number(c, &v);
        }
    }
}

bool parse_message(char * line, size_t len, message_t * m, member_hook hook, void * user_data) {
    memset(m, 0, sizeof *m);
    cursor_t c = { line, line + len };
    skip_ws(&c);
    if (c.p >= c.end || *c.p++ != '{') return false;
    skip_ws(&c);
    if (c.p < c.end && *c.p == '}') {
        c.p++;
    } else {
        for (;;) {
            skip_ws(&c);
            char * key;
            size_t key_len;
            if (c.p >= c.end || *c.p++ != '"' || !parse_string(&c, &key, &key_len)) return false;
            skip_ws(&c);
            if (c.p >= c.end || *c.p++ != ':') return false;
            skip_ws(&c);
            if (c.p >= c.end) return false;
            char first = *c.p;
            if (first == '"') {
                char * s;
                size_t n;
                c.p++;
                if (!parse_string(&c, &s, &n)) return false;
                if (strcmp(key, "type") == 0) m->type = s;
                else if (strcmp(key, "id") == 0) m->id = s;
                else if (strcmp(key, "pcm") == 0) {
                    m->pcm     = s;
                    m->pcm_len = n;
                } else if (strcmp(key, "language") == 0) m->language = s;
            } else if (first == 't' || first == 'f') {
                bool v = first == 't';
                if (!literal(&c, v ? "true" : "false")) return false;
                if (strcmp(key, "timestamps") == 0) m->timestamps = v;
                else if (strcmp(key, "speakers") == 0) m->speakers = v;
            } else if (first == '-' || isdigit((unsigned char) first)) {
                double v;
                if (!parse_number(&c, &v)) return false;
                if (strcmp(key, "seq") == 0) {
                    m->seq     = v;
                    m->has_seq = true;
                } else if (strcmp(key, "sample_rate") == 0) {
                    m->sample_rate     = v;
                    m->has_sample_rate = true;
                }
            } else {
                bool handled = false;
                if (hook != NULL && !hook(key, &c, &handled, user_data)) return false;
                if (!handled && !skip_value(&c, 0)) return false;
            }
            skip_ws(&c);
            if (c.p >= c.end) return false;
            char ch = *c.p++;
            if (ch == '}') break;
            if (ch != ',') return false;
        }
    }
    skip_ws(&c);
    return c.p == c.end;
}

static int base64_value(unsigned char ch) {
    if (ch >= 'A' && ch <= 'Z') return ch - 'A';
    if (ch >= 'a' && ch <= 'z') return ch - 'a' + 26;
    if (ch >= '0' && ch <= '9') return ch - '0' + 52;
    if (ch == '+') return 62;
    if (ch == '/') return 63;
    return -1;
}

/** Decodes standard padded base64 into `out`; returns the byte count or -1. */
long base64_decode(const char * in, size_t len, unsigned char * out) {
    if (len % 4 != 0) return -1;
    long n = 0;
    for (size_t i = 0; i < len; i += 4) {
        int  v[4];
        int  pad  = 0;
        bool last = i + 4 == len;
        for (int k = 0; k < 4; k++) {
            unsigned char ch = (unsigned char) in[i + (size_t) k];
            if (ch == '=' && last && k >= 2) {
                v[k] = 0;
                pad++;
                continue;
            }
            if (pad > 0) return -1;
            v[k] = base64_value(ch);
            if (v[k] < 0) return -1;
        }
        uint32_t triple = ((uint32_t) v[0] << 18) | ((uint32_t) v[1] << 12) | ((uint32_t) v[2] << 6) | (uint32_t) v[3];
        out[n++]        = (unsigned char) (triple >> 16);
        if (pad < 2) out[n++] = (unsigned char) (triple >> 8);
        if (pad < 1) out[n++] = (unsigned char) triple;
    }
    return n;
}

bool valid_id(const char * id) {
    if (id == NULL || id[0] == '\0') return false;
    return strlen(id) <= WORKER_MAX_ID_BYTES;
}

double now_ms(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (double) t.tv_sec * 1e3 + (double) t.tv_nsec / 1e6;
}

void read_input(void (*on_line)(char * line, size_t len)) {
    char * line = malloc(WORKER_MAX_LINE_BYTES + 1);
    if (line == NULL) _exit(1);
    size_t        len        = 0;
    bool          discarding = false;
    unsigned char block[65536];
    for (;;) {
        ssize_t n = read(STDIN_FILENO, block, sizeof block);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) break;
        for (ssize_t i = 0; i < n;) {
            unsigned char * nl   = memchr(block + i, '\n', (size_t) (n - i));
            size_t          take = (nl == NULL ? (size_t) n : (size_t) (nl - block)) - (size_t) i;
            if (!discarding) {
                if (len + take > WORKER_MAX_LINE_BYTES) {
                    discarding = true;
                    len        = 0;
                } else {
                    memcpy(line + len, block + i, take);
                    len += take;
                }
            }
            i += (ssize_t) take;
            if (nl == NULL) break;
            i++;
            if (discarding) {
                discarding = false;
                emit_error(NULL, "line_too_long", NULL, "a line is longer than 1 MiB");
            } else {
                line[len] = '\0';
                on_line(line, len);
            }
            len = 0;
        }
    }
    // A last line without its newline still counts.
    if (!discarding && len > 0) {
        line[len] = '\0';
        on_line(line, len);
    }
    free(line);
}
