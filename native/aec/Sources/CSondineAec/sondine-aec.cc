#include "sondine-aec.h"

#include <memory>
#include <optional>

#include "modules/audio_processing/aec3/echo_canceller3.h"
#include "modules/audio_processing/include/audio_processing.h"

namespace {

constexpr int kRate = 16000;
// AEC3 works in 4 ms blocks; its default adaptive filter is 13 of them (52 ms).
constexpr int kBlockMs = 4;

// AEC3 with a longer adaptive filter, so a room's reverberation is followed
// and less of the user's double-talk is taken for echo (ADR 055).
class LongFilterFactory : public webrtc::EchoControlFactory {
 public:
  explicit LongFilterFactory(size_t blocks) : blocks_(blocks) {}

  std::unique_ptr<webrtc::EchoControl> Create(int rate, int render, int capture) override {
    webrtc::EchoCanceller3Config config;
    config.filter.refined.length_blocks = blocks_;
    config.filter.coarse.length_blocks = blocks_;
    config.filter.refined_initial.length_blocks = blocks_;
    config.filter.coarse_initial.length_blocks = blocks_;
    return std::make_unique<webrtc::EchoCanceller3>(config, std::nullopt, rate, render, capture);
  }

 private:
  size_t blocks_;
};

}  // namespace

struct sondine_aec {
  rtc::scoped_refptr<webrtc::AudioProcessing> apm;
  webrtc::StreamConfig stream{kRate, 1};
  int16_t render_out[SONDINE_AEC_FRAME];
};

extern "C" sondine_aec *sondine_aec_create(int filter_ms) {
  if (filter_ms < kBlockMs) return nullptr;
  auto aec = std::make_unique<sondine_aec>();
  webrtc::AudioProcessingBuilder builder;
  builder.SetEchoControlFactory(
      std::make_unique<LongFilterFactory>(static_cast<size_t>(filter_ms / kBlockMs)));
  aec->apm = builder.Create();
  if (!aec->apm) return nullptr;
  webrtc::AudioProcessing::Config config;
  config.echo_canceller.enabled = true;
  config.echo_canceller.mobile_mode = false;  // AEC3, never the mobile canceller
  config.high_pass_filter.enabled = true;
  config.noise_suppression.enabled = false;
  config.gain_controller1.enabled = false;
  config.gain_controller2.enabled = false;
  aec->apm->ApplyConfig(config);
  return aec.release();
}

extern "C" int sondine_aec_process(sondine_aec *aec, const int16_t *far, const int16_t *near,
                                   int16_t *out) {
  int error = aec->apm->ProcessReverseStream(far, aec->stream, aec->stream, aec->render_out);
  if (error != 0) return error;
  // The tap and the microphone are aligned on the wall clock: AEC3 finds the delay itself.
  aec->apm->set_stream_delay_ms(0);
  return aec->apm->ProcessStream(near, aec->stream, aec->stream, out);
}

extern "C" void sondine_aec_destroy(sondine_aec *aec) { delete aec; }

extern "C" const char *sondine_aec_library(void) {
  return "webrtc-audio-processing 2.1 (WebRTC M131, AEC3)";
}
