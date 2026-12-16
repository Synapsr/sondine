// Ported from Hex (github.com/anomalyco/hex, MIT, Copyright (c) 2026 Christopher Langton):
// crates/capture-core/src/native.rs (the stream's configuration), crates/capture/src/capture/
// macos.rs (the display under the pointer, the stills), at commit 2bf034f. See HEX-LICENSE and
// UPSTREAM.md beside this file.

import Accelerate
import AppKit
import CoreMedia
import Foundation
import ScreenCaptureKit

/// What a film reports to its owner, on the film's queue.
public enum ScreenFilmEvent: Sendable {
    case piece(FilmPiece)
    case still(CandidateFrame)
    case annotationStarted(hostTicks: UInt64)
    case annotationEnded(hostTicks: UInt64)
    /// The stream started, `ms` after it was asked for.
    case streamStarted(ms: UInt64)
    /// The stream failed or stopped on its own; the film ends.
    case failed(String)
    case streamStopped(FilmStopResult)
}

/// Who is left out of the film: Sondine's own processes and the apps in a private zone (ADR 065).
public struct FilmExclusions: Sendable, Equatable {
    /// Bundle identifiers left out whole.
    public var bundleIds: Set<String>
    /// Bundle identifier prefixes left out whole: Sondine's helpers (`app.sondine.`).
    public var bundlePrefixes: [String]

    public init(bundleIds: Set<String> = [], bundlePrefixes: [String] = ["app.sondine"]) {
        self.bundleIds = bundleIds
        self.bundlePrefixes = bundlePrefixes
    }

    public func excludes(_ bundleId: String) -> Bool {
        bundleIds.contains(bundleId) || bundlePrefixes.contains { bundleId == $0 || bundleId.hasPrefix($0 + ".") }
    }
}

