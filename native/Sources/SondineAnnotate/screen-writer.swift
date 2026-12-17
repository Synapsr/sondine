// Ported from Hex (github.com/anomalyco/hex, MIT, Copyright (c) 2026 Christopher Langton):
// crates/capture-core/src/av_writer.rs (the screen input's settings) and video_writer.rs (which
// frames are written), at commit 2bf034f. See HEX-LICENSE and UPSTREAM.md beside this file.
//
// One departure (ADR 065): Hex holds the final frame by editing the MP4's sample table after
// the fact (`final_frame_hold.rs`). Here the last frame is appended once more at the stop time,
// so the video track itself runs to the stop for every reader, with nothing to patch.

import AVFoundation
import CoreMedia
import CoreVideo
import Foundation

/// A piece of film: the stream's frames appended to an `AVAssetWriter` as hardware H.264 at a
/// quality sized for text. Frames come on the stream's queue; `finish` from the stopper's.
public final class ScreenWriter: @unchecked Sendable {
    /// A trim without re-encoding starts at the keyframe before its cut; on a busy screen 2 s
    /// costs about 5 % over 5 s (Hex).
    static let keyframeSeconds = 2.0
    /// Every frame time at up to 120 fps, to a sixtieth of a millisecond.
    static let timescale: CMTimeScale = 60_000

    public let url: URL
    public let size: (width: UInt32, height: UInt32)
    public let fps: Int32
    private let writer: AVAssetWriter
    private let input: AVAssetWriterInput
    private let lock = NSLock()
    private var attached: UInt64?
    private var started = false
    private var first: CMTime?
    private var firstDisplayTicks: UInt64?
    private var last: CMSampleBuffer?
    private var lastTime: CMTime?
    private var ended = false
    private var failure: String?
    public private(set) var dropped = 0
    public private(set) var appended = 0

    /// A writer for `size` pixel frames arriving at up to `fps`. Throws, rather than raising an
    /// Objective-C exception, when no encoder takes the size.
    public init(url: URL, codec: ScreenCodec = .h264, size: (width: UInt32, height: UInt32), fps: Int32, quality: Double = FilmPlan.quality, hardwareOnly: Bool = false) throws {
        self.url = url
        self.size = size
        self.fps = fps
        try? FileManager.default.removeItem(at: url)
        writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
        // The header leads the samples: the film plays before it is whole.
        writer.shouldOptimizeForNetworkUse = true
        let codecType: AVVideoCodecType = codec == .h264 ? .h264 : .hevc
        let profile: String = codec == .h264 ? AVVideoProfileLevelH264HighAutoLevel : "HEVC_Main_AutoLevel"
        let compression: [String: Any] = [
            AVVideoQualityKey: min(max(quality, 0), 1),
            AVVideoExpectedSourceFrameRateKey: fps,
            AVVideoMaxKeyFrameIntervalDurationKey: ScreenWriter.keyframeSeconds,
            // Without reordering, the last frame appended again is the last one shown.
            AVVideoAllowFrameReorderingKey: false,
            AVVideoProfileLevelKey: profile,
            // A live input turns real-time mode on, which spends more bytes for less detail on
            // screen content (38.8 dB at 98 MB/min against 43.4 dB at 56 MB/min): off.
            "RealTime": false,
            // The ceiling as VideoToolbox takes it: bytes, over one second.
            "DataRateLimits": [filmPeakBitRate(width: size.width, height: size.height, quality: quality) / 8, 1.0],
        ]
        let settings: [String: Any] = [
            AVVideoCodecKey: codecType,
            AVVideoWidthKey: size.width,
            AVVideoHeightKey: size.height,
            AVVideoColorPropertiesKey: [
                AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2,
                AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2,
                AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2,
            ],
            AVVideoCompressionPropertiesKey: compression,
            AVVideoEncoderSpecificationKey: [
                (hardwareOnly ? "RequireHardwareAcceleratedVideoEncoder" : "EnableHardwareAcceleratedVideoEncoder"): true,
            ],
        ]
        guard writer.canApply(outputSettings: settings, forMediaType: .video) else {
            throw ScreenWriterError.refused("no \(codec) encoder takes \(size.width)×\(size.height) screen frames")
        }
        input = AVAssetWriterInput(mediaType: .video, outputSettings: settings)
        guard writer.canAdd(input) else { throw ScreenWriterError.refused("the writer cannot take a \(codec) input") }
        input.expectsMediaDataInRealTime = true
        input.mediaTimeScale = ScreenWriter.timescale
        writer.add(input)
    }

