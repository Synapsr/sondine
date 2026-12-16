// Hex's tests (github.com/anomalyco/hex, MIT, commit 2bf034f), ported with their inputs and
// expected outputs: crates/capture-core/src/plan.rs, av_writer.rs's rate ceiling, time.rs,
// session/tests.rs's first frame, crates/capture/src/capture.rs's candidate buffer.

import Foundation
import SondineAnnotate
import Testing

private func size(_ points: (Double, Double), _ scale: Double, _ edge: UInt32?, _ codec: ScreenCodec?) -> [UInt32]? {
    filmOutputSize(points: (points.0, points.1), scale: scale, longEdge: edge, codec: codec).map { [$0.width, $0.height] }
}

struct FilmPlanTests {
    /// plan.rs `output_size_caps_the_long_edge_and_keeps_the_aspect` (the system encoder: no codec).
    @Test func outputSizeCapsTheLongEdgeAndKeepsTheAspect() {
        #expect(size((1_728, 1_117), 2, 2_560, nil) == [2_560, 1_654])
        #expect(size((1_728, 1_117), 2, nil, nil) == [3_456, 2_234])
        #expect(size((1_920, 1_080), 1, 2_560, nil) == [1_920, 1_080])
        #expect(size((480, 320), 2, 1_280, nil) == [960, 640])
        #expect(size((600, 1_600), 2, 1_280, nil) == [480, 1_280])
        #expect(size((0, 100), 2, nil, nil) == nil)
        #expect(size((.nan, 100), 2, nil, nil) == nil)
    }

    /// plan.rs `hevc_records_native_pixels_up_to_the_hardware_limit`.
    @Test func hevcRecordsNativePixelsUpToTheHardwareLimit() {
        #expect(size((2_545, 1_286), 2, nil, .hevc) == [5_090, 2_572])
        #expect(size((3_008, 1_692), 2, nil, .hevc) == [6_016, 3_384])
        #expect(size((6_016, 3_384), 2, nil, .hevc) == [7_680, 4_320])
        #expect(size((2_400, 4_400), 2, nil, .hevc) == [4_320, 7_920])
        #expect(size((3_008, 1_692), 2, nil, nil) == [6_016, 3_384])
    }

    /// plan.rs `h264_records_native_retina_pixels_and_fits_a_larger_source_into_4k`.
    @Test func h264RecordsNativeRetinaPixelsAndFitsALargerSourceInto4K() {
        #expect(size((1_226, 663), 2, nil, .h264) == [2_452, 1_326])
        #expect(size((2_048, 1_152), 2, nil, .h264) == [4_096, 2_304])
        #expect(size((1_152, 2_048), 2, nil, .h264) == [2_304, 4_096])
        #expect(size((2_560, 1_440), 2, nil, .h264) == [3_840, 2_160])
        #expect(size((3_008, 1_692), 2, nil, .h264) == [3_840, 2_160])
        #expect(size((2_560, 1_440), 2, nil, .hevc) == [5_120, 2_880])
        #expect(size((2_048, 2_048), 2, nil, .h264) == [2_880, 2_880])
        #expect(size((2_560, 1_440), 2, 1_920, .h264) == [1_920, 1_080])
        #expect(size((2_560, 1_440), 2, 2_560, .h264) == [2_560, 1_440])
    }

    /// What Sondine films: a whole display at 2,560 px at most (Hex's `macos_recording.rs`).
    @Test func aRetinaDisplayIsFilmedAt2560() {
        #expect(size((1_710, 1_107), 2, FilmPlan.displayLongEdge, .h264) == [2_560, 1_656])
    }

    /// plan.rs `regions_are_trimmed_to_their_display`.
    @Test func regionsAreTrimmedToTheirDisplay() {
        let display = FilmRect(x: 0, y: 0, width: 1_728, height: 1_117)
        #expect(FilmRect(x: -100, y: 100, width: 300, height: 200).intersection(display) == FilmRect(x: 0, y: 100, width: 200, height: 200))
        #expect(FilmRect(x: 2_000, y: 0, width: 10, height: 10).intersection(display) == nil)
    }

    /// video_writer.rs `the_rate_ceiling_grows_with_the_picture_and_the_quality`.
    @Test func theRateCeilingGrowsWithThePictureAndTheQuality() {
        let high = FilmPlan.quality
        #expect(filmPeakBitRate(width: 2_560, height: 1_440, quality: high) / 1_000_000 == 15)
        #expect(filmPeakBitRate(width: 3_840, height: 2_160, quality: high) / 1_000_000 == 23)
        #expect(filmPeakBitRate(width: 5_120, height: 2_880, quality: high) / 1_000_000 == 31)
        #expect(filmPeakBitRate(width: 2_452, height: 1_326, quality: high) / 1_000_000 == 15)
        #expect(filmPeakBitRate(width: 2_560, height: 1_440, quality: 0.5) / 100_000 == 81)
        #expect(filmPeakBitRate(width: 2_560, height: 1_440, quality: 0.3) / 100_000 == 31)
        #expect(filmPeakBitRate(width: 320, height: 200, quality: 0.3) == 1_500_000)
        #expect(filmPeakBitRate(width: 8_192, height: 4_320, quality: 1) == 40_000_000)
        // video_writer.rs's busy-picture test asserts this one ceiling.
        #expect(filmPeakBitRate(width: 1_280, height: 720, quality: high) == 7_996_800)
    }
}

