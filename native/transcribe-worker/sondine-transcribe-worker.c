// sondine-transcribe-worker: transcribe.cpp's C API behind speech.cpp's worker
// protocol 3 (ADR 056 "The engines"), so packages/engines'
// createSpeechWorkerEngine drives it unchanged.
//
//   sondine-transcribe-worker worker MODEL.gguf [--device gpu|cpu] [--threads N]
//   sondine-transcribe-worker --version
//
// stdout, one JSON object per line:
//   {"type":"ready","protocol":3,"version":"<transcribe.cpp version>",...}
//   {"type":"end","id":…,"text":…,"stop":"complete"|"model_limit","languages":[…]}
//     with "segments" and "tokens" (the model's words) when timestamps were
//     asked and the model times words, else "untimed": "<why>"
//   {"type":"cancelled","id":…}
//   {"type":"error","id":…,"error":{"code":…,"option":…,"message":…}}
//     (no "id": the line itself was refused, a defect of the client)
//   {"type":"fatal","error":{…}} then exit 1: the model could not load
// stdin, one JSON object per line, at most 1 MiB:
//   {"type":"chunk","id":…,"seq":0,1,…,"pcm":"<base64 PCM16 LE mono 16 kHz, ≤ 10 s>"}
//   {"type":"transcribe","id":…,"sample_rate":16000,"timestamps":b,"speakers":b,"language"?:…}
//   {"type":"cancel","id":…}
// End of input: a running request is answered, a request still receiving
// audio gets an error "cancelled", then the worker exits 0.
//
// Languages: the request names a BCP 47 tag ("fr", "en", "fr-CA"); the worker
// maps it onto the model's own list (Nemotron streaming takes locales:
// "fr" becomes "fr-FR", "en" becomes "en-US"). Without a language, a model
// that detects it does (Whisper, Nemotron, Cohere Transcribe 2); a model
// that cannot (Cohere Transcribe 03-2026) gets the first of the user's preferred languages it takes
// (CFLocaleCopyPreferredLanguages), else English: Sondine should name the
// language. `languages` in the answer holds the primary tag asked for or
// detected, nothing otherwise.
//
// Audio arrives as PCM on stdin and text leaves on stdout: the worker opens
// no file but the model and has no network code at all. One request at a
// time; a run happens on its own thread so that `cancel` reaches it (the
// library polls an abort flag between decode steps).
#include "transcribe.h"
#include "worker-io.h"

#include <CoreFoundation/CoreFoundation.h>
#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <math.h>
#include <pthread.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <time.h>
#include <unistd.h>

#define WORKER_NAME "sondine-transcribe-worker"
// Raised when the worker's behaviour changes; reported in `ready` and --version.
#define WORKER_REVISION "1"
// For a model without a declared input limit: 60 min, 115 MB of PCM16.
#define DEFAULT_MAX_AUDIO_MS (60LL * 60 * 1000)

#ifndef TRANSCRIBE_SOURCE_REVISION
#define TRANSCRIBE_SOURCE_REVISION "unknown"
#endif

#define PROTOCOL WORKER_PROTOCOL
#define SAMPLE_RATE WORKER_SAMPLE_RATE
#define MAX_CHUNK_BYTES WORKER_MAX_CHUNK_BYTES

// ---------------------------------------------------------------------------
// The model and its languages
// ---------------------------------------------------------------------------

static struct transcribe_session *     session;
static const struct transcribe_model * model;
static struct transcribe_capabilities  caps;
static int64_t                         max_audio_ms = DEFAULT_MAX_AUDIO_MS;
/** For a model that cannot detect the language: the one used without a hint. */
static char                            default_language[32];
static atomic_bool                     abort_requested;

static bool abort_callback(void * user_data) {
    (void) user_data;
    return atomic_load(&abort_requested);
}

static void log_callback(transcribe_log_level level, const char * msg, void * user_data) {
    (void) user_data;
    // Never stdout: it carries the protocol.
    if (level == TRANSCRIBE_LOG_LEVEL_WARN || level == TRANSCRIBE_LOG_LEVEL_ERROR) fputs(msg, stderr);
}

static size_t primary_length(const char * tag) {
    size_t n = 0;
    while (tag[n] != '\0' && tag[n] != '-' && tag[n] != '_') n++;
    return n;
}