    /// Writes frames composited from `ticks` (host clock) on.
    public func attach(atTicks ticks: UInt64) {
        lock.withLock { attached = ticks }
    }

    /// Appends one stream frame. Never blocks on the encoder: a frame it is not ready for is
    /// dropped, and the previous one lasts until the next.
    public func append(_ sample: CMSampleBuffer, status: FrameStatus?, displayTicks: UInt64?) {
        lock.lock()
        defer { lock.unlock() }
        guard failure == nil, !ended, let attached, let displayTicks, displayTicks >= attached else { return }
        // Idle, blank and suspended frames carry no new picture.
        guard status == .complete || status == .started else { return }
        let pts = sample.presentationTimeStamp
        guard pts.isValid, pts.timescale > 0, let image = sample.imageBuffer else { return }
        if let lastTime, pts <= lastTime { return }
        tagSRGB(image)
        if !started {
            guard writer.startWriting() else {
                failure = writer.error.map { "\($0)" } ?? "the writer did not start"
                return
            }
            started = true
        }
        guard input.isReadyForMoreMediaData else {
            dropped += 1
            return
        }
        if first == nil { writer.startSession(atSourceTime: pts) }
        guard input.append(sample) else {
            if writer.status == .failed {
                failure = writer.error.map { "\($0)" } ?? "the writer failed"
            } else {
                dropped += 1
            }
            return
        }
        if first == nil {
            first = pts
            firstDisplayTicks = displayTicks
        }
        last = sample
        lastTime = pts
        appended += 1
    }

    /// The host time of the first frame written: the piece's time zero.
    public var firstFrameTicks: UInt64? { lock.withLock { firstDisplayTicks } }

    /// Ends the piece at `end` (a time on the samples' clock) and finishes it; calls back once
    /// with nil or the failure. The last frame is appended again at `end`, so the video runs to
    /// the stop even when the screen did not change before it. A piece with no frame is removed.
    public func finish(at end: CMTime?, _ done: @escaping @Sendable (String?) -> Void) {
        lock.lock()
        let (first, last, lastTime, failure) = (self.first, self.last, self.lastTime, self.failure)
        ended = true
        self.last = nil
        lock.unlock()
        if let failure {
            cancel()
            return done(failure)
        }
        guard first != nil, let last, let lastTime else {
            cancel()
            return done("no frames were recorded")
        }
        let frame = CMTime(value: 1, timescale: fps)
        var stop = lastTime + frame
        if let end, end.isValid, end > lastTime {
            if let held = retimed(last, at: end, duration: frame), input.isReadyForMoreMediaData, input.append(held) {
                stop = end + frame
            } else {
                stop = end
            }
        }
        input.markAsFinished()
        writer.endSession(atSourceTime: stop)
        writer.finishWriting { [self] in
            done(writer.status == .completed ? nil : (writer.error.map { "\($0)" } ?? "the film did not finish"))
        }
    }

    /// From the first frame to the stop, once finished.
    public func duration(endingAt end: CMTime?) -> CMTime? {
        lock.withLock {
            guard let first, let lastTime else { return nil }
            let stop = end.flatMap { $0.isValid && $0 > lastTime ? $0 : nil } ?? lastTime
            return stop - first
        }
    }

    /// Abandons the piece and removes its file.
    public func cancel() {
        lock.withLock { ended = true }
        if writer.status == .writing { writer.cancelWriting() }
        try? FileManager.default.removeItem(at: url)
    }

    private func retimed(_ sample: CMSampleBuffer, at time: CMTime, duration: CMTime) -> CMSampleBuffer? {
        var timing = CMSampleTimingInfo(duration: duration, presentationTimeStamp: time, decodeTimeStamp: .invalid)
        var copy: CMSampleBuffer?
        let status = CMSampleBufferCreateCopyWithNewTiming(
            allocator: kCFAllocatorDefault, sampleBuffer: sample, sampleTimingEntryCount: 1,
            sampleTimingArray: &timing, sampleBufferOut: &copy
        )
        return status == noErr ? copy : nil
    }
}

public enum ScreenWriterError: Error, Equatable {
    case refused(String)
}

/// Tags a frame as sRGB when the stream left it untagged, so the writer converts what the stream
/// was asked for rather than guessing (Hex's `tag_srgb`).
private func tagSRGB(_ image: CVImageBuffer) {
    guard CVBufferCopyAttachment(image, kCVImageBufferCGColorSpaceKey, nil) == nil,
          let space = CGColorSpace(name: CGColorSpace.sRGB) else { return }
    CVBufferSetAttachment(image, kCVImageBufferCGColorSpaceKey, space, .shouldPropagate)
}