/// The film of one capture: one `SCStream` on the display under the pointer, started cold when the
/// capture starts (as Hex does) and stopped when it ends, our output to one `ScreenWriter`.
/// `FilmSchedule` says what to do; this does it, one action at a time on its own queue.
public final class ScreenFilm: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    public let folder: URL
    public let clock: ClockPair
    private let queue = DispatchQueue(label: "annotate.film")
    private let samples = DispatchQueue(label: "annotate.film.samples", qos: .userInteractive)
    private let report: @Sendable (ScreenFilmEvent) -> Void
    private var exclusions: FilmExclusions

    private var stream: SCStream?
    private var display: FilmDisplay?
    private var outputSize: (width: UInt32, height: UInt32) = (2, 2)
    private var outputAttached = false
    /// The piece's file name.
    private let pieceName: String
    /// The display filmed: the call's annotation's; the pointer's when nil.
    private let displayId: CGDirectDisplayID?

    /// Guarded by `sampleLock`: touched on the samples' queue.
    private let sampleLock = NSLock()
    private var writer: ScreenWriter?
    private var candidates = CandidateBuffer()
    private var nextStillTicks: UInt64 = 0
    private var annotationStartTicks: UInt64?

    public init(
        folder: URL, pieceName: String, exclusions: FilmExclusions, displayId: CGDirectDisplayID? = nil, clock: ClockPair = .now(),
        report: @escaping @Sendable (ScreenFilmEvent) -> Void
    ) {
        self.folder = folder
        self.pieceName = pieceName
        self.displayId = displayId
        self.clock = clock
        self.exclusions = exclusions
        self.report = report
    }

    /// Does the schedule's actions, in order.
    public func perform(_ actions: [FilmSchedule.Action]) {
        queue.async { [self] in
            for action in actions { run(action) }
        }
    }

    /// The display filmed, once the stream started.
    public var filmedDisplay: FilmDisplay? { queue.sync { display } }

    /// The annotation's start (host ticks), which its stills are timed from: its first stroke's,
    /// which may be before the film. Set before the schedule's `annotationStarted`.
    public func beginStills(atTicks ticks: UInt64) {
        sampleLock.withLock {
            annotationStartTicks = ticks
            candidates = CandidateBuffer()
            nextStillTicks = 0
        }
    }

    /// How long ScreenCaptureKit may take to start a stream before the capture gives up.
    public static let startTimeout: Double = 10

    /// The stills of the capture, for its keyframes, handed over once: the buffer is emptied.
    public func takeStills() -> [CandidateFrame] {
        sampleLock.withLock {
            defer { candidates = CandidateBuffer() }
            return candidates.all
        }
    }

    /// Leaves out other apps from now on: the filter is updated live, the stream keeps running.
    public func updateExclusions(_ next: FilmExclusions) {
        queue.async { [self] in
            exclusions = next
            guard let stream else { return }
            let displayId = display?.id
            Task { [self] in
                guard let filter = try? await contentFilter(displayId: displayId, exclusions: next) else { return }
                try? await stream.updateContentFilter(filter.filter)
            }
        }
    }

    // MARK: Actions

    private func run(_ action: FilmSchedule.Action) {
        switch action {
        case .startCapture:
            startStream(fps: FilmPlan.filmingFps)
        case .annotationStarted:
            // Its start as the session set it (a stroke may have begun before the film), else now.
            let start = sampleLock.withLock { () -> UInt64 in
                if let set = annotationStartTicks { return set }
                let now = mach_absolute_time()
                annotationStartTicks = now
                candidates = CandidateBuffer()
                nextStillTicks = 0
                return now
            }
            report(.annotationStarted(hostTicks: start))
        case .annotationEnded:
            sampleLock.withLock { annotationStartTicks = nil }
            report(.annotationEnded(hostTicks: mach_absolute_time()))
        case .stopCapture:
            stopCapture()
        }
    }

    private struct Started: @unchecked Sendable {
        let stream: SCStream
        let size: (width: UInt32, height: UInt32)
        let display: FilmDisplay
    }

    private func startStream(fps: Int32) {
        let asked = DispatchTime.now()
        let wait = DispatchSemaphore(value: 0)
        let box = OnceBox<Result<Started, Error>>()
        let exclusions = exclusions
        Task { [self] in
            var made: ScreenWriter?
            var handed = false
            do {
                let (filter, scDisplay) = try await contentFilter(displayId: displayId, exclusions: exclusions)
                let scale = Double(filter.pointPixelScale)
                let frame = scDisplay.frame
                guard let size = filmOutputSize(points: (frame.width, frame.height), scale: scale, longEdge: FilmPlan.displayLongEdge, codec: .h264) else {
                    throw ScreenWriterError.refused("the display has no size")
                }
                let stream = SCStream(filter: filter, configuration: streamConfiguration(size: size, fps: fps), delegate: self)
                // The writer and our output before the stream starts: its first frame, the screen
                // under the stroke that started the capture, is filmed (ScreenCaptureKit sends the
                // next only when the screen changes).
                let writer = try ScreenWriter(url: folder.appending(path: pieceName), size: size, fps: FilmPlan.filmingFps)
                writer.attach(atTicks: mach_absolute_time())
                made = writer
                // Past the limit, the capture went on without this stream: its writer is nobody's.
                guard box.value == nil else { throw ScreenWriterError.refused("the stream started too late") }
                sampleLock.withLock { self.writer = writer }
                handed = true
                try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: samples)
                // The screen now, as the film's first frame: a stream takes 0.2 to 1 s to its
                // first picture, a still 40 to 160 ms, and the stroke that started the capture is
                // drawn meanwhile, the user may already be on to another app after it.
                let asked = mach_absolute_time()
                if let still = try? await SCScreenshotManager.captureSampleBuffer(
                    contentFilter: filter, configuration: streamConfiguration(size: size, fps: fps)
                ), let image = still.imageBuffer {
                    appendFirst(image, ticks: asked)
                }
                try await stream.startCapture()
                let display = FilmDisplay(
                    id: scDisplay.displayID,
                    frame: FilmRect(x: frame.minX, y: frame.minY, width: frame.width, height: frame.height),
                    scale: scale
                )
                // Started after the limit: nobody films with it, it stops at once, its writer too.
                if !box.set(.success(Started(stream: stream, size: size, display: display))) {
                    try? await stream.stopCapture()
                    dropLate(made, handed: handed)
                }
            } catch {
                if !box.set(.failure(error)) { dropLate(made, handed: handed) }
            }
            wait.signal()
        }
        // The film's queue waits for the stream: the actions after it need it. ScreenCaptureKit can
        // stop answering; past the limit the capture has no stream.
        if wait.wait(timeout: .now() + Self.startTimeout) == .timedOut {
            _ = box.set(.failure(ScreenWriterError.refused("ScreenCaptureKit did not start the stream within \(Int(Self.startTimeout)) s")))
        }
        switch box.value {
        case let .success(started):
            stream = started.stream
            outputAttached = true
            outputSize = started.size
            display = started.display
            report(.streamStarted(ms: (DispatchTime.now().uptimeNanoseconds - asked.uptimeNanoseconds) / 1_000_000))
        case let .failure(error):
            dropWriter()
            report(.failed("the screen could not be filmed: \(error.localizedDescription)"))
        case nil:
            dropWriter()
            report(.failed("the screen could not be filmed"))
        }
    }

    /// The stream's settings (Hex's `native.rs`): BGRA in sRGB, the cursor drawn, clicks not
    /// shown, no sound.
    private func streamConfiguration(size: (width: UInt32, height: UInt32), fps: Int32) -> SCStreamConfiguration {
        let configuration = SCStreamConfiguration()
        configuration.width = Int(size.width)
        configuration.height = Int(size.height)
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: fps)
        configuration.pixelFormat = kCVPixelFormatType_32BGRA
        configuration.colorSpaceName = CGColorSpace.sRGB
        configuration.queueDepth = FilmPlan.filmingQueueDepth
        configuration.showsCursor = true
        configuration.showMouseClicks = false
        configuration.capturesAudio = false
        return configuration
    }

    /// The still taken as the stream starts: the film's first frame at the time it was asked, and
    /// the capture's first still.
    private func appendFirst(_ image: CVPixelBuffer, ticks: UInt64) {
        guard let format = try? CMVideoFormatDescription(imageBuffer: image),
              let sample = try? CMSampleBuffer(
                  imageBuffer: image, formatDescription: format,
                  sampleTiming: CMSampleTimingInfo(duration: .invalid, presentationTimeStamp: CMClockMakeHostTimeFromSystemUnits(ticks), decodeTimeStamp: .invalid)
              ) else { return }
        sampleLock.lock()
        let writer = self.writer
        let start = annotationStartTicks
        sampleLock.unlock()
        writer?.append(sample, status: .complete, displayTicks: ticks)
        guard let start, ticks >= start,
              let still = downscaled(image, tMs: hostDeltaMillis(HostTime(ticks: start), HostTime(ticks: ticks), timebase: clock.timebase) ?? 0)
        else { return }
        sampleLock.withLock {
            candidates.push(still, urgent: false)
            nextStillTicks = ticks + clock.timebase.ticks(nanos: candidates.intervalMs * 1_000_000)
        }
        report(.still(still))
    }

    /// A writer made for a stream that started past `startTimeout` (or failed after it): the
    /// capture gave up on it, maybe stopped already, so nobody else finishes or removes it.
    /// It goes with its file, unless a stop took it as the capture's piece.
    private func dropLate(_ writer: ScreenWriter?, handed: Bool) {
        guard let writer else { return }
        let ours = sampleLock.withLock { () -> Bool in
            // Handed over and taken since (a stop, a drop): its taker has it.
            guard handed else { return true }
            guard self.writer === writer else { return false }
            self.writer = nil
            return true
        }
        guard ours else { return }
        writer.cancel()
        try? FileManager.default.removeItem(at: writer.url)
    }

    /// A stream that did not start: its writer goes, with its file.
    private func dropWriter() {
        let writer = sampleLock.withLock { () -> ScreenWriter? in
            defer { self.writer = nil }
            return self.writer
        }
        writer?.cancel()
        if let writer { try? FileManager.default.removeItem(at: writer.url) }
    }

    /// Ends the capture in Hex's order: our output comes off the stream, the writer finishes with
    /// its last frame held to the stop, then the stream stops. The piece is reported, then the stop.
    private func stopCapture() {
        let writer = takeWriterAndDetach()
        // The samples' clock is the host clock as Core Media keeps it.
        let end = CMClockMakeHostTimeFromSystemUnits(mach_absolute_time())
        FilmStopper.stop(FilmStop(film: self, writer: writer, end: end)) { [self] result in
            queue.async { [self] in
                if let writer {
                    let duration = writer.duration(endingAt: end)
                    let start = writer.firstFrameTicks.map { clock.continuousNanos(HostTime(ticks: $0)) } ?? 0
                    chmod(writer.url.path(percentEncoded: false), 0o600)
                    report(.piece(FilmPiece(
                        file: writer.url.lastPathComponent, kind: .filmed, startNs: start,
                        durationMs: duration.map { UInt64(max($0.seconds, 0) * 1_000) } ?? 0,
                        width: writer.size.width, height: writer.size.height, fps: writer.fps,
                        error: result.error.flatMap { if case let .recording(message) = $0 { message } else { nil } },
                        display: display
                    )))
                }
                stream = nil
                report(.streamStopped(result))
            }
        }
    }

    /// The writer, taken from the samples' queue, and our output off the stream. On this queue.
    private func takeWriterAndDetach() -> ScreenWriter? {
        let writer = sampleLock.withLock { () -> ScreenWriter? in
            defer { self.writer = nil }
            return self.writer
        }
        if outputAttached, let stream {
            outputAttached = false
            do {
                try stream.removeStreamOutput(self, type: .screen)
            } catch {
                report(.failed("our output did not come off the stream: \(error.localizedDescription)"))
            }
        }
        return writer
    }

    // MARK: What a stop drives

    fileprivate func stopCapture(_ done: @escaping @Sendable (String?) -> Void) {
        guard let stream = queue.sync(execute: { self.stream }) else { return done(nil) }
        stream.stopCapture { error in done(error.map { $0.localizedDescription }) }
    }

    // MARK: Stream callbacks

    public func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sample.isValid else { return }
        let info = frameInfo(sample)
        sampleLock.lock()
        let writer = self.writer
        let start = annotationStartTicks
        let due = info.displayTicks.map { $0 >= nextStillTicks } ?? false
        sampleLock.unlock()
        writer?.append(sample, status: info.status, displayTicks: info.displayTicks)
        guard due, let start, let ticks = info.displayTicks, info.status == .complete, let image = sample.imageBuffer,
              let still = downscaled(image, tMs: hostDeltaMillis(HostTime(ticks: start), HostTime(ticks: ticks), timebase: clock.timebase) ?? 0)
        else { return }
        sampleLock.withLock {
            candidates.push(still, urgent: false)
            nextStillTicks = ticks + clock.timebase.ticks(nanos: candidates.intervalMs * 1_000_000)
        }
        report(.still(still))
    }

    public func stream(_ stream: SCStream, didStopWithError error: any Error) {
        report(.failed("the stream stopped: \(error.localizedDescription)"))
    }

    // MARK: Helpers

    private nonisolated func contentFilter(displayId: UInt32?, exclusions: FilmExclusions) async throws -> (filter: SCContentFilter, display: SCDisplay) {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        let wanted = displayId ?? displayUnderPointer()
        guard let display = content.displays.first(where: { $0.displayID == wanted }) ?? content.displays.first else {
            throw ScreenWriterError.refused("no display to film")
        }
        let excluded = content.applications.filter { exclusions.excludes($0.bundleIdentifier) || $0.processID == getpid() }
        return (SCContentFilter(display: display, excludingApplications: excluded, exceptingWindows: []), display)
    }
}

