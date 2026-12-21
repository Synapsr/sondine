// sondine-dicow-cli: standalone native DiCoW v3.3 large runner on patched whisper.cpp (Metal).
// Reads raw 16 kHz mono PCM16 LE + `speech diarize --format json` output, runs target-speaker
// DiCoW with diagonal FDDT, silent-window skipping, and WHISPER_AHEADS_LARGE_V3 DTW word timing,
// and writes a scorable JSON file.

#include "whisper.h"
#include "json.hpp"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <iostream>
#include <limits>
#include <map>
#include <string>
#include <utility>
#include <vector>

using json = nlohmann::json;

static constexpr int SAMPLE_RATE = 16000;
static constexpr double STNO_HZ  = 50.0;

// Exact suppress_tokens from BUT-FIT/DiCoW_v3_3_large/generation_config.json (rev e4198692)
static const int DICOW_SUPPRESS_TOKENS[] = {
    1, 2, 7, 8, 9, 10, 14, 25, 26, 27, 28, 29, 31, 58, 59, 60, 61, 62, 63,
    90, 91, 92, 93, 359, 503, 522, 542, 873, 893, 902, 918, 922, 931, 1350,
    1853, 1982, 2460, 2627, 3246, 3253, 3268, 3536, 3846, 3961, 4183, 4667,
    6585, 6647, 7273, 9061, 9383, 10428, 10929, 11938, 12033, 12331, 12562,
    13793, 14157, 14635, 15265, 15618, 16553, 16604, 18362, 18956, 20075,
    21675, 22520, 26130, 26161, 26435, 28279, 29464, 31650, 32302, 32470,
    36865, 42863, 47425, 49870, 50254, 50258, 50359, 50360, 50361, 50362, 50363
};

static void dicow_logits_filter(
        struct whisper_context * ctx,
        struct whisper_state * /*state*/,
        const whisper_token_data * /*tokens*/,
        int /*n_tokens*/,
        float * logits,
        void * /*user_data*/) {
    const int n_vocab = whisper_n_vocab(ctx);
    for (int id : DICOW_SUPPRESS_TOKENS) {
        if (id >= 0 && id < n_vocab) {
            logits[id] = -std::numeric_limits<float>::infinity();
        }
    }
}

static std::string trim_collapse_spaces(const std::string & s) {
    std::string out;
    out.reserve(s.size());
    bool in_space = true;
    for (unsigned char c : s) {
        if (c == ' ' || c == '\t' || c == '\r' || c == '\n') {
            if (!in_space) {
                out.push_back(' ');
                in_space = true;
            }
        } else {
            out.push_back(static_cast<char>(c));
            in_space = false;
        }
    }
    if (!out.empty() && out.back() == ' ') {
        out.pop_back();
    }
    return out;
}

static double round3(double x) {
    return std::round(x * 1000.0) / 1000.0;
}

struct WordToken {
    double start;
    double end;
    std::string text;
    int speaker;
};

struct SegmentOut {
    int speaker;
    double start;
    double end;
    std::string text;
    std::vector<WordToken> words;
    std::vector<WordToken> words_mid;
};

static std::vector<WordToken> synthesize_segment_words(const SegmentOut & seg, double duration_s) {
    std::vector<std::string> words;
    {
        size_t i = 0;
        while (i < seg.text.size()) {
            while (i < seg.text.size() && seg.text[i] == ' ') ++i;
            size_t j = i;
            while (j < seg.text.size() && seg.text[j] != ' ') ++j;
            if (j > i) words.push_back(seg.text.substr(i, j - i));
            i = j;
        }
    }
    std::vector<WordToken> out;
    if (words.empty()) return out;
    double span = std::max(0.0, seg.end - seg.start);
    double total_w = 0.0;
    for (const auto & w : words) total_w += std::max<size_t>(1, w.size());
    double cursor = seg.start;
    for (size_t idx = 0; idx < words.size(); ++idx) {
        double w_end = (idx + 1 == words.size())
            ? std::min(seg.end, duration_s)
            : std::min({seg.end, duration_s, cursor + span * (std::max<size_t>(1, words[idx].size()) / total_w)});
        double w_start = std::min(cursor, w_end);
        out.push_back({round3(w_start), round3(std::max(w_end, w_start)), idx == 0 ? words[idx] : (" " + words[idx]), seg.speaker});
        cursor = w_end;
    }
    return out;
}

