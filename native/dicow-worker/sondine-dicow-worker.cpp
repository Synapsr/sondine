// sondine-dicow-worker: DiCoW v3.3 large (BUT-FIT, CC-BY-4.0) on whisper.cpp
// v1.8.3 and Sondine's patch (whisper-cpp-dicow.patch), behind speech.cpp's
// worker protocol 3 (ADR 067), so packages/engines' createSpeechWorkerEngine
// drives it. Built and staged as « Sondine DiCoW.app » by
// apps/desktop/scripts/dicow-worker.mjs.
//
//   sondine-dicow-worker worker MODEL.bin [--device gpu|cpu] [--threads N] [--voices N]
//   sondine-dicow-worker --version
//
// Protocol 3 as sondine-transcribe-worker speaks it, plus one member: the
// `transcribe` message carries "turns", the diarizer's [speaker, start, end]
// in seconds (speech.cpp's `speech diarize`, run by core before this worker
// starts). Each voice is decoded over the request's 30 s windows with its
// 4-channel STNO mask, a window where the voice is silent skipped; `end`
// carries segments with their voice, the words' times (DTW on large-v3's
// alignment heads), the language, and what the loop guard did:
//   {"type":"end","id":…,"text":…,"stop":"complete","languages":["fr"],
//    "segments":[{"start","end","text","speaker"}],"tokens":[{"start","end","text"}],
//    "guard":{"retried":n,"cut":n},"windows":{"total":n,"skipped":n}}
//   {"type":"progress","id":…,"done":0..1}
//
// It may also carry "words", the user's words (ADR 046), up to 500 strings:
// they go before each window as Whisper's prompt (`<|startofprev|>`, then the
// words with a space before each, a comma after each and a period after the
// last: « Sondine, Localify. »), whole words in the order given until the
// prompt's 223 tokens are full (`dicow-words.h`). Bare words made DiCoW write
// a name alone and stop on 4 % of short cuts (prompt/1, bench/results). Three
// guards then decode a voice again without the prompt (prompt/4): lines made of
// those words only, three or more together (echoes), whose text replaces
// them; a line of 4 s or more with under 1.5 text tokens a second (hollow),
// replaced only when the new text holds more tokens; a stretch of 2 s or more
// of a voice's turns that none of its lines covers (uncovered; 0.3 s when the
// voice has no line), whose new lines are added. `end` then says how many
// words came and were kept, never which:
// "words":{"method":"prompt/4","given":n,"kept":n,"prompt_tokens":n,
// "again":n,"lines":n,"hollow":n,"hollow_kept":n,"uncovered":n,"uncovered_added":n}.
// Without "words", or with an empty array, nothing differs from a worker
// without them, byte for byte.
//
// One language per request, never per window: the one asked for, else the
// most probable on the request's three most active 30 seconds, every voice as
// target, the model's leaning to English taken off (`dicow_language_windows`
// and `dicow_language`).
// No voice in the turns: nothing to transcribe, an empty `end`.
//
// Audio arrives as PCM on stdin and text leaves on stdout: the worker opens
// no file but the model and has no network code at all. One request at a
// time, on its own thread, so that `cancel` reaches whisper.cpp's abort
// callback between decode steps.
#include "dicow-turns.h"
#include "dicow-words.h"
#include "whisper.h"
#include "worker-io.h"

#include <algorithm>
#include <atomic>
#include <cctype>
#include <cerrno>
#include <cmath>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <limits>
#include <mutex>
#include <pthread.h>
#include <string>
#include <unistd.h>
#include <vector>

#define WORKER_NAME "sondine-dicow-worker"
// Raised when the worker's behaviour changes; reported in `ready` and --version.
#define WORKER_REVISION "2"
// A request carries at most 55 min (DICOW's maxRequestSeconds); a margin past it.
#define MAX_AUDIO_MS (60LL * 60 * 1000)

#ifndef WHISPER_SOURCE_REVISION
#define WHISPER_SOURCE_REVISION "unknown"
#endif
#ifndef DICOW_PATCH_SHA256
#define DICOW_PATCH_SHA256 "unknown"
#endif

