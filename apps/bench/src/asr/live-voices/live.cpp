// Who is speaking, live: speech.cpp's diarizer in its `low_latency` mode gives each voice's turns as they
// are said, and one recognition model reads them. Events as JSON Lines on stdout, at the pace of the audio.
//
//   clang++ -std=c++17 -O2 live.cpp -I SPEECH -L SPEECH -lspeech -Wl,-rpath,SPEECH -framework IOKit -framework CoreFoundation -o live
//   live DIARIZER ASR AUDIO.pcm [--language fr] [--every 1.0] [--ahead 0] [--longest 15] [--loops 1] [--limit S] [--fast]
//        [--no-draft] [--diarizer-device gpu|cpu] [--chunk N] [--right N] [--fifo N] [--cache N] [--period N]
//
// Built with -DTRANSCRIBE=1, it also reads an ASR written `transcribe:MODEL.gguf` with transcribe.cpp, linked as
// apps/desktop/scripts/transcribe-worker.mjs links it, its two metallibs beside the binary.
//
// AUDIO is 16 kHz mono s16le, `-` for stdin. SPEECH holds speech.cpp 0.9.3 (speech.h, libspeech.dylib).
// ASR `-` runs the diarizer alone. --chunk to --period replace the diarizer's own streaming settings, in 80 ms frames.
//   --every   seconds of new audio before an open turn is read again; 0 gives final texts only
//   --ahead   how far past what the diarizer has settled a provisional reading hears
//   --longest seconds after which a voice that never pauses is cut, at the quietest point of the last two
//   --loops   plays the audio that many times in a row
//   --fast    does not wait for the clock and reads final turns only: for accuracy, never for delays
//
// Turns are rival.ts's: a voice's segments under 0.5 s apart are one turn while it stays under 10 s, turns under
// 0.2 s are dropped, each is heard with 0.15 s on both sides. Final turns go first, oldest first; between them the
// open turn with the most unread audio is read again, its last text as the draft.
//
//   {"type":"provisional"|"final","turn","speaker","start","end","heard","asked","at","compute","text"}
//     times in seconds of audio; `asked` when the reading could start, `at` when its text came out, on the same clock
//   {"type":"minute","at","footprint_mb","diarizer_busy","asr_busy","cpu","cpu_j","gpu","behind","queue_max"}   every minute,
//     busy, CPU and GPU in seconds since the start, GPU as the driver counts it for this process
//   {"type":"done", ...}
#include "speech.h"
#ifdef TRANSCRIBE
#include "transcribe.h"
#endif

#include <algorithm>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include <CoreFoundation/CoreFoundation.h>
#include <IOKit/IOKitLib.h>
#include <libproc.h>
#include <mach/mach.h>
#include <sys/resource.h>
#include <unistd.h>