static std::vector<WordToken> extract_dtw_words(
        struct whisper_context * ctx,
        int i_seg,
        int speaker_id,
        double seg_start,
        double seg_end,
        double duration_s,
        bool use_dtw,
        bool midpoint_interval = false) {
    const int n_tok = whisper_full_n_tokens(ctx, i_seg);
    const whisper_token eot = whisper_token_eot(ctx);

    struct RawTok {
        std::string text;
        double t_dtw_s;
    };
    std::vector<RawTok> text_toks;
    text_toks.reserve(n_tok);
    bool any_dtw = false;
    for (int j = 0; j < n_tok; ++j) {
        whisper_token_data td = whisper_full_get_token_data(ctx, i_seg, j);
        if (td.id >= eot) continue;
        const char * txt = whisper_full_get_token_text(ctx, i_seg, j);
        if (!txt || txt[0] == '\0') continue;
        double dtw_s = (use_dtw && td.t_dtw >= 0) ? (static_cast<double>(td.t_dtw) * 0.01) : -1.0;
        if (dtw_s >= 0.0) any_dtw = true;
        text_toks.push_back({std::string(txt), dtw_s});
    }

    if (!use_dtw || !any_dtw || text_toks.empty()) {
        return {};
    }

    // Fill any missing t_dtw monotonically and compute per-token (start, end).
    // Standard mode: tok_st[k] = t_dtw[k], tok_en[k] = t_dtw[k+1] (or seg_end).
    // Midpoint-boundary mode: tok_st[k] = (t_prev + t_cur)/2, tok_en[k] = (t_cur + t_next)/2,
    // placing boundaries midway between consecutive DTW anchors so each token stays centered on t_dtw[k].
    std::vector<double> dtw_t(text_toks.size()), tok_st(text_toks.size()), tok_en(text_toks.size());
    double prev_t = seg_start;
    for (size_t k = 0; k < text_toks.size(); ++k) {
        double t = text_toks[k].t_dtw_s >= 0.0 ? text_toks[k].t_dtw_s : prev_t;
        t = std::clamp(t, seg_start, seg_end);
        dtw_t[k] = t;
        prev_t = t;
    }
    if (midpoint_interval) {
        for (size_t k = 0; k < text_toks.size(); ++k) {
            tok_st[k] = (k == 0) ? seg_start : 0.5 * (dtw_t[k - 1] + dtw_t[k]);
            tok_en[k] = (k + 1 < text_toks.size()) ? 0.5 * (dtw_t[k] + dtw_t[k + 1]) : seg_end;
            tok_en[k] = std::max(tok_st[k], tok_en[k]);
        }
    } else {
        for (size_t k = 0; k < text_toks.size(); ++k) {
            tok_st[k] = dtw_t[k];
            tok_en[k] = (k + 1 < text_toks.size()) ? std::max(dtw_t[k], dtw_t[k + 1]) : std::max(dtw_t[k], seg_end);
        }
    }

    // Group BPE tokens into whitespace-delimited words
    std::vector<WordToken> words;
    std::string cur_str;
    double cur_st = -1.0;
    double cur_en = 0.0;

    auto flush_word = [&]() {
        std::string cleaned = trim_collapse_spaces(cur_str);
        if (!cleaned.empty()) {
            double st = std::clamp(cur_st, seg_start, std::min(seg_end, duration_s));
            double en = std::clamp(std::max(cur_en, st + 0.02), st, std::min(seg_end, duration_s));
            // Split if multiple whitespace-separated pieces ended up in one token
            std::vector<std::string> pieces;
            size_t i = 0;
            while (i < cleaned.size()) {
                while (i < cleaned.size() && cleaned[i] == ' ') ++i;
                size_t j = i;
                while (j < cleaned.size() && cleaned[j] != ' ') ++j;
                if (j > i) pieces.push_back(cleaned.substr(i, j - i));
                i = j;
            }
            if (pieces.size() == 1) {
                words.push_back({round3(st), round3(en), words.empty() ? pieces[0] : (" " + pieces[0]), speaker_id});
            } else if (pieces.size() > 1) {
                double span = std::max(0.02, en - st);
                double tot_c = 0.0;
                for (const auto & p : pieces) tot_c += std::max<size_t>(1, p.size());
                double c = st;
                for (size_t pi = 0; pi < pieces.size(); ++pi) {
                    double pe = (pi + 1 == pieces.size()) ? en : (c + span * (std::max<size_t>(1, pieces[pi].size()) / tot_c));
                    words.push_back({round3(c), round3(std::max(pe, c + 0.02)), words.empty() ? pieces[pi] : (" " + pieces[pi]), speaker_id});
                    c = pe;
                }
            }
        }
        cur_str.clear();
        cur_st = -1.0;
        cur_en = 0.0;
    };

    for (size_t k = 0; k < text_toks.size(); ++k) {
        const std::string & piece = text_toks[k].text;
        const bool starts_ws = !piece.empty() && (piece[0] == ' ' || piece[0] == '\t' || piece[0] == '\n');
        if (!cur_str.empty() && starts_ws) {
            flush_word();
        }
        if (cur_st < 0.0) cur_st = tok_st[k];
        cur_en = std::max(cur_en, tok_en[k]);
        cur_str += piece;
    }
    flush_word();

    for (size_t i = 0; i < words.size(); ++i) {
        if (i > 0 && words[i].start < words[i - 1].start) {
            words[i].start = words[i - 1].start;
        }
        if (words[i].end < words[i].start) {
            words[i].end = words[i].start;
        }
    }
    return words;
}

