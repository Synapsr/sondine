// sondine-live: who is speaking, as it is said (ADR 068), on speech.cpp's
// library. `speech worker` refuses diarization models and `speech diarize`
// reads whole files, so this worker holds the streams: one model, a stream per
// conversation heard, fed by the near-live text in pieces of a few seconds.
//
//   sondine-live worker MODEL.gguf [--device gpu|cpu]
//   sondine-live --version
//
// JSON lines, as speech.cpp's worker protocol 3 (native/worker-common):
//   in   {"type":"chunk","id":"STREAM","seq":N,"pcm":"base64 PCM16 16 kHz"}
//          an unknown id starts its stream; seq counts from 0 in each
//        {"type":"cancel","id":"STREAM"}    forgets the stream and its voices
//   out  {"type":"ready","protocol":3,"version":"0.9.3"}
//        {"type":"heard","id","seq","settled":S,"segments":[[start,end,voice]],"speaking":[[start,voice]]}
//          one per chunk: the segments final since the last one, and who
//          speaks past `settled`; seconds since the stream's start, voices from 0
//        {"type":"error","id","error"} , {"type":"fatal","error"}
// What it heard lives in this process only: nothing is written, and its exit
// is the end of every voice it knew. stdin closing ends it, a push under way
// included.
#include "speech.h"
#include "worker-io.h"

#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <utility>
#include <vector>

#include <unistd.h>

namespace {

/** 1.44 s a step and a queue of 40 frames (bench/results/live-voices-2026-12-31.md). */
constexpr int64_t CHUNK_FRAMES = 18;
constexpr int64_t FIFO_FRAMES  = 40;
/** At most this many conversations at once: one open, one ending. */
constexpr size_t MAX_STREAMS = 4;
constexpr int    EXIT_GRACE_S = 2;

struct Work {
    std::string        id;
    long               seq    = 0;
    bool               cancel = false;
    std::vector<float> samples;
};

struct Stream {
    speech_diarization * diarization = nullptr;
    size_t               given       = 0;
    long                 next        = 0;
};

std::mutex              lock;
std::condition_variable wake;
std::deque<Work>        queue;
bool                    over = false;

/** Never what was heard: the library's own words on the call. */
void refuse(const std::string & id, const char * code, const char * message) {
    emit_error(id.c_str(), code, nullptr, message);
}

void on_line(char * line, size_t len) {
    message_t m;
    if (!parse_message(line, len, &m, nullptr, nullptr) || m.type == nullptr) {
        emit_error(nullptr, "bad_request", nullptr, "not a message");
        return;
    }
    const bool chunk = std::strcmp(m.type, "chunk") == 0;
    if (!chunk && std::strcmp(m.type, "cancel") != 0) return;  // a later protocol's
    if (m.id == nullptr || !valid_id(m.id)) {
        emit_error(nullptr, "bad_request", "id", "a stream needs an id");
        return;
    }
    Work work;
    work.id     = m.id;
    work.cancel = !chunk;
    if (chunk) {
        static std::vector<unsigned char> bytes(WORKER_MAX_CHUNK_BYTES + 4);
        const long size = m.pcm == nullptr || m.pcm_len / 4 * 3 > WORKER_MAX_CHUNK_BYTES + 2 ? -1 : base64_decode(m.pcm, m.pcm_len, bytes.data());
        if (!m.has_seq || size <= 0 || size % 2 != 0 || size > WORKER_MAX_CHUNK_BYTES) {
            refuse(work.id, "bad_chunk", "a chunk is up to 10 s of base64 PCM16");
            return;
        }
        work.seq = long(m.seq);
        work.samples.resize(size_t(size) / 2);
        for (size_t i = 0; i < work.samples.size(); i++) {
            int16_t sample;
            std::memcpy(&sample, bytes.data() + 2 * i, 2);
            work.samples[i] = float(sample) / 32768.0f;
        }
    }
    {
        std::lock_guard<std::mutex> hold(lock);
        queue.push_back(std::move(work));
    }
    wake.notify_one();
}

bool start(speech_model * model, Stream & stream) {
    speech_request * request = nullptr;
    if (speech_request_new(model, &request) != SPEECH_OK) return false;
    const bool ok = speech_request_set_int(request, SPEECH_OPT_CHUNK_LEN, CHUNK_FRAMES) == SPEECH_OK &&
                    speech_request_set_int(request, SPEECH_OPT_FIFO_LEN, FIFO_FRAMES) == SPEECH_OK &&
                    speech_diarization_start(request, WORKER_SAMPLE_RATE, &stream.diarization) == SPEECH_OK;
    speech_request_free(request);
    return ok;
}

void tell(const std::string & id, long seq, Stream & stream, int voices) {
    buf_t line = {};
    buf_str(&line, "{\"type\":\"heard\",\"id\":");
    buf_json_string(&line, id.c_str());
    buf_printf(&line, ",\"seq\":%ld,\"settled\":%.3f,\"segments\":[", seq, speech_diarization_settled(stream.diarization));
    const size_t count = speech_diarization_segment_count(stream.diarization);
    for (bool first = true; stream.given < count; stream.given++) {
        double begin = 0, end = 0;
        int    voice = 0;
        if (speech_diarization_segment(stream.diarization, stream.given, &begin, &end, &voice) != SPEECH_OK) continue;
        buf_printf(&line, "%s[%.3f,%.3f,%d]", first ? "" : ",", begin, end, voice);
        first = false;
    }
    buf_str(&line, "],\"speaking\":[");
    bool first = true;
    for (int voice = 0; voice < voices; voice++) {
        double begin = 0;
        if (speech_diarization_speaking(stream.diarization, voice, &begin) != 1) continue;
        buf_printf(&line, "%s[%.3f,%d]", first ? "" : ",", begin, voice);
        first = false;
    }
    buf_str(&line, "]}");
    emit(&line);
    std::free(line.data);
}

/** The streams, one piece at a time, in the order they came. */
void diarize(speech_model * model, int voices) {
    std::map<std::string, Stream> streams;
    const auto forget = [&](std::map<std::string, Stream>::iterator it) {
        if (it == streams.end()) return;
        speech_diarization_free(it->second.diarization);
        streams.erase(it);
    };
    for (;;) {
        Work work;
        {
            std::unique_lock<std::mutex> hold(lock);
            wake.wait(hold, [] { return over || !queue.empty(); });
            if (over) break;
            work = std::move(queue.front());
            queue.pop_front();
        }
        auto it = streams.find(work.id);
        if (work.cancel) {
            forget(it);
            continue;
        }
        if (it == streams.end()) {
            if (streams.size() >= MAX_STREAMS) {
                refuse(work.id, "too_many", "too many streams");
                continue;
            }
            it = streams.emplace(work.id, Stream{}).first;
            if (!start(model, it->second)) {
                refuse(work.id, "inference_failed", speech_last_error());
                forget(it);
                continue;
            }
        }
        Stream & stream = it->second;
        if (work.seq != stream.next) {
            refuse(work.id, "bad_chunk", "a chunk is missing");
            forget(it);
            continue;
        }
        stream.next++;
        if (speech_diarization_push(stream.diarization, work.samples.data(), work.samples.size()) != SPEECH_OK) {
            refuse(work.id, "inference_failed", speech_last_error());
            forget(it);
            continue;
        }
        tell(work.id, work.seq, stream, voices);
    }
    while (!streams.empty()) forget(streams.begin());
}

int usage() {
    std::fprintf(stderr, "usage: sondine-live worker MODEL.gguf [--device gpu|cpu] | --version\n");
    return 2;
}

int fail(const char * code) {
    emit_fatal(code, speech_last_error());
    return 1;
}

}  // namespace

