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
#include "dicow-words.hpp"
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
#define WORKER_REVISION "1"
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
/** `--words`: what the worker does with a request's `words` (dicow-words.hpp); none, today's. */
dicow_words::Options words_options;

void suppress_logits(whisper_context * c, whisper_state *, const whisper_token_data *, int, float * logits, void *) {
    const int n_vocab = whisper_n_vocab(c);
    for (int id : SUPPRESS_TOKENS) {
        if (id < n_vocab) logits[id] = -std::numeric_limits<float>::infinity();
    }
}

/** `--words boost` (B): the suppressed tokens, then the tree's bonus. */
void boost_logits(whisper_context * c, whisper_state * s, const whisper_token_data * tokens, int n, float * logits, void * user_data) {
    suppress_logits(c, s, tokens, n, logits, nullptr);
    dicow_words::boost_logits(c, s, tokens, n, logits, *static_cast<const dicow_words::Boost *>(user_data));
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
    /** `words`: the user's words (dicow-words.hpp), read only with `--words`. */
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
    /** `--words check`: what was weighed in this segment, by piece of its text. */
    struct Weighed {
        int         piece, count, word;
        std::string heard, form;
        float       delta;
        bool        agree, replaced;
    };
    std::vector<Weighed> weighed;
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
    /** `--words check`: each voice's windows as decoded, and where their segments went. */
    bool                              keep_windows = false;
    int                               unweighed    = 0;
    std::vector<dicow_words::Window>  windows;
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
    // `--words check`: the windows as their decoder kept them, and where each segment's tokens sit in them.
    const size_t first_window = v->windows.size();
    if (v->keep_windows) {
        for (int k = 0, n = whisper_state_n_windows_decoded(state); k < n; k++) {
            dicow_words::Window w;
            w.voice = voice;
            w.seek  = whisper_state_window_seek(state, k);
            for (int j = 0, m = whisper_state_window_n_tokens(state, k); j < m; j++) w.tokens.push_back(whisper_state_window_token(state, k, j));
            v->windows.push_back(std::move(w));
        }
    }
    std::vector<int> cursor(v->windows.size() - first_window, 0);
    for (int i = 0, n = whisper_full_n_segments_from_state(state); i < n; i++) {
        if (v->keep_windows) {
            const int k = whisper_full_get_segment_window_from_state(state, i);
            std::string text = collapse_spaces(whisper_full_get_segment_text_from_state(state, i));
            if (k >= 0 && static_cast<size_t>(k) < cursor.size()) {
                auto & w  = v->windows[first_window + static_cast<size_t>(k)];
                const int nt = whisper_full_n_tokens_from_state(state, i);
                // The segment's tokens, found in its window from where the one before ended.
                int at = -1;
                for (int s = cursor[static_cast<size_t>(k)]; s + nt <= static_cast<int>(w.tokens.size()) && at < 0; s++) {
                    bool same = true;
                    for (int j = 0; j < nt && same; j++) same = w.tokens[static_cast<size_t>(s + j)] == whisper_full_get_token_data_from_state(state, i, j).id;
                    if (same) at = s;
                }
                if (at >= 0) {
                    cursor[static_cast<size_t>(k)] = at + nt;
                    w.segments.push_back({ at, at + nt, text.empty() ? -1 : static_cast<int>(v->segments.size()) });
                }
            }
        }
        std::string text = collapse_spaces(whisper_full_get_segment_text_from_state(state, i));
        if (text.empty()) continue;
        double start = std::clamp(whisper_full_get_segment_t0_from_state(state, i) * 0.01, 0.0, v->duration);
        double end   = std::clamp(whisper_full_get_segment_t1_from_state(state, i) * 0.01, start, v->duration);
        // A voice entering mid-window gets <|0.00|>: start at its turn.
        start = std::min(dicow_segment_start(&r.turns, v->speakers[voice], start, end), end);
        Segment seg{ voice, start, end, text, {}, {} };
        if (r.timestamps) {
            seg.words = dtw_words(state, i, seg);
            if (seg.words.empty()) seg.words = spread_words(seg);
        }
        v->segments.push_back(std::move(seg));
    }
}

