// worker-io: what Sondine's own workers share to speak speech.cpp's worker
// protocol 3 (ADR 056 "The engines", ADR 067): JSON lines out, one flat JSON
// object per line in, base64 PCM16 chunks, stdin read line by line.
// Used by native/transcribe-worker and native/dicow-worker; C17, no
// dependency but libc and pthreads.
#ifndef SONDINE_WORKER_IO_H
#define SONDINE_WORKER_IO_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define WORKER_PROTOCOL 3
#define WORKER_SAMPLE_RATE 16000
#define WORKER_MAX_LINE_BYTES (1024 * 1024)
#define WORKER_MAX_CHUNK_BYTES (10 * WORKER_SAMPLE_RATE * 2)
#define WORKER_MAX_ID_BYTES 256

/** The worker's name, for the few messages the library writes itself (out of memory). */
void worker_io_set_name(const char * name);

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

typedef struct {
    char * data;
    size_t len;
    size_t cap;
} buf_t;

void buf_put(buf_t * b, const char * s, size_t n);
void buf_str(buf_t * b, const char * s);
void buf_printf(buf_t * b, const char * fmt, ...) __attribute__((format(printf, 2, 3)));
/** A JSON string; invalid UTF-8 (a token cut inside a character) becomes U+FFFD. */
void buf_json_string(buf_t * b, const char * s);
/** Seconds with three decimals, from milliseconds. */
void buf_seconds_ms(buf_t * b, int64_t ms);

/** Writes one line to stdout, under a lock; the client gone, the worker exits 0. Empties `line`. */
void emit(buf_t * line);
void error_body(buf_t * b, const char * code, const char * option, const char * message);
/** `id` NULL: the line itself was refused, a defect of the client. */
void emit_error(const char * id, const char * code, const char * option, const char * message);
void emit_fatal(const char * code, const char * message);
void emit_cancelled(const char * id);

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

typedef struct {
    char * p;
    char * end;
} cursor_t;

void skip_ws(cursor_t * c);
/** Decodes the string at c->p (after its quote) in place; NUL-terminated. */
bool parse_string(cursor_t * c, char ** out, size_t * out_len);
bool parse_number(cursor_t * c, double * out);
bool literal(cursor_t * c, const char * word);
bool skip_value(cursor_t * c, int depth);

/** The members every protocol 3 message may carry. */
typedef struct {
    const char * type;
    const char * id;
    const char * pcm;
    size_t       pcm_len;
    const char * language;
    double       seq;
    double       sample_rate;
    bool         has_seq;
    bool         has_sample_rate;
    bool         timestamps;
    bool         speakers;
} message_t;

/**
 * A member `parse_message` does not know: the cursor sits at its value. The
 * hook reads it and returns true, or returns false to refuse the line;
 * `handled` false lets `parse_message` skip it.
 */
typedef bool (*member_hook)(const char * key, cursor_t * c, bool * handled, void * user_data);

/** Parses `line` (modified in place). False: not a JSON object, or the hook refused a member. */
bool parse_message(char * line, size_t len, message_t * m, member_hook hook, void * user_data);

/** Decodes standard padded base64 into `out`; returns the byte count or -1. */
long base64_decode(const char * in, size_t len, unsigned char * out);

bool valid_id(const char * id);

/** Reads stdin line by line until its end; a line over 1 MiB is refused whole. */
void read_input(void (*on_line)(char * line, size_t len));

double now_ms(void);

#ifdef __cplusplus
}
#endif

#endif