namespace {

// suppress_tokens of BUT-FIT/DiCoW_v3_3_large's generation_config.json (rev e4198692).
const int SUPPRESS_TOKENS[] = {
    1,     2,     7,     8,     9,     10,    14,    25,    26,    27,    28,    29,    31,    58,    59,    60,
    61,    62,    63,    90,    91,    92,    93,    359,   503,   522,   542,   873,   893,   902,   918,   922,
    931,   1350,  1853,  1982,  2460,  2627,  3246,  3253,  3268,  3536,  3846,  3961,  4183,  4667,  6585,  6647,
    7273,  9061,  9383,  10428, 10929, 11938, 12033, 12331, 12562, 13793, 14157, 14635, 15265, 15618, 16553, 16604,
    18362, 18956, 20075, 21675, 22520, 26130, 26161, 26435, 28279, 29464, 31650, 32302, 32470, 36865, 42863, 47425,
    49870, 50254, 50258, 50359, 50360, 50361, 50362, 50363,
};

whisper_context * ctx      = nullptr;
int               threads  = 4;
/** Voices decoded together (whisper_full_voices): faster, about 335 MB each past the first. */
int               streams  = 2;
std::atomic<bool> abort_requested{ false };

void suppress_logits(whisper_context * c, whisper_state *, const whisper_token_data *, int, float * logits, void *) {
    const int n_vocab = whisper_n_vocab(c);
    for (int id : SUPPRESS_TOKENS) {
        if (id < n_vocab) logits[id] = -std::numeric_limits<float>::infinity();
    }
}

bool abort_callback(void *) { return abort_requested.load(); }

void log_callback(ggml_log_level level, const char * text, void *) {
    // What the library says goes to stderr, never stdout; the chatty levels stay out.
    if (level == GGML_LOG_LEVEL_ERROR || level == GGML_LOG_LEVEL_WARN) fputs(text, stderr);
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

struct Request {
    std::string          id;
    std::vector<int16_t> samples;
    long                 next_seq = 0;
    /** Handed to the run thread: no more chunks. */
    bool                 running  = false;
    // Set by `transcribe`.
    bool                 timestamps = false;
    bool                 speakers   = false;
    std::string          language;
    dicow_turns          turns{};
    /** `words`, in the order of priority core gave; empty: no prompt. */
    std::vector<std::string> words;

    ~Request() { dicow_turns_free(&turns); }
};

pthread_mutex_t lock    = PTHREAD_MUTEX_INITIALIZER;
pthread_cond_t  changed = PTHREAD_COND_INITIALIZER;
Request *       current = nullptr;
bool            quitting = false;

struct Word {
    double      start;
    double      end;
    std::string text;
};

struct Segment {
    int               voice;
    double            start;
    double            end;
    std::string       text;
    std::vector<Word> words;
};

std::string collapse_spaces(const char * raw) {
    std::string out;
    bool        space = true;
    for (const char * p = raw == nullptr ? "" : raw; *p != '\0'; p++) {
        unsigned char ch = static_cast<unsigned char>(*p);
        if (ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n') {
            if (!space) out.push_back(' ');
            space = true;
        } else {
            out.push_back(static_cast<char>(ch));
            space = false;
        }
    }
    if (!out.empty() && out.back() == ' ') out.pop_back();
    return out;
}

/** Splits on spaces. */
std::vector<std::string> pieces_of(const std::string & text) {
    std::vector<std::string> pieces;
    size_t                   i = 0;
    while (i < text.size()) {
        while (i < text.size() && text[i] == ' ') i++;
        size_t j = i;
        while (j < text.size() && text[j] != ' ') j++;
        if (j > i) pieces.push_back(text.substr(i, j - i));
        i = j;
    }
    return pieces;
}

/** Words spread over the segment by their length: a segment DTW did not time. */
std::vector<Word> spread_words(const Segment & seg) {
    std::vector<Word> words;
    auto              pieces = pieces_of(seg.text);
    double            total  = 0;
    for (const auto & p : pieces) total += static_cast<double>(std::max<size_t>(1, p.size()));
    double cursor = seg.start;
    for (size_t k = 0; k < pieces.size(); k++) {
        double end = k + 1 == pieces.size()
                         ? seg.end
                         : std::min(seg.end, cursor + (seg.end - seg.start) *
                                                          static_cast<double>(std::max<size_t>(1, pieces[k].size())) /
                                                          total);
        words.push_back({ std::min(cursor, end), end, pieces[k] });
        cursor = end;
    }
    return words;
}

/**
 * Segment `i`'s words from the DTW times of its tokens, clamped to the
 * segment: a word starts at its first token and ends at its last.
 * Each token's boundaries sit halfway between its anchor and its
 * neighbours', so a token stays centred on its anchor (`dtw-large-v3-mid/1`:
 * 30 ms median error on the eight SUMM-RE meetings, against 80 ms with the
 * anchor as the token's start). Empty when DTW timed nothing.
 */
std::vector<Word> dtw_words(whisper_state * state, int i, const Segment & seg) {
    const whisper_token eot = whisper_token_eot(ctx);
    struct Token {
        std::string text;
        double      t;
    };
    std::vector<Token> tokens;
    bool               timed = false;
    for (int j = 0, n = whisper_full_n_tokens_from_state(state, i); j < n; j++) {
        whisper_token_data data = whisper_full_get_token_data_from_state(state, i, j);
        if (data.id >= eot) continue;
        const char * text = whisper_full_get_token_text_from_state(ctx, state, i, j);
        if (text == nullptr || text[0] == '\0') continue;
        double t = data.t_dtw >= 0 ? static_cast<double>(data.t_dtw) * 0.01 : -1.0;
        timed    = timed || t >= 0;
        tokens.push_back({ text, t });
    }
    if (!timed) return {};
    std::vector<double> anchor(tokens.size()), from(tokens.size()), to(tokens.size());
    double              previous = seg.start;
    for (size_t k = 0; k < tokens.size(); k++) {
        double t  = tokens[k].t >= 0 ? tokens[k].t : previous;
        anchor[k] = std::clamp(t, seg.start, seg.end);
        previous  = anchor[k];
    }
    for (size_t k = 0; k < tokens.size(); k++) {
        bool last = k + 1 == tokens.size();
        from[k]   = k == 0 ? seg.start : 0.5 * (anchor[k - 1] + anchor[k]);
        to[k]     = std::max(from[k], last ? seg.end : 0.5 * (anchor[k] + anchor[k + 1]));
    }
    std::vector<Word> words;
    std::string       text;
    double            start = -1, end = 0;
    auto              flush = [&]() {
        auto pieces = pieces_of(collapse_spaces(text.c_str()));
        if (!pieces.empty()) {
            double a = std::clamp(start, seg.start, seg.end);
            double b = std::clamp(std::max(end, a + 0.02), a, seg.end);
            // A token that holds several words: they share its time by their length.
            double total = 0;
            for (const auto & p : pieces) total += static_cast<double>(std::max<size_t>(1, p.size()));
            double cursor = a;
            for (size_t k = 0; k < pieces.size(); k++) {
                double e = k + 1 == pieces.size()
                               ? b
                               : cursor + (b - a) * static_cast<double>(std::max<size_t>(1, pieces[k].size())) / total;
                words.push_back({ cursor, std::max(e, cursor), pieces[k] });
                cursor = e;
            }
        }
        text.clear();
        start = -1;
        end   = 0;
    };
    for (size_t k = 0; k < tokens.size(); k++) {
        const std::string & piece  = tokens[k].text;
        bool                spaced = !piece.empty() && (piece[0] == ' ' || piece[0] == '\t' || piece[0] == '\n');
        if (!text.empty() && spaced) flush();
        if (start < 0) start = from[k];
        end = std::max(end, to[k]);
        text += piece;
    }
    flush();
    for (size_t k = 1; k < words.size(); k++) {
        words[k].start = std::max(words[k].start, words[k - 1].start);
        words[k].end   = std::max(words[k].end, words[k].start);
    }
    return words;
}

void put_seconds(buf_t * b, double s) { buf_printf(b, "%.3f", std::round(s * 1000.0) / 1000.0); }

void answer_error(buf_t * out, const std::string & id, const char * code, const char * option, const char * message) {
    out->len = 0;
    buf_str(out, "{\"type\":\"error\",\"id\":");
    buf_json_string(out, id.c_str());
    buf_str(out, ",\"error\":");
    error_body(out, code, option, message);
    buf_str(out, "}");
}

/** How much of each voice is done; the streams report at once. */
struct Progress {
    const std::string * id;
    std::mutex          mutex;
    std::vector<double> done;
    double              sent = 0;
};

void on_progress(whisper_context *, whisper_state * state, int percent, void * user_data) {
    auto *                      p = static_cast<Progress *>(user_data);
    std::lock_guard<std::mutex> guard(p->mutex);
    p->done[static_cast<size_t>(whisper_state_voice(state))] = std::clamp(percent, 0, 100) / 100.0;
    double done = 0;
    for (double d : p->done) done += d / static_cast<double>(p->done.size());
    if (done < p->sent + 0.01) return;
    p->sent  = done;
    buf_t b  = {};
    buf_str(&b, "{\"type\":\"progress\",\"id\":");
    buf_json_string(&b, p->id->c_str());
    buf_printf(&b, ",\"done\":%.3f}", done);
    emit(&b);
    free(b.data);
}

/** What the voices of one request read and fill, one voice at a time. */
struct Voices {
    const Request &      request;
    double               duration;
    const uint8_t *      mask;
    int                  n_voices;
    int                  n_frames;
    const int *          speakers;
    std::vector<float>   stno;
    std::vector<Segment> segments;
    int                  retried = 0, cut = 0, total = 0, skipped = 0;
};

void on_voice_begin(whisper_context *, whisper_state * state, int voice, void * user_data) {
    auto * v = static_cast<Voices *>(user_data);
    v->stno.resize(4 * static_cast<size_t>(v->n_frames));
    dicow_stno(v->mask, v->n_voices, v->n_frames, voice, v->stno.data());
    whisper_state_set_stno(state, v->stno.data(), v->n_frames);
}

void on_voice_end(whisper_context *, whisper_state * state, int voice, void * user_data) {
    auto *          v = static_cast<Voices *>(user_data);
    const Request & r = v->request;
    v->total += whisper_state_n_windows_total(state);
    v->skipped += whisper_state_n_windows_skipped(state);
    for (int e = 0, n = whisper_state_n_loop_events(state); e < n; e++) {
        whisper_dicow_loop_event event = whisper_state_get_loop_event(state, e);
        if (event.trimmed) v->cut++;
        else v->retried++;
        // Times and counts only: never what was heard.
        fprintf(stderr, WORKER_NAME ": %s loop guard, voice %d, window at %.2f s, %s, %d retries\n", r.id.c_str(),
                voice, event.seek_cs * 0.01, event.trimmed ? "cut" : "retried", event.retries);
    }
    for (int i = 0, n = whisper_full_n_segments_from_state(state); i < n; i++) {
        std::string text = collapse_spaces(whisper_full_get_segment_text_from_state(state, i));
        if (text.empty()) continue;
        double start = std::clamp(whisper_full_get_segment_t0_from_state(state, i) * 0.01, 0.0, v->duration);
        double end   = std::clamp(whisper_full_get_segment_t1_from_state(state, i) * 0.01, start, v->duration);
        // A voice entering mid-window gets <|0.00|>: start at its turn.
        start = std::min(dicow_segment_start(&r.turns, v->speakers[voice], start, end), end);
        Segment seg{ voice, start, end, text, {} };
        if (r.timestamps) {
            seg.words = dtw_words(state, i, seg);
            if (seg.words.empty()) seg.words = spread_words(seg);
        }
        v->segments.push_back(std::move(seg));
    }
}

/** `text`'s tokens; empty when it cannot be read. */
std::vector<whisper_token> tokens_of(const std::string & text) {
    std::vector<whisper_token> tokens(text.size() + 8);
    int n = whisper_tokenize(ctx, text.c_str(), tokens.data(), static_cast<int>(tokens.size()));
    if (n < 0) {
        tokens.resize(static_cast<size_t>(-n));
        n = whisper_tokenize(ctx, text.c_str(), tokens.data(), static_cast<int>(tokens.size()));
    }
    tokens.resize(static_cast<size_t>(std::max(n, 0)));
    return tokens;
}

/**
 * A word's place in the prompt: its tokens with a space before it, then the
 * separator's, tokenized apart so that a word ending in punctuation (« C++ »)
 * counts as it is sent. The comma and the period are one token each in
 * Whisper's vocabulary, so the last word's period takes its comma's room.
 */
int count_prompt_tokens(const char * word, void *) {
    const auto tokens = tokens_of(std::string(" ") + word);
    return tokens.empty() ? -1 : static_cast<int>(tokens.size() + tokens_of(",").size());
}

/** What the user's words did in one request: counts only, never the words. */
struct WordsUse {
    size_t given = 0, kept = 0;
    int    tokens = 0;
    /** Echoes: stretches decoded again without the prompt, and the lines they replaced. */
    int    again = 0, lines = 0;
    /** Hollow lines decoded again without the prompt, and how many were replaced. */
    int    hollow = 0, hollow_kept = 0;
    /** Uncovered stretches decoded again without the prompt, and how many gave lines. */
    int    uncovered = 0, uncovered_added = 0;
};

/** A line's text tokens, as the guards count them; 0 for an empty line. */
int text_tokens(const Segment & seg) {
    return seg.text.empty() ? 0 : static_cast<int>(tokens_of(" " + seg.text).size());
}

/**
 * One voice decoded again without the prompt, from `from` to `to` seconds (the
 * whole request when both are 0); its lines into `out`. False: the decoder
 * failed or the request was cancelled.
 */
bool decode_plain(Voices & all, const whisper_full_params & with_words, int voice, double from, double to,
                  std::vector<Segment> & out) {
    whisper_full_params params  = with_words;
    params.prompt_tokens        = nullptr;
    params.prompt_n_tokens      = 0;
    params.carry_initial_prompt = false;
    params.n_max_text_ctx       = 0;
    params.progress_callback    = nullptr;
    params.offset_ms            = static_cast<int>(std::floor(from * 1000.0));
    params.duration_ms          = to > from ? std::max(100, static_cast<int>(std::ceil((to - from) * 1000.0))) : 0;
    Voices again{ all.request, all.duration, all.mask, all.n_voices, all.n_frames, all.speakers, {}, {} };
    if (whisper_full_voices(ctx, params, &voice, 1, 1, on_voice_begin, on_voice_end, &again) != 0) return false;
    all.retried += again.retried;
    all.cut += again.cut;
    out = std::move(again.segments);
    return !abort_requested.load();
}

/**
 * Lines of one voice made of the kept words only (`dicow_words_listed`), each
 * starting within DICOW_ECHO_GAP_S of the one before, that hold
 * DICOW_ECHO_MIN_WORDS of them or more together: the prompt heard in noise
 * (« x, x, x », or the list itself). That stretch of the voice, a second
 * either side, is decoded again without the prompt, and the lines it gives
 * whose middle falls inside the stretch take the place of those. A word said
 * once or twice stays as DiCoW wrote it with the words. False: the decoder failed.
 */
bool decode_echoes(Voices & all, const whisper_full_params & with_words, const std::vector<std::string> & kept,
                   WordsUse & use) {
    std::vector<const char *> words;
    for (const auto & w : kept) words.push_back(w.c_str());
    struct Echo {
        int                 voice;
        double              from, to;
        std::vector<size_t> lines;
    };
    std::vector<Echo> echoes;
    for (int voice = 0; voice < all.n_voices; voice++) {
        std::vector<size_t> order;
        for (size_t k = 0; k < all.segments.size(); k++)
            if (all.segments[k].voice == voice) order.push_back(k);
        std::stable_sort(order.begin(), order.end(),
                         [&](size_t a, size_t b) { return all.segments[a].start < all.segments[b].start; });
        Echo group{ voice, 0, 0, {} };
        int  listed = 0;
        auto close  = [&]() {
            if (listed >= DICOW_ECHO_MIN_WORDS) echoes.push_back(group);
            group  = Echo{ voice, 0, 0, {} };
            listed = 0;
        };
        for (size_t k : order) {
            const Segment & seg = all.segments[k];
            const int       n   = dicow_words_listed(seg.text.c_str(), words.data(), words.size());
            if (n == 0) {
                close();
                continue;
            }
            if (!group.lines.empty() && seg.start > group.to + DICOW_ECHO_GAP_S) close();
            if (group.lines.empty()) group.from = seg.start;
            group.to = std::max(group.to, seg.end);
            group.lines.push_back(k);
            listed += n;
        }
        close();
    }
    if (echoes.empty()) return true;
    std::vector<bool>    dropped(all.segments.size(), false);
    std::vector<Segment> added;
    for (const Echo & echo : echoes) {
        if (abort_requested.load()) return true;
        std::vector<Segment> plain;
        if (!decode_plain(all, with_words, echo.voice, std::max(0.0, echo.from - 1.0),
                          std::min(all.duration, echo.to + 1.0), plain)) {
            return abort_requested.load();
        }
        for (size_t k : echo.lines) dropped[k] = true;
        for (auto & seg : plain) {
            const double middle = 0.5 * (seg.start + seg.end);
            if (middle >= echo.from && middle <= echo.to) added.push_back(std::move(seg));
        }
        use.again++;
        use.lines += static_cast<int>(echo.lines.size());
    }
    std::vector<Segment> kept_segments;
    for (size_t k = 0; k < all.segments.size(); k++)
        if (!dropped[k]) kept_segments.push_back(std::move(all.segments[k]));
    for (auto & seg : added) kept_segments.push_back(std::move(seg));
    all.segments = std::move(kept_segments);
    return true;
}

/**
 * Lines DiCoW wrote with the words that hold too little for their length
 * (`dicow_line_hollow`): the prompt can make it write a few words for a long
 * stretch it heard. That stretch of the voice is decoded again without the
 * prompt, and its lines whose middle falls inside replace the line only when
 * they hold more text tokens. False: the decoder failed.
 */
bool decode_hollow(Voices & all, const whisper_full_params & with_words, WordsUse & use) {
    const size_t n = all.segments.size();
    for (size_t k = 0; k < n; k++) {
        if (abort_requested.load()) return true;
        const Segment line = all.segments[k];
        const int     had  = text_tokens(line);
        if (!dicow_line_hollow(line.start, line.end, had)) continue;
        use.hollow++;
        std::vector<Segment> plain;
        if (!decode_plain(all, with_words, line.voice, line.start, line.end, plain)) return abort_requested.load();
        std::vector<Segment> inside;
        int                  now = 0;
        for (auto & seg : plain) {
            const double middle = 0.5 * (seg.start + seg.end);
            if (middle < line.start || middle > line.end) continue;
            now += text_tokens(seg);
            inside.push_back(std::move(seg));
        }
        if (now <= had) continue;
        use.hollow_kept++;
        all.segments[k].text.clear();  // dropped below
        all.segments[k].end = -1.0;
        for (auto & seg : inside) all.segments.push_back(std::move(seg));
    }
    all.segments.erase(std::remove_if(all.segments.begin(), all.segments.end(),
                                      [](const Segment & seg) { return seg.end < 0.0; }),
                       all.segments.end());
    return true;
}

/**
 * Speech that no line covers once the words were heard (`dicow_uncovered`):
 * the prompt can make DiCoW skip a voice's window, or stop it after a name,
 * and write nothing there. Each such stretch of the voice is decoded again
 * without the prompt, and the lines it gives whose middle falls inside are
 * added: nothing is replaced, so nothing can be lost. False: the decoder failed.
 */
bool decode_uncovered(Voices & all, const whisper_full_params & with_words, WordsUse & use) {
    for (int voice = 0; voice < all.n_voices; voice++) {
        std::vector<double> lines;
        for (const auto & seg : all.segments) {
            if (seg.voice != voice) continue;
            lines.push_back(seg.start);
            lines.push_back(seg.end);
        }
        const size_t n_lines = lines.size() / 2;
        long         n       = dicow_uncovered(&all.request.turns, all.speakers[voice], lines.data(), n_lines, nullptr, 0);
        if (n < 0) return false;
        std::vector<double> stretches(2 * static_cast<size_t>(n));
        if (n > 0) dicow_uncovered(&all.request.turns, all.speakers[voice], lines.data(), n_lines, stretches.data(),
                                   static_cast<size_t>(n));
        for (long k = 0; k < n; k++) {
            if (abort_requested.load()) return true;
            const double from = stretches[2 * k], to = stretches[2 * k + 1];
            use.uncovered++;
            std::vector<Segment> plain;
            if (!decode_plain(all, with_words, voice, from, to, plain)) return abort_requested.load();
            bool added = false;
            for (auto & seg : plain) {
                const double middle = 0.5 * (seg.start + seg.end);
                if (middle < from || middle > to) continue;
                all.segments.push_back(std::move(seg));
                added = true;
            }
            if (added) use.uncovered_added++;
        }
    }
    return true;
}

/** Runs one request and writes its answer line (`end`, `cancelled` or `error`) into `out`. */
void run_request(Request & r, buf_t * out) {
    const double started  = now_ms();
    const double duration = static_cast<double>(r.samples.size()) / WORKER_SAMPLE_RATE;
    {
        std::vector<float> pcm(r.samples.size());
        for (size_t i = 0; i < r.samples.size(); i++) pcm[i] = static_cast<float>(r.samples[i]) / 32768.0f;
        // Nothing reads the audio past the spectrogram: 346 MB an hour given back before the decoding.
        std::vector<int16_t>().swap(r.samples);

        // The mel spectrogram once for the whole request; every voice reads it.
        if (whisper_pcm_to_mel(ctx, pcm.data(), static_cast<int>(pcm.size()), threads) != 0) {
            answer_error(out, r.id, "inference_failed", nullptr, "the spectrogram failed");
            return;
        }
    }
    const int n_frames = std::max(DICOW_WINDOW_FRAMES, (whisper_n_len(ctx) + 1) / 2);
    uint8_t * mask     = nullptr;
    int       order[DICOW_MAX_SPEAKERS];
    const int voices   = dicow_voice_mask(&r.turns, n_frames, &mask, order);
    if (voices < 0) {
        answer_error(out, r.id, "out_of_memory", nullptr, "no memory for the voices");
        return;
    }
    Voices               all{ r, duration, mask, voices, n_frames, order, {}, {} };
    // The user's words: whole, in the order given, until the prompt is full.
    WordsUse                   use;
    std::vector<std::string>   kept;
    std::vector<whisper_token> prompt;
    if (!r.words.empty()) {
        std::vector<const char *> given;
        for (const auto & w : r.words) given.push_back(w.c_str());
        use.given = given.size();
        use.kept  = dicow_words_fit(given.data(), given.size(), count_prompt_tokens, nullptr, DICOW_PROMPT_TOKENS, &use.tokens);
        kept.assign(r.words.begin(), r.words.begin() + static_cast<long>(use.kept));
        const auto comma = tokens_of(","), period = tokens_of(".");
        for (size_t i = 0; i < kept.size(); i++) {
            const auto tokens = tokens_of(" " + kept[i]);
            const auto & after = i + 1 < kept.size() ? comma : period;
            prompt.insert(prompt.end(), tokens.begin(), tokens.end());
            prompt.insert(prompt.end(), after.begin(), after.end());
        }
        use.tokens = static_cast<int>(prompt.size());
    }
    std::string          language = r.language;
    int                  from[DICOW_LANGUAGE_WINDOWS];
    const int            heard    = dicow_language_windows(mask, voices, n_frames, from);
    bool                 cancelled = false;

    if (heard < 0) {
        free(mask);
        answer_error(out, r.id, "out_of_memory", nullptr, "no memory for the language's windows");
        return;
    }
    if (heard > 0) {
        if (language.empty()) {
            // Every voice as target: the patch's default when no STNO is set.
            whisper_set_stno(ctx, nullptr, 0);
            const int          languages = whisper_lang_max_id() + 1;
            std::vector<float> probs(static_cast<size_t>(heard * languages), 0.0f);
            for (int w = 0; w < heard && !abort_requested.load(); w++) {
                if (whisper_lang_auto_detect(ctx, from[w] * 1000 / DICOW_STNO_HZ, threads, probs.data() + w * languages) < 0) {
                    free(mask);
                    answer_error(out, r.id, "inference_failed", nullptr, "the language detection failed");
                    return;
                }
            }
            language = whisper_lang_str(dicow_language(probs.data(), heard, languages, whisper_lang_id("en")));
        }

        whisper_full_params params      = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
        params.n_threads                = threads;
        params.greedy.best_of           = 1;
        // Greedy as worker.py; the temperatures serve only the loop guard
        // (a window at n_max without <|endoftext|>, or gzip ratio > 2.4).
        params.temperature              = 0.0f;
        params.temperature_inc          = 0.2f;
        // No window is conditioned on the one before (DiCoW refuses it).
        params.no_context               = true;
        params.n_max_text_ctx           = 0;
        params.no_timestamps            = false;
        params.single_segment           = false;
        params.max_initial_ts           = 0.0f;
        params.suppress_blank           = false;
        params.suppress_nst             = false;
        params.no_speech_thold          = 1.1f;
        params.logprob_thold            = -1e9f;
        params.entropy_thold            = -1e9f;
        params.print_special            = false;
        params.print_progress           = false;
        params.print_realtime           = false;
        params.print_timestamps         = false;
        params.language                 = language.c_str();
        params.translate                = false;
        params.logits_filter_callback   = suppress_logits;
        params.abort_callback           = abort_callback;
        params.abort_callback_user_data = nullptr;
        Progress progress{ &r.id, {}, std::vector<double>(static_cast<size_t>(voices), 0.0) };
        params.progress_callback           = on_progress;
        params.progress_callback_user_data = &progress;
        if (!prompt.empty()) {
            // After <|startofprev|> on every window, and nothing of the window
            // before: the past's room is the prompt's length exactly. whisper.cpp
            // drops it at temperatures from 0.5, as the loop guard's last tries.
            params.prompt_tokens        = prompt.data();
            params.prompt_n_tokens      = static_cast<int>(prompt.size());
            params.carry_initial_prompt = true;
            params.n_max_text_ctx       = static_cast<int>(prompt.size()) + 1;
        }

        // The voices that speak most first, so that the last ones decoded are not alone for long.
        std::vector<int> turn(static_cast<size_t>(voices));
        for (int v = 0; v < voices; v++) turn[static_cast<size_t>(v)] = v;
        std::vector<int> windows(static_cast<size_t>(voices));
        for (int v = 0; v < voices; v++) windows[static_cast<size_t>(v)] = dicow_voice_windows(mask, n_frames, v);
        std::stable_sort(turn.begin(), turn.end(), [&](int a, int b) {
            return windows[static_cast<size_t>(a)] > windows[static_cast<size_t>(b)];
        });
        int status = whisper_full_voices(ctx, params, turn.data(), voices, streams, on_voice_begin, on_voice_end, &all);
        cancelled  = abort_requested.load();
        if (!cancelled && status != 0) {
            free(mask);
            answer_error(out, r.id, "inference_failed", nullptr, "the decoder failed");
            return;
        }
        if (!cancelled && !kept.empty() &&
            !(decode_echoes(all, params, kept, use) && decode_hollow(all, params, use) &&
              decode_uncovered(all, params, use))) {
            free(mask);
            answer_error(out, r.id, "inference_failed", nullptr, "the decoder failed");
            return;
        }
        cancelled = abort_requested.load();
    }
    auto & segments = all.segments;
    free(mask);
    fprintf(stderr, WORKER_NAME ": %s, %.2f s of audio, %d voices, %d of %d windows skipped, in %.0f ms\n",
            r.id.c_str(), duration, voices, all.skipped, all.total, now_ms() - started);
    if (use.given > 0) {
        // Counts only: never a word.
        fprintf(stderr,
                WORKER_NAME ": %s, %zu words given, %zu kept in %d tokens, decoded again: %d echoes, %d hollow lines "
                            "(%d kept), %d uncovered stretches (%d gave lines)\n",
                r.id.c_str(), use.given, use.kept, use.tokens, use.again, use.hollow, use.hollow_kept, use.uncovered,
                use.uncovered_added);
    }
    if (cancelled) {
        out->len = 0;
        buf_str(out, "{\"type\":\"cancelled\",\"id\":");
        buf_json_string(out, r.id.c_str());
        buf_str(out, "}");
        return;
    }

    std::stable_sort(segments.begin(), segments.end(), [](const Segment & a, const Segment & b) {
        if (a.start != b.start) return a.start < b.start;
        if (a.end != b.end) return a.end < b.end;
        return a.voice < b.voice;
    });
    std::string text;
    for (const auto & seg : segments) {
        if (!text.empty()) text += ' ';
        text += seg.text;
    }
    buf_str(out, "{\"type\":\"end\",\"id\":");
    buf_json_string(out, r.id.c_str());
    buf_str(out, ",\"text\":");
    buf_json_string(out, text.c_str());
    buf_str(out, ",\"stop\":\"complete\",\"languages\":[");
    if (heard > 0) buf_json_string(out, language.c_str());
    buf_str(out, "],\"segments\":[");
    for (size_t k = 0; k < segments.size(); k++) {
        const Segment & seg = segments[k];
        if (k > 0) buf_str(out, ",");
        buf_str(out, "{\"start\":");
        put_seconds(out, seg.start);
        buf_str(out, ",\"end\":");
        put_seconds(out, seg.end);
        buf_str(out, ",\"text\":");
        buf_json_string(out, seg.text.c_str());
        buf_str(out, ",\"speaker\":");
        if (r.speakers) buf_printf(out, "%d", seg.voice);
        else buf_str(out, "null");
        buf_str(out, "}");
    }
    buf_str(out, "]");
    if (r.timestamps) {
        // In the segments' order, so the client puts each word back in its segment by text.
        buf_str(out, ",\"tokens\":[");
        bool first = true;
        for (const auto & seg : segments) {
            for (size_t k = 0; k < seg.words.size(); k++) {
                const Word & w = seg.words[k];
                if (!first) buf_str(out, ",");
                first = false;
                buf_str(out, "{\"start\":");
                put_seconds(out, w.start);
                buf_str(out, ",\"end\":");
                put_seconds(out, w.end);
                buf_str(out, ",\"text\":");
                buf_json_string(out, (k == 0 ? w.text : " " + w.text).c_str());
                buf_str(out, "}");
            }
        }
        buf_str(out, "]");
    }
    buf_printf(out, ",\"guard\":{\"retried\":%d,\"cut\":%d},\"windows\":{\"total\":%d,\"skipped\":%d}", all.retried,
               all.cut, all.total, all.skipped);
    if (use.given > 0) {
        buf_printf(out,
                   ",\"words\":{\"method\":\"prompt/4\",\"given\":%zu,\"kept\":%zu,\"prompt_tokens\":%d,\"again\":%d,"
                   "\"lines\":%d,\"hollow\":%d,\"hollow_kept\":%d,\"uncovered\":%d,\"uncovered_added\":%d}",
                   use.given, use.kept, use.tokens, use.again, use.lines, use.hollow, use.hollow_kept, use.uncovered,
                   use.uncovered_added);
    }
    buf_str(out, "}");
}

void * run_thread(void *) {
    pthread_mutex_lock(&lock);
    for (;;) {
        while (!quitting && (current == nullptr || !current->running)) pthread_cond_wait(&changed, &lock);
        if (current == nullptr || !current->running) break;
        Request * r = current;
        pthread_mutex_unlock(&lock);

        buf_t out = {};
        run_request(*r, &out);

        // The request is over before its answer leaves: the client may send
        // the next one as soon as it reads it.
        pthread_mutex_lock(&lock);
        current = nullptr;
        abort_requested.store(false);
        pthread_cond_broadcast(&changed);
        pthread_mutex_unlock(&lock);
        emit(&out);
        free(out.data);
        delete r;
        pthread_mutex_lock(&lock);
    }
    pthread_mutex_unlock(&lock);
    return nullptr;
}

/** Drops the request being received (under the lock) and refuses it. */
void refuse_current(const char * id, const char * code, const char * option, const char * message) {
    Request * r = current;
    current     = nullptr;
    pthread_mutex_unlock(&lock);
    delete r;
    emit_error(id, code, option, message);
}

void on_chunk(const message_t * m) {
    if (!m->has_seq || m->pcm == nullptr || m->seq < 0 || m->seq != std::floor(m->seq)) {
        emit_error(m->id, "invalid_argument", "seq", "a chunk needs a seq and pcm");
        return;
    }
    pthread_mutex_lock(&lock);
    if (current != nullptr && current->id != m->id) {
        pthread_mutex_unlock(&lock);
        emit_error(m->id, "busy", nullptr, "the worker runs one request at a time");
        return;
    }
    if (current != nullptr && current->running) {
        pthread_mutex_unlock(&lock);
        emit_error(m->id, "invalid_argument", "type", "the request is already transcribing");
        return;
    }
    long expected = current == nullptr ? 0 : current->next_seq;
    if (static_cast<long>(m->seq) != expected) {
        refuse_current(m->id, "invalid_argument", "seq", "chunks must come in order from seq 0");
        return;
    }
    if (m->pcm_len > (WORKER_MAX_CHUNK_BYTES + 2) / 3 * 4) {
        refuse_current(m->id, "invalid_argument", "pcm", "a chunk carries at most 10 s of audio");
        return;
    }
    std::vector<unsigned char> bytes(m->pcm_len / 4 * 3 + 3);
    long                       n = base64_decode(m->pcm, m->pcm_len, bytes.data());
    if (n < 0 || n % 2 != 0) {
        refuse_current(m->id, "invalid_argument", "pcm", "pcm must be base64 PCM16");
        return;
    }
    if (current == nullptr) {
        current     = new Request();
        current->id = m->id;
    }
    size_t add   = static_cast<size_t>(n) / 2;
    size_t limit = static_cast<size_t>(MAX_AUDIO_MS * WORKER_SAMPLE_RATE / 1000);
    if (current->samples.size() + add > limit) {
        refuse_current(m->id, "too_long", nullptr, "more audio than one request takes");
        return;
    }
    // The wire is little-endian, like this Mac.
    size_t at = current->samples.size();
    current->samples.resize(at + add);
    memcpy(current->samples.data() + at, bytes.data(), add * sizeof(int16_t));
    current->next_seq++;
    pthread_mutex_unlock(&lock);
}

/** The primary subtag, lowercased ("fr-FR" is "fr"), if whisper.cpp knows it; else empty. */
std::string whisper_language(const char * tag) {
    std::string primary;
    for (const char * p = tag; *p != '\0' && *p != '-' && *p != '_'; p++) {
        primary.push_back(static_cast<char>(std::tolower(static_cast<unsigned char>(*p))));
    }
    if (primary.empty() || primary.size() > 3 || whisper_lang_id(primary.c_str()) < 0) return {};
    return primary;
}

void on_transcribe(const message_t * m, dicow_members * members) {
    dicow_turns * turns = &members->turns;
    pthread_mutex_lock(&lock);
    Request * r    = current;
    bool      mine = r != nullptr && r->id == m->id;
    if (r != nullptr && (!mine || r->running)) {
        pthread_mutex_unlock(&lock);
        emit_error(m->id, "busy", nullptr, "the worker runs one request at a time");
        return;
    }
    const char * option   = nullptr;
    const char * message  = nullptr;
    std::string  language = m->language == nullptr ? "" : whisper_language(m->language);
    if (!mine || r->samples.empty()) {
        option  = "pcm";
        message = "the request has no audio";
    } else if (!m->has_sample_rate || m->sample_rate != WORKER_SAMPLE_RATE) {
        option  = "sample_rate";
        message = "audio must be 16000 Hz";
    } else if (m->language != nullptr && language.empty()) {
        option  = "language";
        message = "this model does not take that language";
    } else if (members->words.invalid != nullptr) {
        option  = "words";
        message = members->words.invalid;
    } else if ((message = dicow_turns_check(turns, static_cast<double>(r->samples.size()) / WORKER_SAMPLE_RATE)) !=
               nullptr) {
        option = "turns";
    }
    if (message != nullptr) {
        if (mine) {
            refuse_current(m->id, "invalid_argument", option, message);
            return;
        }
        pthread_mutex_unlock(&lock);
        emit_error(m->id, "invalid_argument", option, message);
        return;
    }
    r->timestamps = m->timestamps;
    r->speakers   = m->speakers;
    r->language   = language;
    // The request takes the turns; the parser's are empty for the next line.
    r->turns = *turns;
    *turns   = dicow_turns{};
    r->words.assign(members->words.items, members->words.items + members->words.n);
    r->running = true;
    abort_requested.store(false);
    pthread_cond_broadcast(&changed);
    pthread_mutex_unlock(&lock);
}

void on_cancel(const message_t * m) {
    pthread_mutex_lock(&lock);
    Request * r = current;
    if (r == nullptr || r->id != m->id) {
        // Already answered, or never seen: nothing to stop.
        pthread_mutex_unlock(&lock);
        return;
    }
    if (r->running) {
        // The run thread answers `cancelled` once the decoder stops.
        abort_requested.store(true);
        pthread_mutex_unlock(&lock);
        return;
    }
    current = nullptr;
    pthread_mutex_unlock(&lock);
    emit_cancelled(r->id.c_str());
    delete r;
}

void on_line(char * line, size_t len) {
    size_t i = 0;
    while (i < len && (line[i] == ' ' || line[i] == '\t' || line[i] == '\r')) i++;
    if (i == len) return;
    message_t     m;
    dicow_members members{};
    if (!parse_message(line, len, &m, dicow_members_hook, &members) || m.type == nullptr) {
        dicow_members_free(&members);
        emit_error(nullptr, "invalid_json", nullptr, "a line is not a JSON object with a type");
        return;
    }
    bool chunk = strcmp(m.type, "chunk") == 0;
    bool run   = strcmp(m.type, "transcribe") == 0;
    bool stop  = strcmp(m.type, "cancel") == 0;
    if (!chunk && !run && !stop) emit_error(nullptr, "invalid_argument", "type", "unknown message type");
    else if (!valid_id(m.id)) emit_error(nullptr, "invalid_argument", "id", "a request needs an id of 1 to 256 bytes");
    else if (chunk) on_chunk(&m);
    else if (run) on_transcribe(&m, &members);
    else on_cancel(&m);
    dicow_members_free(&members);
}

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------

void usage() {
    fputs("usage: " WORKER_NAME " worker MODEL.bin [--device gpu|cpu] [--threads N] [--voices N]\n"
          "       " WORKER_NAME " --version\n",
          stderr);
}

void emit_ready(double load_ms) {
    buf_t b = {};
    buf_printf(&b, "{\"type\":\"ready\",\"protocol\":%d,\"version\":", WORKER_PROTOCOL);
    buf_json_string(&b, whisper_version());
    buf_str(&b, ",\"worker\":");
    buf_json_string(&b, WORKER_NAME " " WORKER_REVISION);
    buf_str(&b, ",\"model\":{\"arch\":\"dicow\",\"languages\":[");
    for (int id = 0; id <= whisper_lang_max_id(); id++) {
        if (id > 0) buf_str(&b, ",");
        buf_json_string(&b, whisper_lang_str(id));
    }
    buf_str(&b, "],\"language_detect\":true,\"timestamps\":\"word\",\"word_times\":\"dtw-large-v3-mid/1\"");
    buf_printf(&b, ",\"max_audio_ms\":%lld},\"load_ms\":%.0f}", MAX_AUDIO_MS, load_ms);
    emit(&b);
    free(b.data);
}

}  // namespace

int main(int argc, char ** argv) {
    signal(SIGPIPE, SIG_IGN);
    worker_io_set_name(WORKER_NAME);
    if (argc == 2 && strcmp(argv[1], "--version") == 0) {
        printf("%s %s (whisper.cpp %s, %s, patch %s)\n", WORKER_NAME, WORKER_REVISION, whisper_version(),
               WHISPER_SOURCE_REVISION, DICOW_PATCH_SHA256);
        return 0;
    }
    if (argc < 3 || strcmp(argv[1], "worker") != 0) {
        usage();
        return 2;
    }
    const char * path    = argv[2];
    bool         use_gpu = true;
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
            char * end = nullptr;
            long   n   = strtol(argv[++i], &end, 10);
            if (end == nullptr || *end != '\0' || n < 1 || n > 64) {
                emit_fatal("invalid_argument", "--threads takes 1 to 64");
                return 1;
            }
            threads = static_cast<int>(n);
        } else if (strcmp(argv[i], "--voices") == 0 && i + 1 < argc) {
            char * end = nullptr;
            long   n   = strtol(argv[++i], &end, 10);
            if (end == nullptr || *end != '\0' || n < 1 || n > 3) {
                emit_fatal("invalid_argument", "--voices takes 1 to 3");
                return 1;
            }
            streams = static_cast<int>(n);
        } else {
            emit_fatal("invalid_argument", "unknown option");
            return 1;
        }
    }

    whisper_log_set(log_callback, nullptr);
    double started = now_ms();
    // Missing, unreadable, or outside what the sandbox lets it read (the
    // models folder); or not a GGML file at all, the file's fault too.
    int fd = open(path, O_RDONLY);
    if (fd < 0) {
        emit_fatal("model_file", strerror(errno));
        return 1;
    }
    uint32_t magic = 0;
    ssize_t  got   = read(fd, &magic, sizeof magic);
    close(fd);
    if (got != static_cast<ssize_t>(sizeof magic) || magic != static_cast<uint32_t>(GGML_FILE_MAGIC)) {
        emit_fatal("model_file", "not a GGML model");
        return 1;
    }
    whisper_context_params cparams = whisper_context_default_params();
    cparams.use_gpu                = use_gpu;
    cparams.flash_attn             = true;
    cparams.dtw_token_timestamps   = true;
    // large-v3's ten heads, never the turbo heads in DiCoW's generation_config.json.
    cparams.dtw_aheads_preset = WHISPER_AHEADS_LARGE_V3;
    ctx                       = whisper_init_from_file_with_params(path, cparams);
    if (ctx == nullptr) {
        emit_fatal("model_load", "whisper.cpp could not load the model");
        return 1;
    }
    if (!whisper_model_has_fddt(ctx)) {
        // Whisper, but not DiCoW: the file's fault.
        emit_fatal("model_file", "the model has no FDDT layers");
        whisper_free(ctx);
        return 1;
    }

    // The run thread gets a generous stack: the library is C++ underneath.
    pthread_attr_t attr;
    pthread_attr_init(&attr);
    pthread_attr_setstacksize(&attr, 16 * 1024 * 1024);
    pthread_t runner;
    if (pthread_create(&runner, &attr, run_thread, nullptr) != 0) {
        emit_fatal("model_load", "cannot start the run thread");
        whisper_free(ctx);
        return 1;
    }
    pthread_attr_destroy(&attr);
    emit_ready(now_ms() - started);

    read_input(on_line);

    // End of input: let a running request finish, cancel one still receiving audio.
    pthread_mutex_lock(&lock);
    while (current != nullptr && current->running) pthread_cond_wait(&changed, &lock);
    Request * left = current;
    current        = nullptr;
    quitting       = true;
    pthread_cond_broadcast(&changed);
    pthread_mutex_unlock(&lock);
    if (left != nullptr) {
        emit_error(left->id.c_str(), "cancelled", nullptr, "stdin closed");
        delete left;
    }
    pthread_join(runner, nullptr);
    whisper_free(ctx);
    return 0;
}