/** Tokens greedy decoding never chooses: the model's suppressed ones and the special ones but EOT and timestamps. */
std::vector<bool> banned_tokens() {
    const int         n_vocab = whisper_n_vocab(ctx);
    std::vector<bool> banned(static_cast<size_t>(n_vocab), false);
    for (int id : SUPPRESS_TOKENS)
        if (id < n_vocab) banned[static_cast<size_t>(id)] = true;
    for (int id = whisper_token_eot(ctx) + 1; id < whisper_token_beg(ctx) && id < n_vocab; id++) banned[static_cast<size_t>(id)] = true;
    return banned;
}

/**
 * `--words check` (C): where words of a segment sound like a word of the list,
 * the window is encoded again for that voice and both spellings decoded after
 * the same prefix, each with the token that followed; the list's replaces the
 * words heard when it is more probable by τ nats. Nothing else moves.
 */
bool check_words(Voices & all, const std::string & language, const dicow_words::List & list, float tau) {
    using namespace dicow_words;
    // The context's own state: the first stream's, free once the voices are done; no memory more.
    const int           n_vocab = whisper_n_vocab(ctx);
    const auto          banned  = banned_tokens();
    const whisper_token eot     = whisper_token_eot(ctx);
    const std::vector<whisper_token> init = { whisper_token_sot(ctx), whisper_token_lang(ctx, whisper_lang_id(language.c_str())),
                                              whisper_token_transcribe(ctx) };
    std::vector<float> stno(4 * static_cast<size_t>(all.n_frames));
    int                stno_voice = -1;
    bool               ok         = true;
    for (size_t wi = 0; wi < all.windows.size() && ok && !abort_requested.load(); wi++) {
        const Window & w = all.windows[wi];
        // The window's words: token ranges that start with a space, or after a timestamp.
        struct Piece {
            int from, to, segment, piece;
            std::string text;
        };
        std::vector<Piece> pieces;
        for (size_t si = 0; si < w.segments.size(); si++) {
            const int seg = w.segments[si].segment;
            const int a   = w.segments[si].from;
            const int b   = w.segments[si].to;
            int       n_piece = 0;
            for (int t = a; t < b; t++) {
                if (w.tokens[static_cast<size_t>(t)] >= eot) continue;
                const char * text  = whisper_token_to_str(ctx, w.tokens[static_cast<size_t>(t)]);
                bool         space = text != nullptr && text[0] == ' ';
                bool         after = t == a || w.tokens[static_cast<size_t>(t - 1)] >= eot;
                if (space || after || pieces.empty() || pieces.back().segment != seg) {
                    pieces.push_back({ t, t + 1, seg, n_piece++, text == nullptr ? "" : (space ? text + 1 : text) });
                } else {
                    pieces.back().to = t + 1;
                    pieces.back().text += text == nullptr ? "" : text;
                }
            }
        }
        struct Found {
            int         p0, count, word;
            float       delta;
            bool        agree;
            std::string form;  // the list's word as it would be written here
        };
        std::vector<Found> found;
        bool               encoded = false;
        for (size_t p = 0; p < pieces.size() && ok; p++) {
            if (pieces[p].segment < 0) continue;
            std::string run, heard;
            for (size_t m = 1; m <= 3 && p + m <= pieces.size() && pieces[p + m - 1].segment == pieces[p].segment; m++) {
                run += pieces[p + m - 1].text;
                heard += (m > 1 ? " " : "") + pieces[p + m - 1].text;
                const std::string key = key_of(run);
                if (key.empty()) continue;
                const std::string heard_low = dicow_words::lower(heard), run_low = dicow_words::lower(run);
                for (size_t k = 0; k < list.words.size() && ok; k++) {
                    if (list.keys[k].empty() || heard_low == list.lowers[k] || run_low == list.lowers[k]) continue;
                    if (!sounds_like(key, list.keys[k])) continue;
                    if (!encoded) {
                        if (stno_voice != w.voice) {
                            dicow_stno(all.mask, all.n_voices, all.n_frames, w.voice, stno.data());
                            whisper_set_stno(ctx, stno.data(), all.n_frames);
                            stno_voice = w.voice;
                        }
                        ok      = whisper_encode(ctx, w.seek, threads) == 0;
                        encoded = true;
                        if (!ok) break;
                    }
                    const int from = pieces[p].from, to = pieces[p + m - 1].to;
                    std::vector<whisper_token> prefix = init;
                    prefix.insert(prefix.end(), w.tokens.begin(), w.tokens.begin() + from);
                    const whisper_token next = to < static_cast<int>(w.tokens.size()) ? w.tokens[static_cast<size_t>(to)] : eot;
                    const char * first = whisper_token_to_str(ctx, w.tokens[static_cast<size_t>(from)]);
                    const std::string space = first != nullptr && first[0] == ' ' ? " " : "";
                    // The list's word in the case of the words heard, and as the user wrote it.
                    std::vector<std::string> forms = { starts_upper(heard) ? capitalized(list.lowers[k]) : list.lowers[k] };
                    if (list.words[k] != forms[0]) forms.push_back(list.words[k]);
                    std::vector<whisper_token> theirs(w.tokens.begin() + from, w.tokens.begin() + to);
                    theirs.push_back(next);
                    // The window put back holds the timestamps between its segments: it may pass the
                    // decoder's 448 tokens, which it never did as decoded (a word of the list takes at most 31). Not weighed then.
                    if (static_cast<int>(prefix.size() + std::max<size_t>(theirs.size(), 32)) > whisper_n_text_ctx(ctx)) {
                        all.unweighed++;
                        continue;
                    }
                    if (whisper_decode(ctx, prefix.data(), static_cast<int>(prefix.size()), 0, threads) != 0) {
                        ok = false;
                        break;
                    }
                    // whisper.cpp fills only the last token's row of a batch.
                    const float * last = whisper_get_logits(ctx) + (prefix.size() - 1) * static_cast<size_t>(n_vocab);
                    std::vector<float> logits(last, last + n_vocab);
                    int best = -1;
                    for (int i = 0; i < n_vocab; i++)
                        if (!banned[static_cast<size_t>(i)] && (best < 0 || logits[static_cast<size_t>(i)] > logits[static_cast<size_t>(best)])) best = i;
                    const int n_past = static_cast<int>(prefix.size());
                    double    b = 0;
                    ok = score_tail(ctx, n_past, theirs, logits.data(), n_vocab, banned, threads, &b);
                    double      a    = -std::numeric_limits<double>::infinity();
                    std::string form;
                    for (const auto & f : forms) {
                        std::vector<whisper_token> mine = tokens_of(ctx, space + f);
                        if (mine.empty() || !ok) continue;
                        mine.push_back(next);
                        double x = 0;
                        ok = score_tail(ctx, n_past, mine, logits.data(), n_vocab, banned, threads, &x);
                        if (ok && x > a) a = x, form = f;
                    }
                    if (!ok) break;
                    if (form.empty()) continue;
                    found.push_back({ static_cast<int>(p), static_cast<int>(m), static_cast<int>(k), static_cast<float>(a - b),
                                      best == w.tokens[static_cast<size_t>(from)], form });
                }
            }
        }
        // Replaced: the most probable first, never two over the same words.
        std::stable_sort(found.begin(), found.end(), [](const Found & x, const Found & y) { return x.delta > y.delta; });
        std::vector<bool> taken(pieces.size(), false);
        std::vector<std::vector<std::pair<int, Found>>> edits(all.segments.size());
        for (const Found & f : found) {
            const Piece & p0   = pieces[static_cast<size_t>(f.p0)];
            Segment &     seg  = all.segments[static_cast<size_t>(p0.segment)];
            std::string   heard;
            bool          free = true;
            for (int m = 0; m < f.count; m++) {
                heard += (m > 0 ? " " : "") + pieces[static_cast<size_t>(f.p0 + m)].text;
                free = free && !taken[static_cast<size_t>(f.p0 + m)];
            }
            auto parts = pieces_of(seg.text);
            std::string written;
            for (int m = 0; m < f.count && p0.piece + m < static_cast<int>(parts.size()); m++)
                written += (m > 0 ? " " : "") + parts[static_cast<size_t>(p0.piece + m)];
            bool replace = free && f.delta > tau && written == heard;
            if (replace)
                for (int m = 0; m < f.count; m++) taken[static_cast<size_t>(f.p0 + m)] = true;
            seg.weighed.push_back({ p0.piece, f.count, f.word, heard, f.form, f.delta, f.agree, replace });
            if (replace) edits[static_cast<size_t>(p0.segment)].emplace_back(p0.piece, f);
        }
        for (size_t si = 0; si < edits.size(); si++) {
            if (edits[si].empty()) continue;
            Segment & seg   = all.segments[si];
            auto      parts = pieces_of(seg.text);
            // Last first, so the pieces before keep their place.
            std::sort(edits[si].begin(), edits[si].end(), [](const auto & x, const auto & y) { return x.first > y.first; });
            for (const auto & [piece, f] : edits[si]) {
                if (piece + f.count > static_cast<int>(parts.size())) continue;
                parts.erase(parts.begin() + piece + 1, parts.begin() + piece + f.count);
                parts[static_cast<size_t>(piece)] = f.form;
                if (seg.words.size() == parts.size() + static_cast<size_t>(f.count) - 1) {
                    Word merged{ seg.words[static_cast<size_t>(piece)].start, seg.words[static_cast<size_t>(piece + f.count - 1)].end,
                                 f.form };
                    seg.words.erase(seg.words.begin() + piece + 1, seg.words.begin() + piece + f.count);
                    seg.words[static_cast<size_t>(piece)] = merged;
                }
            }
            std::string text;
            for (const auto & part : parts) text += (text.empty() ? "" : " ") + part;
            seg.text = text;
        }
    }
    return ok;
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
    Voices               all{ r, duration, mask, voices, n_frames, order, {}, {}, 0, 0, 0, 0, false, 0, {} };
    // The user's words, only with `--words`: without them, nothing below differs from today.
    dicow_words::List    list;
    if (words_options.method != dicow_words::Method::none) dicow_words::build(ctx, r.words, list);
    const bool           with_words = !list.empty();
    std::vector<whisper_token> prompt;
    dicow_words::Boost   boost{ &list, words_options };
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
        if (with_words) {
            using dicow_words::Method;
            if (words_options.method == Method::prompt || words_options.method == Method::sentence) {
                // After <|startofprev|> on every window, and nothing of the window before.
                prompt = dicow_words::tokens_of(ctx, " " + dicow_words::prompt_text(list, words_options.method));
                params.prompt_tokens        = prompt.data();
                params.prompt_n_tokens      = static_cast<int>(prompt.size());
                params.carry_initial_prompt = true;
                params.n_max_text_ctx       = static_cast<int>(prompt.size()) + 1;
            } else if (words_options.method == Method::boost) {
                params.logits_filter_callback           = boost_logits;
                params.logits_filter_callback_user_data = &boost;
            } else if (words_options.method == Method::check) {
                all.keep_windows = true;
            }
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
        if (!cancelled && all.keep_windows && !check_words(all, language, list, words_options.strength)) {
            free(mask);
            answer_error(out, r.id, "inference_failed", nullptr, "the second opinion failed");
            return;
        }
        cancelled = abort_requested.load();
    }
    auto & segments = all.segments;
    free(mask);
    fprintf(stderr, WORKER_NAME ": %s, %.2f s of audio, %d voices, %d of %d windows skipped, in %.0f ms\n",
            r.id.c_str(), duration, voices, all.skipped, all.total, now_ms() - started);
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
    if (with_words) {
        // What the words did; only with `--words` and a list.
        static const char * const METHODS[] = { "none", "prompt", "sentence", "boost", "check" };
        buf_str(out, ",\"words\":{\"method\":");
        buf_json_string(out, METHODS[static_cast<int>(words_options.method)]);
        buf_printf(out, ",\"count\":%zu,\"prompt_tokens\":%zu,\"boosted\":%d,\"flips\":%d,\"broken\":%d,\"unweighed\":%d,\"weighed\":[",
                   list.words.size(), prompt.size(), list.boosted.load(), list.flips.load(), list.broken.load(), all.unweighed);
        bool first = true;
        for (size_t k = 0; k < segments.size(); k++) {
            for (const auto & w : segments[k].weighed) {
                if (!first) buf_str(out, ",");
                first = false;
                buf_printf(out, "{\"segment\":%zu,\"piece\":%d,\"count\":%d,\"word\":", k, w.piece, w.count);
                buf_json_string(out, list.words[static_cast<size_t>(w.word)].c_str());
                buf_str(out, ",\"heard\":");
                buf_json_string(out, w.heard.c_str());
                buf_str(out, ",\"form\":");
                buf_json_string(out, w.form.c_str());
                buf_printf(out, ",\"delta\":%.3f,\"agree\":%s,\"replaced\":%s}", w.delta, w.agree ? "true" : "false",
                           w.replaced ? "true" : "false");
            }
        }
        buf_str(out, "]}");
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

void on_transcribe(const message_t * m, dicow_turns * turns, std::vector<std::string> * words, bool words_invalid) {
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
    } else if (words_invalid) {
        option  = "words";
        message = "words is an array of up to 500 words of 1 to 100 bytes";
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
    r->words = std::move(*words);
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

/** The members past protocol 3: `turns`, and `words` (an array of strings). */
struct Members {
    dicow_turns              turns{};
    std::vector<std::string> words;
    bool                     words_invalid = false;
};

bool members_hook(const char * key, cursor_t * c, bool * handled, void * user_data) {
    auto * m = static_cast<Members *>(user_data);
    if (strcmp(key, "words") != 0) return dicow_turns_hook(key, c, handled, &m->turns);
    *handled = true;
    m->words.clear();
    skip_ws(c);
    if (c->p >= c->end || *c->p != '[') {
        m->words_invalid = true;
        return skip_value(c, 0);
    }
    c->p++;
    for (;;) {
        skip_ws(c);
        if (c->p >= c->end) return false;
        if (*c->p == ']') {
            c->p++;
            return true;
        }
        if (*c->p != '"') return false;
        c->p++;
        char * text = nullptr;
        size_t n    = 0;
        if (!parse_string(c, &text, &n)) return false;
        if (n > 0 && n <= 100 && m->words.size() < 500) m->words.emplace_back(text, n);
        else m->words_invalid = true;
        skip_ws(c);
        if (c->p >= c->end) return false;
        if (*c->p == ',') c->p++;
        else if (*c->p != ']') return false;
    }
}

void on_line(char * line, size_t len) {
    size_t i = 0;
    while (i < len && (line[i] == ' ' || line[i] == '\t' || line[i] == '\r')) i++;
    if (i == len) return;
    message_t   m;
    Members     members;
    dicow_turns & turns = members.turns;
    if (!parse_message(line, len, &m, members_hook, &members) || m.type == nullptr) {
        dicow_turns_free(&turns);
        emit_error(nullptr, "invalid_json", nullptr, "a line is not a JSON object with a type");
        return;
    }
    bool chunk = strcmp(m.type, "chunk") == 0;
    bool run   = strcmp(m.type, "transcribe") == 0;
    bool stop  = strcmp(m.type, "cancel") == 0;
    if (!chunk && !run && !stop) emit_error(nullptr, "invalid_argument", "type", "unknown message type");
    else if (!valid_id(m.id)) emit_error(nullptr, "invalid_argument", "id", "a request needs an id of 1 to 256 bytes");
    else if (chunk) on_chunk(&m);
    else if (run) on_transcribe(&m, &turns, &members.words, members.words_invalid);
    else on_cancel(&m);
    dicow_turns_free(&turns);
}

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------

void usage() {
    fputs("usage: " WORKER_NAME " worker MODEL.bin [--device gpu|cpu] [--threads N] [--voices N]\n"
          "           [--words prompt|sentence|boost|check] [--words-strength X] [--words-first X]\n"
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
        } else if (strcmp(argv[i], "--words") == 0 && i + 1 < argc) {
            const char * method = argv[++i];
            using dicow_words::Method;
            if (strcmp(method, "prompt") == 0) words_options.method = Method::prompt;
            else if (strcmp(method, "sentence") == 0) words_options.method = Method::sentence;
            else if (strcmp(method, "boost") == 0) words_options.method = Method::boost;
            else if (strcmp(method, "check") == 0) words_options.method = Method::check;
            else {
                emit_fatal("invalid_argument", "--words takes prompt, sentence, boost or check");
                return 1;
            }
        } else if ((strcmp(argv[i], "--words-strength") == 0 || strcmp(argv[i], "--words-first") == 0) && i + 1 < argc) {
            const bool first = strcmp(argv[i], "--words-first") == 0;
            char *     end   = nullptr;
            float      x     = strtof(argv[++i], &end);
            if (end == nullptr || *end != '\0' || !std::isfinite(x)) {
                emit_fatal("invalid_argument", "--words-strength and --words-first take a number");
                return 1;
            }
            (first ? words_options.first : words_options.strength) = x;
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