/// The stop of a capture: its writer to finish, then the stream. Our output already came off the
/// stream on the film's queue.
private final class FilmStop: FilmStopTarget, @unchecked Sendable {
    let film: ScreenFilm
    let writer: ScreenWriter?
    let end: CMTime

    init(film: ScreenFilm, writer: ScreenWriter?, end: CMTime) {
        self.film = film
        self.writer = writer
        self.end = end
    }

    func detachOutput() throws {}

    func finishWriter(_ done: @escaping @Sendable (String?) -> Void) {
        guard let writer else { return done(nil) }
        writer.finish(at: end, done)
    }

    func cancelWriter() { writer?.cancel() }

    func stopStream(_ done: @escaping @Sendable (String?) -> Void) { film.stopCapture(done) }
}

/// The display under the pointer, else the main one (Hex's `ActiveDisplay`).
public func displayUnderPointer() -> CGDirectDisplayID {
    let location = CGEvent(source: nil)?.location ?? .zero
    var display: CGDirectDisplayID = 0
    var count: UInt32 = 0
    if CGGetDisplaysWithPoint(location, 1, &display, &count) == .success, count > 0 { return display }
    return CGMainDisplayID()
}

private struct FrameInfo {
    var status: FrameStatus?
    var displayTicks: UInt64?
}