namespace {

constexpr int    RATE     = 16000;
constexpr double JOIN     = 0.5;
constexpr double LONGEST  = 10.0;
constexpr double SHORTEST = 0.2;
constexpr double PAD      = 0.15;
constexpr double PIECE    = 0.08;

using clock_type = std::chrono::steady_clock;

struct Turn {
    int         id      = -1;
    int         speaker = 0;
    double      start   = 0;
    double      end     = 0;
    double      heard   = 0;  // where its last provisional reading stopped
    double      asked   = 0;
    std::string text;         // that reading's text, the next one's draft
};

std::mutex              lock;
std::condition_variable wake;
std::vector<float>      audio;     // what may still be read, from sample `dropped` of the meeting on
size_t                  dropped = 0;
bool                    audio_over = false;
bool                    turns_over = false;
std::deque<Turn>        finals;
std::map<int, Turn>     open_turns;  // by voice
double                  settled     = 0;
size_t                  queue_max   = 0;
double                  diarizer_s  = 0;
double                  asr_s       = 0;
int                     next_turn   = 0;
clock_type::time_point  started;

/** With `lock` held: how many samples have been heard since the start. */
size_t heard_samples() {
    return dropped + audio.size();
}

/** With `lock` held: a copy of the meeting's samples between two places. */
std::vector<float> between(size_t from, size_t to) {
    from = std::max(from, dropped);
    return { audio.begin() + long(from - dropped), audio.begin() + long(std::max(from, to) - dropped) };
}

double now() {
    return std::chrono::duration<double>(clock_type::now() - started).count();
}

void check(speech_status status, const char * what) {
    if (status == SPEECH_OK) return;
    std::fprintf(stderr, "live: %s: %s\n", what, speech_last_error());
    std::exit(1);
}

std::string quoted(const std::string & text) {
    std::string out = "\"";
    for (unsigned char c : text) {
        if (c == '"' || c == '\\') { out += '\\'; out += char(c); }
        else if (c < 0x20) { char hex[8]; std::snprintf(hex, sizeof hex, "\\u%04x", c); out += hex; }
        else out += char(c);
    }
    return out + "\"";
}

double footprint_mb() {
    task_vm_info_data_t    info;
    mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
    if (task_info(mach_task_self(), TASK_VM_INFO, task_info_t(&info), &count) != KERN_SUCCESS) return -1;
    return double(info.phys_footprint) / 1048576.0;
}

double cpu_s() {
    rusage used{};
    getrusage(RUSAGE_SELF, &used);
    return double(used.ru_utime.tv_sec + used.ru_stime.tv_sec) + double(used.ru_utime.tv_usec + used.ru_stime.tv_usec) / 1e6;
}

/** The CPU energy of this process, in joules, as sondine-meter reads it. The GPU's is not in it. */
double cpu_j() {
    rusage_info_v6 info{};
    if (proc_pid_rusage(getpid(), RUSAGE_INFO_V6, reinterpret_cast<rusage_info_t *>(&info)) != 0) return -1;
    return double(info.ri_energy_nj) / 1e9;
}

/** The GPU time of this process, from the driver's user clients (what Activity Monitor shows). */
double gpu_s() {
    io_iterator_t accelerators = 0;
    if (IOServiceGetMatchingServices(kIOMainPortDefault, IOServiceMatching("IOAccelerator"), &accelerators) != KERN_SUCCESS) return -1;
    const std::string mine  = "pid " + std::to_string(getpid()) + ",";
    int64_t           total = 0;
    for (io_object_t accelerator; (accelerator = IOIteratorNext(accelerators)) != 0; IOObjectRelease(accelerator)) {
        io_iterator_t clients = 0;
        if (IORegistryEntryGetChildIterator(accelerator, kIOServicePlane, &clients) != KERN_SUCCESS) continue;
        for (io_object_t client; (client = IOIteratorNext(clients)) != 0; IOObjectRelease(client)) {
            char      name[256] = "";
            CFTypeRef creator   = IORegistryEntryCreateCFProperty(client, CFSTR("IOUserClientCreator"), kCFAllocatorDefault, 0);
            if (creator == nullptr) continue;
            CFStringGetCString(CFStringRef(creator), name, sizeof name, kCFStringEncodingUTF8);
            CFRelease(creator);
            if (std::strncmp(name, mine.c_str(), mine.size()) != 0) continue;
            CFTypeRef usage = IORegistryEntryCreateCFProperty(client, CFSTR("AppUsage"), kCFAllocatorDefault, 0);
            if (usage == nullptr) continue;
            for (CFIndex i = 0; i < CFArrayGetCount(CFArrayRef(usage)); i++) {
                int64_t    ns    = 0;
                const auto value = CFDictionaryGetValue(CFDictionaryRef(CFArrayGetValueAtIndex(CFArrayRef(usage), i)), CFSTR("accumulatedGPUTime"));
                if (value != nullptr && CFNumberGetValue(CFNumberRef(value), kCFNumberSInt64Type, &ns)) total += ns;
            }
            CFRelease(usage);
        }
        IOObjectRelease(clients);
    }
    IOObjectRelease(accelerators);
    return double(total) / 1e9;
}

speech_model * load(const char * path, const char * device = nullptr) {
    speech_load_params * params = nullptr;
    check(speech_load_params_new(&params), "load");
    check(speech_load_params_set_warmup(params, 1), "warmup");
    if (device != nullptr) check(speech_load_params_set_device(params, device), device);
    speech_model * model = nullptr;
    check(speech_model_load(path, params, &model), path);
    speech_load_params_free(params);
    return model;
}

/** Reads the source to the shared buffer, at the clock's pace unless `fast`. */
void hear(FILE * source, bool fast, int loops, double limit) {
    std::vector<int16_t> piece(size_t(PIECE * RATE));
    size_t               total = 0;
    const size_t         most  = limit > 0 ? size_t(limit * RATE) : SIZE_MAX;
    while (total < most) {
        const size_t got = std::fread(piece.data(), 2, std::min(piece.size(), most - total), source);
        if (got == 0) {
            if (--loops <= 0 || std::fseek(source, 0, SEEK_SET) != 0) break;
            continue;
        }
        total += got;
        // A piece exists once its last sample has been said.
        if (!fast) std::this_thread::sleep_until(started + std::chrono::duration_cast<clock_type::duration>(
                                                               std::chrono::duration<double>(double(total) / RATE)));
        {
            std::lock_guard<std::mutex> hold(lock);
            for (size_t i = 0; i < got; i++) audio.push_back(float(piece[i]) / 32768.0f);
        }
        wake.notify_all();
    }
    {
        std::lock_guard<std::mutex> hold(lock);
        audio_over = true;
    }
    wake.notify_all();
}

struct Options {
    const char * language = "fr";
    double       every    = 1.0;
    double       ahead    = 0;
    double       longest  = 15;
    bool         draft    = true;
    const char * device   = nullptr;  // the diarizer's
    std::vector<std::pair<speech_option, int64_t>> streaming;
};

/** With `lock` held: the middle of the quietest 0.1 s between two times. */
double quietest(double from, double to) {
    const size_t step = RATE / 10;
    double       best = to, least = INFINITY;
    for (size_t at = size_t(from * RATE); at + step <= std::min(size_t(to * RATE), heard_samples()); at += step / 2) {
        double energy = 0;
        for (size_t i = at; i < at + step; i++) energy += double(audio[i - dropped]) * double(audio[i - dropped]);
        if (energy < least) { least = energy; best = double(at + step / 2) / RATE; }
    }
    return best;
}

/** With `lock` held: the voice's open turn will not grow any more. */
void close(int speaker) {
    auto it = open_turns.find(speaker);
    if (it == open_turns.end()) return;
    Turn turn = it->second;
    open_turns.erase(it);
    if (turn.end - turn.start < SHORTEST) return;
    turn.asked = now();
    finals.push_back(turn);
    queue_max = std::max(queue_max, finals.size());
}

/** With `lock` held: the segments given since, then what the voices speaking now settle. */
void follow(const speech_diarization * diarization, size_t & given, int speakers, double longest, std::map<int, double> & ends, std::map<int, double> & cuts) {
    for (const size_t n = speech_diarization_segment_count(diarization); given < n; given++) {
        double start = 0, end = 0;
        int    speaker = 0;
        check(speech_diarization_segment(diarization, given, &start, &end, &speaker), "segment");
        if (const auto cut = cuts.find(speaker); cut != cuts.end()) {
            start = std::max(start, cut->second);
            cuts.erase(cut);
            if (end <= start) {
                open_turns.erase(speaker);
                continue;
            }
        }
        auto it = open_turns.find(speaker);
        // `ends` holds the last final segment's end: an open turn without one is only what is being said.
        const bool joins = it != open_turns.end() && (ends.count(speaker) == 0 || (start - ends[speaker] < JOIN && end - it->second.start < LONGEST));
        if (!joins) {
            // What was being said has become another turn: this one ends with its last final segment.
            if (it != open_turns.end()) it->second.end = ends[speaker];
            close(speaker);
            Turn turn;
            turn.id      = next_turn++;
            turn.speaker = speaker;
            turn.start   = start;
            it           = open_turns.emplace(speaker, turn).first;
        }
        it->second.end = end;
        ends[speaker]  = end;
    }
    settled = speech_diarization_settled(diarization);
    for (int speaker = 0; speaker < speakers; speaker++) {
        double     start    = 0;
        const bool speaking = speech_diarization_speaking(diarization, speaker, &start) == 1;
        auto       it       = open_turns.find(speaker);
        if (it != open_turns.end() && ends.count(speaker) != 0) {
            const bool may_join = speaking ? start - ends[speaker] < JOIN && settled - it->second.start < LONGEST
                                           : settled - ends[speaker] < JOIN;
            if (!may_join) {
                it->second.end = ends[speaker];
                close(speaker);
                ends.erase(speaker);
                it = open_turns.end();
            }
        }
        if (!speaking) continue;
        if (it == open_turns.end()) {
            Turn turn;
            turn.id      = next_turn++;
            turn.speaker = speaker;
            turn.start   = start;
            it           = open_turns.emplace(speaker, turn).first;
            ends.erase(speaker);
        }
        if (!std::isfinite(settled)) continue;
        it->second.end = std::max(it->second.end, settled);
        if (settled - it->second.start < longest) continue;
        // No pause for that long: the turn ends here all the same, and the voice goes on in the next one.
        const double cut = quietest(settled - 2, settled);
        it->second.end   = cut;
        close(speaker);
        ends.erase(speaker);
        cuts[speaker] = cut;
        Turn turn;
        turn.id      = next_turn++;
        turn.speaker = speaker;
        turn.start   = cut;
        turn.end     = settled;
        open_turns.emplace(speaker, turn);
    }
}

/** With `lock` held: lets go of the audio no turn can ask for any more, a minute at a time. */
void forget(size_t pushed) {
    double needed = std::min(settled, double(pushed) / RATE) - 2;  // where a long turn may still be cut
    for (const auto & [speaker, turn] : open_turns) needed = std::min(needed, turn.start);
    for (const auto & turn : finals) needed = std::min(needed, turn.start);
    const double until = (needed - 1) * RATE;
    if (until < double(dropped) + 60.0 * RATE) return;
    const size_t n = size_t(until) - dropped;
    audio.erase(audio.begin(), audio.begin() + long(n));
    dropped += n;
}

void diarize(speech_model * model, int speakers, const Options & options) {
    speech_request * request = nullptr;
    check(speech_request_new(model, &request), "diarizer");
    for (const auto & [option, value] : options.streaming) check(speech_request_set_int(request, option, value), speech_option_name(option));
    speech_diarization * diarization = nullptr;
    check(speech_diarization_start(request, RATE, &diarization), "diarizer");
    size_t                pushed = 0, given = 0;
    std::map<int, double> ends, cuts;
    for (;;) {
        std::vector<float> piece;
        {
            std::unique_lock<std::mutex> hold(lock);
            wake.wait(hold, [&] { return heard_samples() > pushed || audio_over; });
            // At most a second at once, so that `follow` sees the turns as they come even when behind.
            const size_t n = std::min(heard_samples() - pushed, size_t(PIECE * RATE) * 9);
            piece = between(pushed, pushed + n);
        }
        const auto before = clock_type::now();
        if (piece.empty()) check(speech_diarization_end(diarization), "diarize");
        else check(speech_diarization_push(diarization, piece.data(), piece.size()), "diarize");
        const double took = std::chrono::duration<double>(clock_type::now() - before).count();
        pushed += piece.size();
        {
            std::lock_guard<std::mutex> hold(lock);
            diarizer_s += took;
            follow(diarization, given, speakers, options.longest, ends, cuts);
            if (piece.empty()) {
                while (!open_turns.empty()) close(open_turns.begin()->first);
                turns_over = true;
            }
            forget(pushed);
        }
        wake.notify_all();
        if (piece.empty()) break;
    }
    speech_diarization_free(diarization);
    speech_request_free(request);
}

/** A piece's text; the draft is the turn's last text, empty when it has none. */
using Recognizer = std::function<std::string(const std::vector<float> & piece, const std::string & draft)>;

Recognizer speech_recognizer(speech_model * model, const Options & options) {
    speech_model_info * info = nullptr;
    check(speech_model_get_info(model, &info), "asr");
    const bool takes_language = speech_model_info_takes(info, SPEECH_OPT_LANGUAGE) == 1;
    const bool takes_draft    = options.draft && speech_model_info_takes(info, SPEECH_OPT_DRAFT) == 1;
    speech_model_info_free(info);
    return [=, language = options.language](const std::vector<float> & piece, const std::string & draft) {
        speech_request * request = nullptr;
        check(speech_request_new(model, &request), "asr");
        check(speech_request_set_audio(request, piece.data(), piece.size(), RATE), "asr audio");
        if (takes_language) check(speech_request_set_string(request, SPEECH_OPT_LANGUAGE, language), "asr language");
        if (takes_draft && !draft.empty()) check(speech_request_set_string(request, SPEECH_OPT_DRAFT, draft.c_str()), "asr draft");
        check(speech_transcribe(request), "asr");
        const std::string text = speech_result_text(speech_request_result(request));
        speech_request_free(request);
        return text;
    };
}

#ifdef TRANSCRIBE
/** With word times, as live text asks for them, and the language, which each of its models may use or not. */
Recognizer transcribe_recognizer(const char * path, const Options & options) {
    transcribe_log_set([](transcribe_log_level, const char *, void *) {}, nullptr);
    transcribe_model_load_params load;
    transcribe_model_load_params_init(&load);
    transcribe_session_params params;
    transcribe_session_params_init(&params);
    transcribe_session * session = nullptr;
    const auto           opened  = transcribe_open(path, &load, &params, &session);
    if (opened != TRANSCRIBE_OK) {
        std::fprintf(stderr, "live: %s: %s\n", path, transcribe_status_string(opened));
        std::exit(1);
    }
    // Freed with the recognizer, before the process ends: ggml's Metal device aborts otherwise.
    const auto run = [owner = std::shared_ptr<transcribe_session>(session, transcribe_session_free), session, language = options.language](const std::vector<float> & piece, const std::string &) -> std::string {
        transcribe_run_params request;
        transcribe_run_params_init(&request);
        request.language   = language;
        request.timestamps = TRANSCRIBE_TIMESTAMPS_AUTO;
        const auto status  = transcribe_run(session, piece.data(), int(piece.size()), &request);
        if (status == TRANSCRIBE_ERR_INPUT_TOO_SHORT) return "";
        if (status != TRANSCRIBE_OK) {
            std::fprintf(stderr, "live: %.2f s: %s\n", double(piece.size()) / RATE, transcribe_status_string(status));
            if (status != TRANSCRIBE_ERR_OUTPUT_TRUNCATED && status != TRANSCRIBE_ERR_OUTPUT_REPETITION) std::exit(1);
        }
        return transcribe_full_text(session);
    };
    run(std::vector<float>(size_t(2 * RATE)), "");  // the first run compiles the shaders
    return run;
}
#endif

void read(const Recognizer & recognize, const Options & options) {
    for (;;) {
        Turn               turn;
        bool               final = false;
        double             end   = 0;
        std::vector<float> piece;
        {
            std::unique_lock<std::mutex> hold(lock);
            const auto next = [&] {
                if (!finals.empty()) {
                    turn  = finals.front();
                    final = true;
                    end   = turn.end;
                    finals.pop_front();
                    return true;
                }
                if (turns_over) return true;
                double most = options.every;
                if (most <= 0) return false;
                const Turn * best = nullptr;
                for (const auto & [speaker, open] : open_turns) {
                    const double until  = std::min(open.end + options.ahead, double(heard_samples()) / RATE);
                    const double unread = until - std::max(open.heard, open.start);
                    if (unread >= most) { most = unread; best = &open; end = until; }
                }
                if (best == nullptr) return false;
                turn       = *best;
                turn.asked = now();
                return true;
            };
            wake.wait(hold, next);
            if (turn.id < 0) return;
            const size_t from = size_t(std::max(0.0, std::floor((turn.start - PAD) * RATE)));
            const size_t to   = std::min(heard_samples(), size_t(std::ceil((end + (final ? PAD : 0)) * RATE)));
            piece = between(from, to);
        }
        const auto        before = clock_type::now();
        const std::string text   = recognize(piece, turn.text);
        const double took = std::chrono::duration<double>(clock_type::now() - before).count();
        {
            std::lock_guard<std::mutex> hold(lock);
            asr_s += took;
            const auto keep = [&](Turn & t) { if (t.id == turn.id) { t.heard = end; t.text = text; } };
            if (!final) {
                for (auto & [speaker, open] : open_turns) keep(open);
                for (auto & t : finals) keep(t);
            }
        }
        std::printf("{\"type\":\"%s\",\"turn\":%d,\"speaker\":%d,\"start\":%.3f,\"end\":%.3f,\"heard\":%.3f,\"asked\":%.3f,\"at\":%.3f,\"compute\":%.3f,\"text\":%s}\n",
                    final ? "final" : "provisional", turn.id, turn.speaker, turn.start, final ? turn.end : end, end, turn.asked, now(), took, quoted(text).c_str());
        std::fflush(stdout);
    }
}

void report(const char * type) {
    std::lock_guard<std::mutex> hold(lock);
    const double at = now(), said = double(heard_samples()) / RATE;
    std::printf("{\"type\":\"%s\",\"at\":%.1f,\"audio\":%.1f,\"footprint_mb\":%.0f,\"diarizer_busy\":%.2f,\"asr_busy\":%.2f,\"cpu\":%.2f,\"cpu_j\":%.2f,\"gpu\":%.2f,\"behind\":%.2f,\"queue_max\":%zu}\n",
                type, at, said, footprint_mb(), diarizer_s, asr_s, cpu_s(), cpu_j(), gpu_s(), std::isfinite(settled) ? said - settled : 0.0, queue_max);
    std::fflush(stdout);
    queue_max = finals.size();
}

}  // namespace