struct FilmTimeTests {
    /// time.rs `media_time_normalizes_and_compares_exactly`.
    @Test func mediaTimeNormalizesAndComparesExactly() {
        #expect(MediaTime(2_000, 30_000) == MediaTime(1, 15))
        #expect(MediaTime(1, 15)! < MediaTime(1, 14)!)
        #expect(MediaTime(-1, 1) == nil)
        #expect(MediaTime(1, 0) == nil)
        #expect(MediaTime(1, 3)?.ceilMillis == 334)
        #expect(MediaTime.fromMillis(1_500).flatMap { $0.adding(MediaTime(1, 2)!) } == MediaTime(2, 1))
    }

    /// time.rs `host_time_round_trips_through_nanos`.
    @Test func hostTimeRoundTripsThroughNanos() {
        let now = HostTime.now
        let back = HostTime.fromNanos(now.nanos())
        #expect(now.ticks.distance(to: back.ticks).magnitude <= 1)
        let later = HostTime(ticks: now.ticks + HostTime.fromNanos(1_500_000_000).ticks)
        #expect(hostDeltaMillis(now, later) == 1_500)
        #expect(hostDeltaMillis(later, now) == nil)
    }

    /// The pair maps host times on both sides of it onto the continuous clock.
    @Test func theClockPairMapsHostTimesOntoTheContinuousClock() {
        let timebase = Timebase(numer: 125, denom: 3)
        let pair = ClockPair(hostTicks: 3_000_000, continuousTicks: 9_000_000, timebase: timebase)
        // 3,000,000 ticks × 125/3 = 125 ms; 9,000,000 ticks = 375 ms.
        #expect(pair.continuousNanos(HostTime(ticks: 3_000_000)) == 375_000_000)
        #expect(pair.continuousNanos(HostTime(ticks: 3_000_024)) == 375_001_000)
        #expect(pair.continuousNanos(HostTime(ticks: 2_999_976)) == 374_999_000)
        #expect(pair.continuousNanos(HostTime(ticks: 0)) == 250_000_000)
        let now = ClockPair.now()
        #expect(now.continuousTicks >= now.hostTicks, "the continuous clock never runs behind")
    }

    /// session/tests.rs `first_frame_records_the_first_display_time_at_or_after_attachment`.
    @Test func firstFrameRecordsTheFirstDisplayTimeAtOrAfterAttachment() {
        var first = FirstFrame()
        first.observe(status: .complete, ptsValid: true, displayTime: 50)
        #expect(first.first == nil, "unarmed frames are ignored")
        first.arm(attachedTicks: 100)
        first.observe(status: .complete, ptsValid: true, displayTime: 99)
        #expect(first.first == nil, "pre-attachment frames are ignored")
        first.observe(status: .blank, ptsValid: true, displayTime: 105)
        #expect(first.first == nil, "blank frames do not anchor time zero")
        first.observe(status: .complete, ptsValid: true, displayTime: 120)
        #expect(first.first == 120)
        first.observe(status: .complete, ptsValid: true, displayTime: 140)
        #expect(first.close() == 120)
    }
}

private func frame(_ tMs: UInt64, side: Int = 32) -> CandidateFrame {
    CandidateFrame(tMs: tMs, width: side, height: side, rgba: [UInt8](repeating: 0, count: side * side * 4))
}

struct CandidateBufferTests {
    /// capture.rs `candidate_buffer_stays_bounded_and_keeps_the_whole_timeline`.
    @Test func staysBoundedAndKeepsTheWholeTimeline() {
        var buffer = CandidateBuffer(budgetBytes: 1 << 20)
        var t: UInt64 = 0
        var peak = 0
        while t < 3 * 3_600_000 {
            buffer.push(frame(t), urgent: t % 10_000 == 0)
            peak = max(peak, buffer.count)
            t += buffer.intervalMs
        }
        #expect(peak <= 256)
        #expect(buffer.intervalMs >= candidateSampleIntervalMs * 64)
        let frames = buffer.all
        #expect(frames[0].tMs == 0, "the start is kept")
        #expect(zip(frames, frames.dropFirst()).allSatisfy { $0.tMs < $1.tMs })
        let firstHalf = frames.filter { $0.tMs < 3 * 1_800_000 }.count
        #expect(firstHalf * 3 > frames.count)
    }

    /// capture.rs `candidate_buffer_keeps_urgent_frames_when_thinning`.
    @Test func keepsUrgentFramesWhenThinning() {
        var buffer = CandidateBuffer(budgetBytes: 40 * 4_096)
        for t in UInt64(0) ..< 60 {
            buffer.push(frame(t * 220), urgent: t == 33)
        }
        #expect(buffer.count < 60)
        #expect(buffer.intervalMs == candidateSampleIntervalMs * 2)
        #expect(buffer.all.contains { $0.tMs == 33 * 220 })
    }

    /// capture.rs `frames_that_may_show_a_system_prompt_are_dropped_but_never_the_first`.
    @Test func dropSinceNeverDropsTheFirst() {
        var buffer = CandidateBuffer(budgetBytes: 1 << 20)
        for t: UInt64 in [0, 220, 440, 660, 880] {
            buffer.push(frame(t, side: 2), urgent: false)
        }
        buffer.dropSince(440)
        #expect(buffer.all.map(\.tMs) == [0, 220, 440])
        var single = CandidateBuffer(budgetBytes: 1 << 20)
        single.push(frame(500, side: 2), urgent: false)
        single.dropSince(0)
        #expect(single.count == 1)
    }
}