int main(int argc, char ** argv) {
    worker_io_set_name("sondine-live");
    if (argc == 2 && std::strcmp(argv[1], "--version") == 0) {
        std::printf("sondine-live (speech.cpp %s, %s)\n", speech_version(), SPEECH_SOURCE_REVISION);
        return 0;
    }
    if (argc < 3 || std::strcmp(argv[1], "worker") != 0) return usage();
    const char * device = "gpu";
    for (int i = 3; i < argc; i += 2) {
        if (std::strcmp(argv[i], "--device") != 0 && std::strcmp(argv[i], "--threads") != 0) return usage();
        if (i + 1 >= argc) return usage();
        if (std::strcmp(argv[i], "--device") == 0) device = argv[i + 1];
    }
    speech_log_set([](speech_log_level, const char *, void *) {}, nullptr);

    // The library takes a path that is not a file for a model to fetch: never let it look.
    if (access(argv[2], R_OK) != 0) {
        emit_fatal("model_missing", "the model cannot be read");
        return 1;
    }
    speech_load_params * params = nullptr;
    speech_model *       model  = nullptr;
    speech_model_info *  info   = nullptr;
    if (speech_load_params_new(&params) != SPEECH_OK || speech_load_params_set_warmup(params, 1) != SPEECH_OK ||
        speech_load_params_set_device(params, device) != SPEECH_OK || speech_model_load(argv[2], params, &model) != SPEECH_OK) {
        return fail("load_failed");
    }
    speech_load_params_free(params);
    if (speech_model_get_info(model, &info) != SPEECH_OK) return fail("load_failed");
    const int voices = speech_model_info_speakers(info);
    speech_model_info_free(info);
    if (voices < 1) {
        emit_fatal("unsupported", "the model tells no voices apart");
        return 1;
    }

    buf_t ready = {};
    buf_printf(&ready, "{\"type\":\"ready\",\"protocol\":%d,\"version\":", WORKER_PROTOCOL);
    buf_json_string(&ready, speech_version());
    buf_str(&ready, "}");
    emit(&ready);
    std::free(ready.data);

    std::thread([] {
        read_input(on_line);
        {
            std::lock_guard<std::mutex> hold(lock);
            over = true;
        }
        wake.notify_one();
        // Nobody listens any more: a push that does not come back is not waited for.
        sleep(EXIT_GRACE_S);
        _exit(0);
    }).detach();
    diarize(model, voices);
    speech_model_free(model);
    return 0;
}