int main(int argc, char ** argv) {
    std::vector<const char *> files;
    Options                   options;
    bool                      fast  = false;
    int                       loops = 1;
    double                    limit = 0;
    for (int i = 1; i < argc; i++) {
        const std::string arg   = argv[i];
        const auto        value = [&] {
            if (i + 1 >= argc) { std::fprintf(stderr, "live: %s needs a value\n", arg.c_str()); std::exit(2); }
            return argv[++i];
        };
        if (arg == "--language") options.language = value();
        else if (arg == "--every") options.every = std::atof(value());
        else if (arg == "--ahead") options.ahead = std::atof(value());
        else if (arg == "--longest") options.longest = std::atof(value());
        else if (arg == "--diarizer-device") options.device = value();
        else if (arg == "--chunk") options.streaming.emplace_back(SPEECH_OPT_CHUNK_LEN, std::atoll(value()));
        else if (arg == "--right") options.streaming.emplace_back(SPEECH_OPT_CHUNK_RIGHT_CONTEXT, std::atoll(value()));
        else if (arg == "--fifo") options.streaming.emplace_back(SPEECH_OPT_FIFO_LEN, std::atoll(value()));
        else if (arg == "--cache") options.streaming.emplace_back(SPEECH_OPT_SPKCACHE_LEN, std::atoll(value()));
        else if (arg == "--period") options.streaming.emplace_back(SPEECH_OPT_SPKCACHE_UPDATE_PERIOD, std::atoll(value()));
        else if (arg == "--loops") loops = std::atoi(value());
        else if (arg == "--limit") limit = std::atof(value());
        else if (arg == "--fast") fast = true;
        else if (arg == "--no-draft") options.draft = false;
        else if (arg.rfind("--", 0) == 0) { std::fprintf(stderr, "live: no option %s\n", arg.c_str()); return 2; }
        else files.push_back(argv[i]);
    }
    if (files.size() != 3) { std::fprintf(stderr, "usage: live DIARIZER ASR|- AUDIO.pcm|- [options]\n"); return 2; }
    if (fast) options.every = 0;
    speech_log_set([](speech_log_level, const char *, void *) {}, nullptr);

    FILE * source = std::strcmp(files[2], "-") == 0 ? stdin : std::fopen(files[2], "rb");
    if (source == nullptr) { std::perror(files[2]); return 1; }
    const auto     loading  = clock_type::now();
    speech_model * diarizer = load(files[0], options.device);
    speech_model * asr      = nullptr;
    Recognizer     recognize;
#ifdef TRANSCRIBE
    if (const std::string path = files[1]; path.rfind("transcribe:", 0) == 0) recognize = transcribe_recognizer(files[1] + std::strlen("transcribe:"), options);
#endif
    if (!recognize && std::strcmp(files[1], "-") != 0) {
        asr       = load(files[1]);
        recognize = speech_recognizer(asr, options);
    }
    speech_model_info * info = nullptr;
    check(speech_model_get_info(diarizer, &info), "diarizer");
    const int speakers = speech_model_info_speakers(info);
    speech_model_info_free(info);
    std::printf("{\"type\":\"ready\",\"load\":%.1f,\"footprint_mb\":%.0f}\n",
                std::chrono::duration<double>(clock_type::now() - loading).count(), footprint_mb());
    std::fflush(stdout);

    started = clock_type::now();
    std::thread hearing(hear, source, fast, loops, limit);
    std::thread voices(diarize, diarizer, speakers, std::cref(options));
    bool        over = false;
    std::thread minutes([&] {
        std::unique_lock<std::mutex> hold(lock);
        for (int minute = 1; !wake.wait_until(hold, started + std::chrono::minutes(minute), [&] { return over; }); minute++) {
            hold.unlock();
            report("minute");
            hold.lock();
        }
    });
    if (recognize) read(recognize, options);
    hearing.join();
    voices.join();
    {
        std::lock_guard<std::mutex> hold(lock);
        over = true;
    }
    wake.notify_all();
    minutes.join();
    report("done");
    if (asr != nullptr) speech_model_free(asr);
    speech_model_free(diarizer);
    return 0;
}