static bool same_primary(const char * a, const char * b) {
    size_t n = primary_length(a);
    return n > 0 && n == primary_length(b) && strncasecmp(a, b, n) == 0;
}

static const char * region_of(const char * tag) {
    size_t n = primary_length(tag);
    return tag[n] == '\0' ? NULL : tag + n + 1;
}

/**
 * The model's own spelling of `tag`: itself, a locale of the same language
 * (the asked region, else the language's home region like fr-FR, else the
 * first listed), or NULL when the model does not take it. A model that lists
 * no languages takes `tag` as given.
 */
static const char * model_language(const char * tag) {
    if (tag == NULL || tag[0] == '\0' || primary_length(tag) == 0) return NULL;
    if (caps.n_languages <= 0 || caps.languages == NULL) return tag;
    const char * asked_region = region_of(tag);
    const char * home         = NULL;
    const char * first        = NULL;
    for (int i = 0; i < caps.n_languages; i++) {
        const char * lang = caps.languages[i];
        if (lang == NULL) continue;
        if (strcasecmp(lang, tag) == 0) return lang;
        if (!same_primary(lang, tag)) continue;
        const char * region = region_of(lang);
        if (first == NULL) first = lang;
        if (asked_region != NULL && region != NULL && strcasecmp(region, asked_region) == 0) return lang;
        if (region != NULL && strlen(region) == primary_length(lang) &&
            strncasecmp(region, lang, primary_length(lang)) == 0 && home == NULL) {
            home = lang;
        }
        if (region == NULL && asked_region == NULL) return lang;
    }
    return home != NULL ? home : first;
}

/** The first of the user's preferred languages the model takes, else English, else its first. */
static void choose_default_language(void) {
    default_language[0] = '\0';
    CFArrayRef preferred = CFLocaleCopyPreferredLanguages();
    if (preferred != NULL) {
        for (CFIndex i = 0; i < CFArrayGetCount(preferred) && default_language[0] == '\0'; i++) {
            CFStringRef value = CFArrayGetValueAtIndex(preferred, i);
            char        tag[32];
            if (value == NULL || !CFStringGetCString(value, tag, sizeof tag, kCFStringEncodingUTF8)) continue;
            const char * lang = model_language(tag);
            if (lang != NULL) snprintf(default_language, sizeof default_language, "%s", lang);
        }
        CFRelease(preferred);
    }
    if (default_language[0] == '\0') {
        const char * lang = model_language("en");
        if (lang == NULL && caps.n_languages > 0 && caps.languages != NULL) lang = caps.languages[0];
        if (lang != NULL) snprintf(default_language, sizeof default_language, "%s", lang);
    }
}

/** The language tag in lower case, primary subtag only ("fr-FR" gives "fr"). */
static void primary_tag(const char * tag, char * out, size_t size) {
    size_t n = primary_length(tag);
    if (n >= size) n = size - 1;
    for (size_t i = 0; i < n; i++) out[i] = (char) tolower((unsigned char) tag[i]);
    out[n] = '\0';
}

/**
 * Removes language tags a family may leave in its text when it detects the
 * language (`<fr-FR>`, `<lang-fr>`, `<|fr|>`): a tag of letters, digits,
 * `-`, `_` or `|` between angle brackets, at most 16 bytes.
 */
static void strip_language_tags(char * text) {
    char * r = text;
    char * w = text;
    while (*r != '\0') {
        if (*r == '<') {
            char * close = r + 1;
            while (*close != '\0' && *close != '>' && close - r <= 17 &&
                   (isalnum((unsigned char) *close) || *close == '-' || *close == '_' || *close == '|')) {
                close++;
            }
            if (*close == '>' && close - r >= 3) {
                r = close + 1;
                while (*r == ' ' && (w == text || w[-1] == ' ')) r++;
                continue;
            }
        }
        *w++ = *r++;
    }
    *w = '\0';
    while (w > text && (w[-1] == ' ' || w[-1] == '\n')) *--w = '\0';
    char * start = text;
    while (*start == ' ' || *start == '\n') start++;
    if (start != text) memmove(text, start, strlen(start) + 1);
}

static char * clean_copy(const char * text) {
    char * copy = strdup(text == NULL ? "" : text);
    if (copy == NULL) _exit(1);
    strip_language_tags(copy);
    return copy;
}