static void print_usage(const char * prog) {
    std::fprintf(stderr,
        "Usage: %s --model <ggml.bin> --pcm <mix.pcm> --diar-json <diar.json> --out <out.json> "
        "[--meeting <id>] [--language <lang>] [--threads N] [--no-dtw] [--no-gpu]\n",
        prog);
}

int main(int argc, char ** argv) {
    std::string model_path, pcm_path, diar_path, out_path, meeting_id, language;
    int threads = 4;
    bool use_dtw = true;
    bool use_gpu = true;

    for (int i = 1; i < argc; ++i) {
        std::string a = argv[i];
        auto next = [&]() -> std::string {
            if (i + 1 >= argc) { print_usage(argv[0]); std::exit(2); }
            return argv[++i];
        };
        if (a == "--model") model_path = next();
        else if (a == "--pcm") pcm_path = next();
        else if (a == "--diar-json") diar_path = next();
        else if (a == "--out") out_path = next();
        else if (a == "--meeting") meeting_id = next();
        else if (a == "--language") language = next();
        else if (a == "--threads") threads = std::stoi(next());
        else if (a == "--no-dtw") use_dtw = false;
        else if (a == "--no-gpu") use_gpu = false;
        else { print_usage(argv[0]); return 2; }
    }
    if (model_path.empty() || pcm_path.empty() || diar_path.empty() || out_path.empty()) {
        print_usage(argv[0]);
        return 2;
    }

    // 1. Read PCM16 LE mono 16 kHz audio
    std::vector<float> samples;
    {
        std::ifstream f(pcm_path, std::ios::binary | std::ios::ate);
        if (!f) { std::fprintf(stderr, "Failed to open PCM: %s\n", pcm_path.c_str()); return 1; }
        const size_t nbytes = static_cast<size_t>(f.tellg());
        f.seekg(0);
        std::vector<int16_t> pcm16(nbytes / 2);
        f.read(reinterpret_cast<char *>(pcm16.data()), pcm16.size() * sizeof(int16_t));
        samples.resize(pcm16.size());
        for (size_t i = 0; i < pcm16.size(); ++i) {
            samples[i] = static_cast<float>(pcm16[i]) / 32768.0f;
        }
    }
    const double duration_s = static_cast<double>(samples.size()) / SAMPLE_RATE;

    // 2. Read diarization JSON (speech diarize --format json output or cached wrapper with "segments")
    std::vector<std::vector<std::pair<double, double>>> turns_list;
    {
        std::ifstream f(diar_path);
        if (!f) { std::fprintf(stderr, "Failed to open diar JSON: %s\n", diar_path.c_str()); return 1; }
        json dj = json::parse(f);
        std::map<int, std::vector<std::pair<double, double>>> spk_turns;
        for (const auto & seg : dj.at("segments")) {
            double st = seg.at("start").get<double>();
            double en = seg.at("end").get<double>();
            int spk   = seg.at("speaker").get<int>();
            if (en > st) spk_turns[spk].push_back({st, en});
        }
        // Remap speakers to 0..K-1 ordered by first appearance (exact worker.py logic)
        std::vector<std::pair<double, int>> order;
        for (const auto & kv : spk_turns) {
            double first_t = 1e18;
            for (const auto & t : kv.second) first_t = std::min(first_t, t.first);
            order.push_back({first_t, kv.first});
        }
        std::sort(order.begin(), order.end());
        for (const auto & p : order) {
            turns_list.push_back(std::move(spk_turns[p.second]));
        }
        if (turns_list.empty()) {
            turns_list.push_back({{0.0, duration_s}});
        }
    }
    const int n_spk = static_cast<int>(turns_list.size());

    // 3. Load patched whisper.cpp DiCoW model
    const auto t_load0 = std::chrono::steady_clock::now();
    whisper_context_params cparams = whisper_context_default_params();
    cparams.use_gpu = use_gpu;
    cparams.flash_attn = true;
    cparams.dtw_token_timestamps = use_dtw;
    cparams.dtw_aheads_preset = WHISPER_AHEADS_LARGE_V3;

    whisper_context * ctx = whisper_init_from_file_with_params(model_path.c_str(), cparams);
    if (!ctx) {
        std::fprintf(stderr, "Failed to load model: %s\n", model_path.c_str());
        return 1;
    }
    if (!whisper_model_has_fddt(ctx)) {
        std::fprintf(stderr, "WARNING: model does not contain DiCoW FDDT layers!\n");
    }
    const double load_s = std::chrono::duration<double>(std::chrono::steady_clock::now() - t_load0).count();

    const auto t_asr0 = std::chrono::steady_clock::now();

    // 4. Compute log-mel spectrogram ONCE for the whole meeting
    if (whisper_pcm_to_mel(ctx, samples.data(), static_cast<int>(samples.size()), threads) != 0) {
        std::fprintf(stderr, "whisper_pcm_to_mel failed\n");
        whisper_free(ctx);
        return 1;
    }
    const int n_mel_len = whisper_n_len(ctx);
    const int num_stno_frames = std::max(1500, (n_mel_len + 1) / 2);

    // Build diarization binary mask [n_spk][num_stno_frames]
    std::vector<uint8_t> diar_mask(static_cast<size_t>(n_spk) * num_stno_frames, 0);
    for (int s = 0; s < n_spk; ++s) {
        for (const auto & turn : turns_list[s]) {
            int f0 = std::clamp(static_cast<int>(std::llround(turn.first * STNO_HZ)), 0, num_stno_frames);
            int f1 = std::clamp(static_cast<int>(std::llround(turn.second * STNO_HZ)), 0, num_stno_frames);
            for (int f = f0; f < f1; ++f) {
                diar_mask[static_cast<size_t>(s) * num_stno_frames + f] = 1;
            }
        }
    }

    // 5. Auto-detect language once on the most active 30s window with all-target STNO (exact worker.py)
    std::string resolved_lang = language;
    if (resolved_lang.empty()) {
        std::vector<int> any_speech(num_stno_frames, 0);
        for (int f = 0; f < num_stno_frames; ++f) {
            for (int s = 0; s < n_spk; ++s) {
                if (diar_mask[static_cast<size_t>(s) * num_stno_frames + f]) {
                    any_speech[f] = 1;
                    break;
                }
            }
        }
        const int win_stno = std::min(1500, num_stno_frames);
        int cur_sum = 0;
        for (int f = 0; f < win_stno; ++f) cur_sum += any_speech[f];
        int best_sum = cur_sum;
        int best_stno = 0;
        for (int f = win_stno; f < num_stno_frames; ++f) {
            cur_sum += any_speech[f] - any_speech[f - win_stno];
            if (cur_sum > best_sum) {
                best_sum = cur_sum;
                best_stno = f - win_stno + 1;
            }
        }
        whisper_set_stno(ctx, nullptr, 0); // all-target
        std::vector<float> lang_probs(whisper_lang_max_id() + 1, 0.0f);
        int lang_id = whisper_lang_auto_detect(ctx, best_stno * 20, threads, lang_probs.data());
        if (lang_id >= 0) {
            resolved_lang = whisper_lang_str(lang_id);
        } else {
            resolved_lang = "fr";
        }
    }

    // 6. Transcribe each speaker sequentially with its 4-channel STNO mask
    whisper_full_params wparams = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
    wparams.n_threads         = threads;
    wparams.greedy.best_of    = 1;
    wparams.temperature       = 0.0f;
    wparams.temperature_inc   = 0.2f; // used ONLY by DiCoW anti-loop guard (n_max or gzip > 2.4)
    wparams.no_context        = true;
    wparams.n_max_text_ctx    = 0;
    wparams.no_timestamps     = false;
    wparams.single_segment    = false;
    wparams.max_initial_ts    = 0.0f;
    wparams.suppress_blank    = false;
    wparams.suppress_nst      = false;
    wparams.no_speech_thold   = 1.1f;
    wparams.logprob_thold     = -1e9f;
    wparams.entropy_thold     = -1e9f;
    wparams.print_special     = false;
    wparams.print_progress    = false;
    wparams.print_realtime    = false;
    wparams.print_timestamps  = false;
    wparams.language          = resolved_lang.c_str();
    wparams.translate         = false;
    wparams.logits_filter_callback = dicow_logits_filter;

    std::vector<SegmentOut> all_segments;
    json j_loop_events = json::array();
    std::vector<float> stno_buf(4 * static_cast<size_t>(num_stno_frames));
    int windows_total = 0;
    int windows_skipped = 0;

    for (int s = 0; s < n_spk; ++s) {
        // Compute 4-channel STNO: [0]=sil, [1]=target, [2]=non_target, [3]=overlap
        for (int f = 0; f < num_stno_frames; ++f) {
            const float tgt_on = static_cast<float>(diar_mask[static_cast<size_t>(s) * num_stno_frames + f]);
            float others_silent = 1.0f;
            for (int o = 0; o < n_spk; ++o) {
                if (o == s) continue;
                if (diar_mask[static_cast<size_t>(o) * num_stno_frames + f]) {
                    others_silent = 0.0f;
                    break;
                }
            }
            const float sil        = (1.0f - tgt_on) * others_silent;
            const float target     = tgt_on * others_silent;
            const float non_target = (1.0f - tgt_on) * (1.0f - others_silent);
            const float overlap    = tgt_on - target;
            stno_buf[4 * f + 0] = sil;
            stno_buf[4 * f + 1] = target;
            stno_buf[4 * f + 2] = non_target;
            stno_buf[4 * f + 3] = overlap;
        }

        whisper_set_stno(ctx, stno_buf.data(), num_stno_frames);

        // Pass n_samples = 0 to reuse precomputed mel spectrogram
        if (whisper_full(ctx, wparams, nullptr, 0) != 0) {
            std::fprintf(stderr, "whisper_full failed for speaker %d\n", s);
            whisper_free(ctx);
            return 1;
        }
        windows_total   += whisper_n_windows_total(ctx);
        windows_skipped += whisper_n_windows_skipped(ctx);

        const int n_loop_ev = whisper_n_loop_events(ctx);
        for (int li = 0; li < n_loop_ev; ++li) {
            const whisper_dicow_loop_event ev = whisper_get_loop_event(ctx, li);
            const double win_st = round3(static_cast<double>(ev.seek_cs) * 0.01);
            const double win_en = round3(std::min(duration_s, win_st + 30.0));
            const std::string reason = (ev.hit_nmax && ev.gzip_ratio > 2.4f)
                ? "n_max+gzip>2.4"
                : (ev.hit_nmax ? "n_max" : "gzip>2.4");
            const std::string outcome = ev.trimmed
                ? "trimmed_after_T=1.0"
                : ("retry_ok_T=" + std::to_string(ev.resolved_temp).substr(0, 3));
            std::fprintf(stderr,
                "[LOOP-GUARD] meeting=%s spk=S%d window=[%.2f-%.2fs] reason=%s ratio=%.2f outcome=%s retries=%d\n",
                meeting_id.c_str(), s, win_st, win_en, reason.c_str(), ev.gzip_ratio, outcome.c_str(), ev.retries);
            j_loop_events.push_back({
                {"meeting", meeting_id},
                {"speaker", s},
                {"window_start_s", win_st},
                {"window_end_s", win_en},
                {"reason", reason},
                {"hit_nmax", ev.hit_nmax != 0},
                {"gzip_ratio", round3(ev.gzip_ratio)},
                {"resolved_temp", ev.resolved_temp},
                {"trimmed", ev.trimmed != 0},
                {"retries", ev.retries},
            });
        }

        const int n_segs = whisper_full_n_segments(ctx);
        for (int i = 0; i < n_segs; ++i) {
            const char * raw_txt = whisper_full_get_segment_text(ctx, i);
            std::string txt = trim_collapse_spaces(raw_txt ? raw_txt : "");
            if (txt.empty()) continue;
            double st = std::clamp(static_cast<double>(whisper_full_get_segment_t0(ctx, i)) * 0.01, 0.0, duration_s);
            double en = std::clamp(static_cast<double>(whisper_full_get_segment_t1(ctx, i)) * 0.01, st, duration_s);
            SegmentOut seg{s, round3(st), round3(en), txt, {}, {}};
            seg.words = extract_dtw_words(ctx, i, s, seg.start, seg.end, duration_s, use_dtw, false);
            seg.words_mid = extract_dtw_words(ctx, i, s, seg.start, seg.end, duration_s, use_dtw, true);
            if (seg.words.empty()) {
                seg.words = synthesize_segment_words(seg, duration_s);
                seg.words_mid = seg.words;
            }
            all_segments.push_back(std::move(seg));
        }
    }

    const double asr_s = std::chrono::duration<double>(std::chrono::steady_clock::now() - t_asr0).count();

    // 7. Sort chronologically (matching worker.py)
    std::sort(all_segments.begin(), all_segments.end(), [](const SegmentOut & a, const SegmentOut & b) {
        if (a.start != b.start) return a.start < b.start;
        if (a.end != b.end) return a.end < b.end;
        return a.speaker < b.speaker;
    });

    json j_segs = json::array();
    json j_toks = json::array();
    json j_toks_mid = json::array();
    for (const auto & seg : all_segments) {
        j_segs.push_back({
            {"speaker", seg.speaker},
            {"start", seg.start},
            {"end", seg.end},
            {"text", seg.text},
        });
        for (const auto & w : seg.words) {
            j_toks.push_back({
                {"speaker", w.speaker},
                {"start", w.start},
                {"end", w.end},
                {"text", w.text},
            });
        }
        for (const auto & w : seg.words_mid) {
            j_toks_mid.push_back({
                {"speaker", w.speaker},
                {"start", w.start},
                {"end", w.end},
                {"text", w.text},
            });
        }
    }

    json out = {
        {"meeting", meeting_id},
        {"duration_s", round3(duration_s)},
        {"load_s", round3(load_s)},
        {"asr_s", round3(asr_s)},
        {"rtfx_asr", round3(asr_s > 0 ? duration_s / asr_s : 0.0)},
        {"language", resolved_lang},
        {"n_spk", n_spk},
        {"dtw", use_dtw},
        {"windows_total", windows_total},
        {"windows_skipped", windows_skipped},
        {"loop_guard_events", j_loop_events},
        {"segments", j_segs},
        {"tokens", j_toks},
        {"tokens_midpoint", j_toks_mid},
    };

    std::ofstream fout(out_path);
    fout << out.dump(2) << "\n";
    fout.close();

    std::fprintf(stderr,
        "[DICOW-NATIVE] %s dur=%.1fs load=%.2fs asr=%.2fs rtfx=%.2fx spk=%d lang=%s segs=%zu wins=%d/%d_skipped dtw=%d\n",
        meeting_id.c_str(), duration_s, load_s, asr_s, asr_s > 0 ? duration_s / asr_s : 0.0,
        n_spk, resolved_lang.c_str(), all_segments.size(), windows_skipped, windows_total, use_dtw ? 1 : 0);

    whisper_free(ctx);
    return 0;
}