private func frameInfo(_ sample: CMSampleBuffer) -> FrameInfo {
    guard let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
          let first = attachments.first else { return FrameInfo() }
    let status = (first[.status] as? Int).flatMap(SCFrameStatus.init(rawValue:)).map { status -> FrameStatus in
        switch status {
        case .complete: .complete
        case .idle: .idle
        case .blank: .blank
        case .suspended: .suspended
        case .started: .started
        case .stopped: .stopped
        @unknown default: .blank
        }
    }
    let ticks = (first[.displayTime] as? UInt64) ?? (first[.displayTime] as? NSNumber)?.uint64Value
    return FrameInfo(status: status, displayTicks: ticks)
}

/// A frame scaled to the stills' long edge, as RGBA (Hex's `CANDIDATE_EDGE`).
private func downscaled(_ image: CVPixelBuffer, tMs: UInt64) -> CandidateFrame? {
    let width = CVPixelBufferGetWidth(image)
    let height = CVPixelBufferGetHeight(image)
    guard width > 0, height > 0, CVPixelBufferGetPixelFormatType(image) == kCVPixelFormatType_32BGRA else { return nil }
    let factor = min(candidateLongEdge / Double(max(width, height)), 1)
    let outWidth = max(Int((Double(width) * factor).rounded()), 1)
    let outHeight = max(Int((Double(height) * factor).rounded()), 1)
    CVPixelBufferLockBaseAddress(image, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(image, .readOnly) }
    guard let base = CVPixelBufferGetBaseAddress(image) else { return nil }
    var source = vImage_Buffer(data: base, height: vImagePixelCount(height), width: vImagePixelCount(width), rowBytes: CVPixelBufferGetBytesPerRow(image))
    var rgba = [UInt8](repeating: 0, count: outWidth * outHeight * 4)
    let ok = rgba.withUnsafeMutableBytes { bytes -> Bool in
        var destination = vImage_Buffer(data: bytes.baseAddress, height: vImagePixelCount(outHeight), width: vImagePixelCount(outWidth), rowBytes: outWidth * 4)
        guard vImageScale_ARGB8888(&source, &destination, nil, vImage_Flags(kvImageNoFlags)) == kvImageNoError else { return false }
        // BGRA to RGBA.
        let map: [UInt8] = [2, 1, 0, 3]
        return vImagePermuteChannels_ARGB8888(&destination, &destination, map, vImage_Flags(kvImageNoFlags)) == kvImageNoError
    }
    return ok ? CandidateFrame(tMs: tMs, width: outWidth, height: outHeight, rgba: rgba) : nil
}