static const char * timestamp_kind_name(transcribe_timestamp_kind kind) {
    switch (kind) {
        case TRANSCRIBE_TIMESTAMPS_SEGMENT: return "segment";
        case TRANSCRIBE_TIMESTAMPS_WORD: return "word";
        case TRANSCRIBE_TIMESTAMPS_TOKEN: return "token";
        default: return "none";
    }
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

typedef struct {
    char *    id;
    int16_t * samples;
    size_t    n;
    size_t    cap;
    long      next_seq;
    /** Handed to the run thread: no more chunks. */
    bool      running;
    // Set by `transcribe`.
    bool      timestamps;
    char      language[32];
    bool      has_language;
} request_t;

static pthread_mutex_t lock    = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t  changed = PTHREAD_COND_INITIALIZER;
static request_t *     current;
static bool            quitting;

static void request_free(request_t * r) {
    if (r == NULL) return;
    free(r->id);
    free(r->samples);
    free(r);
}

/** Segments and their words as protocol tokens; false when the model timed no words. */
static bool append_timing(buf_t * b) {
    transcribe_timestamp_kind kind = transcribe_returned_timestamp_kind(session);
    int                       n_seg = transcribe_n_segments(session);
    int                       n_words = transcribe_n_words(session);
    if (kind < TRANSCRIBE_TIMESTAMPS_WORD || (n_seg > 0 && n_words == 0)) return false;
    buf_str(b, ",\"segments\":[");
    for (int i = 0; i < n_seg; i++) {
        struct transcribe_segment seg;
        transcribe_segment_init(&seg);
        transcribe_get_segment(session, i, &seg);
        char * text = clean_copy(seg.text);
        if (i > 0) buf_str(b, ",");
        buf_str(b, "{\"start\":");
        buf_seconds_ms(b, seg.t0_ms);
        buf_str(b, ",\"end\":");
        buf_seconds_ms(b, seg.t1_ms);
        buf_str(b, ",\"text\":");
        buf_json_string(b, text);
        buf_str(b, "}");
        free(text);
    }
    buf_str(b, "],\"tokens\":[");
    int written = 0;
    for (int i = 0; i < n_words; i++) {
        struct transcribe_word word;
        transcribe_word_init(&word);
        transcribe_get_word(session, i, &word);
        char * text = clean_copy(word.text);
        // A language tag the model wrote as a word, or a lone space: no word.
        if (text[0] == '\0') {
            free(text);
            continue;
        }
        // Words come without their space; the protocol's tokens carry it.
        buf_t spaced = { 0 };
        if (written > 0) buf_str(&spaced, " ");
        buf_str(&spaced, text);
        if (written++ > 0) buf_str(b, ",");
        buf_str(b, "{\"start\":");
        buf_seconds_ms(b, word.t0_ms);
        buf_str(b, ",\"end\":");
        buf_seconds_ms(b, word.t1_ms);
        buf_str(b, ",\"text\":");
        buf_json_string(b, spaced.data);
        buf_str(b, "}");
        free(spaced.data);
        free(text);
    }
    buf_str(b, "]");
    return true;
}

/** Runs one request and writes its answer line (`end`, `cancelled` or `error`) into `out`. */
static void run_request(request_t * r, buf_t * out) {
    float * pcm = malloc(r->n * sizeof(float));
    if (pcm == NULL) {
        buf_str(out, "{\"type\":\"error\",\"id\":");
        buf_json_string(out, r->id);
        buf_str(out, ",\"error\":");
        error_body(out, "out_of_memory", NULL, "no memory for the audio");
        buf_str(out, "}");
        return;
    }
    for (size_t i = 0; i < r->n; i++) pcm[i] = (float) r->samples[i] / 32768.0f;

    struct transcribe_run_params params;
    transcribe_run_params_init(&params);
    params.timestamps = r->timestamps ? TRANSCRIBE_TIMESTAMPS_AUTO : TRANSCRIBE_TIMESTAMPS_NONE;
    const char * language = NULL;
    if (r->has_language) language = r->language;
    else if (!caps.supports_language_detect && default_language[0] != '\0') language = default_language;
    params.language = language;

    double             started = now_ms();
    transcribe_status  status  = transcribe_run(session, pcm, (int) r->n, &params);
    double             took    = now_ms() - started;
    free(pcm);
    fprintf(stderr, WORKER_NAME ": %s, %.2f s of audio in %.0f ms (%s)\n", r->id, (double) r->n / SAMPLE_RATE,
            took, transcribe_status_string(status));

    if (status == TRANSCRIBE_ERR_ABORTED) {
        out->len = 0;
        buf_str(out, "{\"type\":\"cancelled\",\"id\":");
        buf_json_string(out, r->id);
        buf_str(out, "}");
        return;
    }
    const char * stop = NULL;
    if (status == TRANSCRIBE_OK) stop = "complete";
    else if (status == TRANSCRIBE_ERR_OUTPUT_TRUNCATED || status == TRANSCRIBE_ERR_OUTPUT_REPETITION) stop = "model_limit";
    if (stop == NULL) {
        const char * code   = "transcribe_failed";
        const char * option = NULL;
        switch (status) {
            case TRANSCRIBE_ERR_UNSUPPORTED_LANGUAGE:
                code   = "invalid_argument";
                option = "language";
                break;
            case TRANSCRIBE_ERR_INPUT_TOO_LONG: code = "too_long"; break;
            case TRANSCRIBE_ERR_INPUT_TOO_SHORT: code = "too_short"; break;
            case TRANSCRIBE_ERR_OOM: code = "out_of_memory"; break;
            case TRANSCRIBE_ERR_BACKEND: code = "backend"; break;
            default: break;
        }
        buf_str(out, "{\"type\":\"error\",\"id\":");
        buf_json_string(out, r->id);
        buf_str(out, ",\"error\":");
        error_body(out, code, option, transcribe_status_string(status));
        buf_str(out, "}");
        return;
    }

    char * text = clean_copy(transcribe_full_text(session));
    buf_str(out, "{\"type\":\"end\",\"id\":");
    buf_json_string(out, r->id);
    buf_str(out, ",\"text\":");
    buf_json_string(out, text);
    buf_str(out, ",\"stop\":");
    buf_json_string(out, stop);
    free(text);

    // The language asked for, else the one detected; a default the worker
    // chose is neither, so it is not reported.
    char         primary[16] = "";
    const char * detected    = transcribe_detected_language(session);
    if (r->has_language) primary_tag(r->language, primary, sizeof primary);
    else if (detected != NULL && detected[0] != '\0') primary_tag(detected, primary, sizeof primary);
    buf_str(out, ",\"languages\":[");
    if (primary[0] != '\0') buf_json_string(out, primary);
    buf_str(out, "]");

    if (r->timestamps && !append_timing(out)) {
        buf_str(out, ",\"untimed\":");
        buf_json_string(out, caps.max_timestamp_kind < TRANSCRIBE_TIMESTAMPS_WORD
                                 ? "the model times no words"
                                 : "the model timed no words for this audio");
    }
    buf_str(out, "}");
}

static void * run_thread(void * arg) {
    (void) arg;
    pthread_mutex_lock(&lock);
    for (;;) {
        while (!quitting && (current == NULL || !current->running)) pthread_cond_wait(&changed, &lock);
        if (current == NULL || !current->running) break;
        request_t * r = current;
        pthread_mutex_unlock(&lock);

        buf_t out = { 0 };
        run_request(r, &out);

        // The request is over before its answer leaves: the client may send
        // the next one as soon as it reads it.
        pthread_mutex_lock(&lock);
        current = NULL;
        atomic_store(&abort_requested, false);
        pthread_cond_broadcast(&changed);
        pthread_mutex_unlock(&lock);
        emit(&out);
        free(out.data);
        request_free(r);
        pthread_mutex_lock(&lock);
    }
    pthread_mutex_unlock(&lock);
    return NULL;
}

static void on_chunk(const message_t * m) {
    if (!m->has_seq || m->pcm == NULL || m->seq < 0 || m->seq != floor(m->seq)) {
        emit_error(m->id, "invalid_argument", "seq", "a chunk needs a seq and pcm");
        return;
    }
    pthread_mutex_lock(&lock);
    if (current != NULL && strcmp(current->id, m->id) != 0) {
        pthread_mutex_unlock(&lock);
        emit_error(m->id, "busy", NULL, "the worker runs one request at a time");
        return;
    }
    if (current != NULL && current->running) {
        pthread_mutex_unlock(&lock);
        emit_error(m->id, "invalid_argument", "type", "the request is already transcribing");
        return;
    }
    request_t * r = current;
    long        expected = r == NULL ? 0 : r->next_seq;
    if ((long) m->seq != expected) {
        current = NULL;
        pthread_mutex_unlock(&lock);
        request_free(r);
        emit_error(m->id, "invalid_argument", "seq", "chunks must come in order from seq 0");
        return;
    }
    size_t max_bytes = (MAX_CHUNK_BYTES + 2) / 3 * 4;
    if (m->pcm_len > max_bytes) {
        current = NULL;
        pthread_mutex_unlock(&lock);
        request_free(r);
        emit_error(m->id, "invalid_argument", "pcm", "a chunk carries at most 10 s of audio");
        return;
    }
    unsigned char * bytes = malloc(m->pcm_len / 4 * 3 + 3);
    long            n     = bytes == NULL ? -1 : base64_decode(m->pcm, m->pcm_len, bytes);
    if (n < 0 || n % 2 != 0) {
        free(bytes);
        current = NULL;
        pthread_mutex_unlock(&lock);
        request_free(r);
        emit_error(m->id, "invalid_argument", "pcm", "pcm must be base64 PCM16");
        return;
    }
    if (r == NULL) {
        r = calloc(1, sizeof *r);
        if (r == NULL || (r->id = strdup(m->id)) == NULL) _exit(1);
        current = r;
    }
    size_t add   = (size_t) n / 2;
    size_t limit = (size_t) (max_audio_ms * SAMPLE_RATE / 1000);
    if (r->n + add > limit) {
        free(bytes);
        current = NULL;
        pthread_mutex_unlock(&lock);
        emit_error(m->id, "too_long", NULL, "more audio than the model takes in one request");
        request_free(r);
        return;
    }
    if (r->n + add > r->cap) {
        size_t cap = r->cap == 0 ? (size_t) SAMPLE_RATE * 10 : r->cap;
        while (cap < r->n + add) cap *= 2;
        if (cap > limit) cap = limit;
        int16_t * samples = realloc(r->samples, cap * sizeof(int16_t));
        if (samples == NULL) _exit(1);
        r->samples = samples;
        r->cap     = cap;
    }
    // The wire is little-endian, like this Mac.
    memcpy(r->samples + r->n, bytes, add * sizeof(int16_t));
    r->n += add;
    r->next_seq++;
    free(bytes);
    pthread_mutex_unlock(&lock);
}

static void on_transcribe(const message_t * m) {
    pthread_mutex_lock(&lock);
    request_t * r = current;
    bool        mine = r != NULL && strcmp(r->id, m->id) == 0;
    if (r != NULL && (!mine || r->running)) {
        pthread_mutex_unlock(&lock);
        emit_error(m->id, "busy", NULL, "the worker runs one request at a time");
        return;
    }
    const char * reject_option  = NULL;
    const char * reject_message = NULL;
    const char * language       = NULL;
    if (!mine || r->n == 0) {
        reject_option  = "pcm";
        reject_message = "the request has no audio";
    } else if (!m->has_sample_rate || m->sample_rate != SAMPLE_RATE) {
        reject_option  = "sample_rate";
        reject_message = "audio must be 16000 Hz";
    } else if (m->speakers && !transcribe_model_supports(model, TRANSCRIBE_FEATURE_DIARIZATION)) {
        reject_option  = "speakers";
        reject_message = "this model gives no speakers";
    } else if (m->language != NULL && (language = model_language(m->language)) == NULL) {
        reject_option  = "language";
        reject_message = "this model does not take that language";
    } else if (language != NULL && strlen(language) >= sizeof r->language) {
        reject_option  = "language";
        reject_message = "language tag too long";
    }
    if (reject_message != NULL) {
        if (mine) current = NULL;
        pthread_mutex_unlock(&lock);
        if (mine) request_free(r);
        emit_error(m->id, "invalid_argument", reject_option, reject_message);
        return;
    }
    r->timestamps   = m->timestamps;
    r->has_language = language != NULL;
    if (language != NULL) snprintf(r->language, sizeof r->language, "%s", language);
    r->running = true;
    atomic_store(&abort_requested, false);
    pthread_cond_broadcast(&changed);
    pthread_mutex_unlock(&lock);
}

static void on_cancel(const message_t * m) {
    pthread_mutex_lock(&lock);
    request_t * r = current;
    if (r == NULL || strcmp(r->id, m->id) != 0) {
        // Already answered, or never seen: nothing to stop.
        pthread_mutex_unlock(&lock);
        return;
    }
    if (r->running) {
        // The run thread answers `cancelled` once the library stops.
        atomic_store(&abort_requested, true);
        pthread_mutex_unlock(&lock);
        return;
    }
    current = NULL;
    pthread_mutex_unlock(&lock);
    emit_cancelled(r->id);
    request_free(r);
}

static void on_line(char * line, size_t len) {
    size_t i = 0;
    while (i < len && (line[i] == ' ' || line[i] == '\t' || line[i] == '\r')) i++;
    if (i == len) return;
    message_t m;
    if (!parse_message(line, len, &m, NULL, NULL) || m.type == NULL) {
        emit_error(NULL, "invalid_json", NULL, "a line is not a JSON object with a type");
        return;
    }
    bool chunk = strcmp(m.type, "chunk") == 0;
    bool run   = strcmp(m.type, "transcribe") == 0;
    bool stop  = strcmp(m.type, "cancel") == 0;
    if (!chunk && !run && !stop) {
        emit_error(NULL, "invalid_argument", "type", "unknown message type");
        return;
    }
    if (!valid_id(m.id)) {
        emit_error(NULL, "invalid_argument", "id", "a request needs an id of 1 to 256 bytes");
        return;
    }
    if (chunk) on_chunk(&m);
    else if (run) on_transcribe(&m);
    else on_cancel(&m);
}

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------

static void usage(void) {
    fputs("usage: " WORKER_NAME " worker MODEL.gguf [--device gpu|cpu] [--threads N]\n"
          "       " WORKER_NAME " --version\n",
          stderr);
}

/** One second of silence through the model, so the first request finds Metal's kernels built. */
static void warm_up(void) {
    float * silence = calloc(SAMPLE_RATE, sizeof(float));
    if (silence == NULL) return;
    struct transcribe_run_params params;
    transcribe_run_params_init(&params);
    params.timestamps = TRANSCRIBE_TIMESTAMPS_NONE;
    if (!caps.supports_language_detect && default_language[0] != '\0') params.language = default_language;
    transcribe_status status = transcribe_run(session, silence, SAMPLE_RATE, &params);
    if (status != TRANSCRIBE_OK) fprintf(stderr, WORKER_NAME ": warm-up: %s\n", transcribe_status_string(status));
    free(silence);
}

static void emit_ready(double load_ms) {
    buf_t b = { 0 };
    buf_str(&b, "{\"type\":\"ready\",\"protocol\":");
    buf_printf(&b, "%d", PROTOCOL);
    buf_str(&b, ",\"version\":");
    buf_json_string(&b, transcribe_version());
    buf_str(&b, ",\"worker\":");
    buf_json_string(&b, WORKER_NAME " " WORKER_REVISION);
    buf_str(&b, ",\"model\":{\"arch\":");
    buf_json_string(&b, transcribe_model_arch_string(model));
    buf_str(&b, ",\"variant\":");
    buf_json_string(&b, transcribe_model_variant_string(model));
    buf_str(&b, ",\"backend\":");
    buf_json_string(&b, transcribe_model_backend(model));
    buf_str(&b, ",\"languages\":[");
    for (int i = 0; i < caps.n_languages && caps.languages != NULL; i++) {
        if (i > 0) buf_str(&b, ",");
        buf_json_string(&b, caps.languages[i]);
    }
    buf_str(&b, "],\"language_detect\":");
    buf_str(&b, caps.supports_language_detect ? "true" : "false");
    buf_str(&b, ",\"default_language\":");
    if (caps.supports_language_detect || default_language[0] == '\0') buf_str(&b, "null");
    else buf_json_string(&b, default_language);
    buf_str(&b, ",\"timestamps\":");
    buf_json_string(&b, timestamp_kind_name(caps.max_timestamp_kind));
    buf_printf(&b, ",\"max_audio_ms\":%lld}", (long long) max_audio_ms);
    buf_printf(&b, ",\"load_ms\":%.0f}", load_ms);
    emit(&b);
    free(b.data);
}

int main(int argc, char ** argv) {
    signal(SIGPIPE, SIG_IGN);
    worker_io_set_name(WORKER_NAME);
    if (argc == 2 && strcmp(argv[1], "--version") == 0) {
        printf("%s %s (transcribe.cpp %s, %s)\n", WORKER_NAME, WORKER_REVISION, transcribe_version(),
               TRANSCRIBE_SOURCE_REVISION);
        return 0;
    }
    if (argc < 3 || strcmp(argv[1], "worker") != 0) {
        usage();
        return 2;
    }
    const char * path    = argv[2];
    bool         use_gpu = true;
    int          threads = 4;
    for (int i = 3; i < argc; i++) {
        if (strcmp(argv[i], "--device") == 0 && i + 1 < argc) {
            const char * device = argv[++i];
            if (strcmp(device, "gpu") == 0) use_gpu = true;
            else if (strcmp(device, "cpu") == 0) use_gpu = false;
            else {
                emit_fatal("invalid_argument", "--device takes gpu or cpu");
                return 1;
            }
        } else if (strcmp(argv[i], "--threads") == 0 && i + 1 < argc) {
            char * end = NULL;
            long   n   = strtol(argv[++i], &end, 10);
            if (end == NULL || *end != '\0' || n < 1 || n > 64) {
                emit_fatal("invalid_argument", "--threads takes 1 to 64");
                return 1;
            }
            threads = (int) n;
        } else {
            emit_fatal("invalid_argument", "unknown option");
            return 1;
        }
    }

    transcribe_log_set(log_callback, NULL);
    double started = now_ms();
    // Missing, unreadable, or outside what the sandbox lets it read (the models folder).
    int fd = open(path, O_RDONLY);
    if (fd < 0) {
        emit_fatal("model_file", strerror(errno));
        return 1;
    }
    close(fd);
    struct transcribe_model_load_params load;
    transcribe_model_load_params_init(&load);
    load.backend = use_gpu ? TRANSCRIBE_BACKEND_METAL : TRANSCRIBE_BACKEND_CPU;
    struct transcribe_session_params session_params;
    transcribe_session_params_init(&session_params);
    session_params.n_threads = threads;
    transcribe_status status = transcribe_open(path, &load, &session_params, &session);
    if (status != TRANSCRIBE_OK) {
        // Not a model this runtime reads: the file's fault, like speech.cpp's `model_file`.
        bool         file = status == TRANSCRIBE_ERR_FILE_NOT_FOUND || status == TRANSCRIBE_ERR_GGUF ||
                    status == TRANSCRIBE_ERR_UNSUPPORTED_ARCH || status == TRANSCRIBE_ERR_UNSUPPORTED_VARIANT ||
                    status == TRANSCRIBE_ERR_UNSUPPORTED_ROLE;
        const char * code = file ? "model_file" : "model_load";
        emit_fatal(code, transcribe_status_string(status));
        return 1;
    }
    model = transcribe_get_model(session);
    transcribe_capabilities_init(&caps);
    if (transcribe_model_get_capabilities(model, &caps) != TRANSCRIBE_OK) {
        emit_fatal("model_load", "cannot read the model's capabilities");
        transcribe_session_free(session);
        return 1;
    }
    struct transcribe_session_limits limits;
    transcribe_session_limits_init(&limits);
    if (transcribe_session_get_limits(session, &limits) == TRANSCRIBE_OK && limits.effective_max_audio_ms > 0) {
        max_audio_ms = limits.effective_max_audio_ms;
    } else if (caps.max_audio_ms > 0) {
        max_audio_ms = caps.max_audio_ms;
    }
    if (!caps.supports_language_detect) choose_default_language();
    transcribe_set_abort_callback(session, abort_callback, NULL);
    warm_up();

    // The run thread gets a generous stack: the library is C++ underneath.
    pthread_attr_t attr;
    pthread_attr_init(&attr);
    pthread_attr_setstacksize(&attr, 16 * 1024 * 1024);
    pthread_t runner;
    if (pthread_create(&runner, &attr, run_thread, NULL) != 0) {
        emit_fatal("model_load", "cannot start the run thread");
        transcribe_session_free(session);
        return 1;
    }
    pthread_attr_destroy(&attr);
    emit_ready(now_ms() - started);

    read_input(on_line);

    // End of input: let a running request finish, cancel one still receiving audio.
    pthread_mutex_lock(&lock);
    while (current != NULL && current->running) pthread_cond_wait(&changed, &lock);
    request_t * left = current;
    current          = NULL;
    quitting         = true;
    pthread_cond_broadcast(&changed);
    pthread_mutex_unlock(&lock);
    if (left != NULL) {
        emit_error(left->id, "cancelled", NULL, "stdin closed");
        request_free(left);
    }
    pthread_join(runner, NULL);
    transcribe_session_free(session);
    return 0;
}
