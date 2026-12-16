// Ported from Hex (github.com/anomalyco/hex, MIT, Copyright (c) 2026 Christopher Langton):
// crates/capture-core/src/native.rs (the stream's configuration), crates/capture/src/capture/
// macos.rs (the display under the pointer, the stills) and src/capture_host/replay/sck.rs (the
// clip buffer and its export), at commit 2bf034f. See HEX-LICENSE and UPSTREAM.md beside this file.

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

    func excludes(_ bundleId: String) -> Bool {
        bundleIds.contains(bundleId) || bundlePrefixes.contains { bundleId == $0 || bundleId.hasPrefix($0 + ".") }
    }
}

/// The film of a call: one `SCStream` on the display under the pointer, our output to a
/// `ScreenWriter` per filmed piece, and ScreenCaptureKit's clip buffer for the last 15 seconds.
/// `FilmSchedule` says what to do; this does it, one action at a time on its own queue.
public final class ScreenFilm: NSObject, SCStreamOutput, SCStreamDelegate, SCClipBufferingOutputDelegate, @unchecked Sendable {
    public let folder: URL
    public let clock: ClockPair
    private let queue = DispatchQueue(label: "annotate.film")
    private let samples = DispatchQueue(label: "annotate.film.samples", qos: .userInteractive)
    private let report: @Sendable (ScreenFilmEvent) -> Void
    private var exclusions: FilmExclusions

    private var stream: SCStream?
    private var clip: SCClipBufferingOutput?
    private var display: FilmDisplay?
    private var outputSize: (width: UInt32, height: UInt32) = (2, 2)
    private var outputAttached = false
    private var rate = FilmPlan.filmingFps
    private var pieceIndex = 0
    private var exportsInFlight = 0
    private var exportWaiters: [@Sendable () -> Void] = []

    /// Guarded by `sampleLock`: touched on the samples' queue.
    private let sampleLock = NSLock()
    private var writer: ScreenWriter?
    private var candidates = CandidateBuffer()
    private var nextStillTicks: UInt64 = 0
    private var annotationStartTicks: UInt64?

    public init(folder: URL, exclusions: FilmExclusions, clock: ClockPair = .now(), report: @escaping @Sendable (ScreenFilmEvent) -> Void) {
        self.folder = folder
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

    /// The stills of the last annotation, for its keyframes, handed over once: the buffer is
    /// emptied, so its memory goes while the call's buffer runs on.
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
        case let .startStream(fps):
            startStream(fps: fps)
        case let .exportBuffer(seconds):
            exportBuffer(seconds: seconds)
        case let .setRate(fps):
            setRate(fps)
        case .openPiece:
            openPiece()
        case .closePiece:
            closePiece()
        case .annotationStarted:
            let now = mach_absolute_time()
            sampleLock.withLock {
                annotationStartTicks = now
                candidates = CandidateBuffer()
                nextStillTicks = 0
            }
            report(.annotationStarted(hostTicks: now))
        case .annotationEnded:
            sampleLock.withLock { annotationStartTicks = nil }
            report(.annotationEnded(hostTicks: mach_absolute_time()))
        case .stopStream:
            let writer = takeWriterAndDetach()
            let end = CMClockMakeHostTimeFromSystemUnits(mach_absolute_time())
            FilmStopper.stop(FilmStop(film: self, writer: writer, end: end), stopStream: true) { [self] result in
                queue.async { [self] in
                    stream = nil
                    clip = nil
                    report(.streamStopped(result))
                }
            }
        }
    }

    private struct Started: @unchecked Sendable {
        let stream: SCStream
        let clip: SCClipBufferingOutput
        let size: (width: UInt32, height: UInt32)
        let display: FilmDisplay
    }

    private func startStream(fps: Int32) {
        let wait = DispatchSemaphore(value: 0)
        let box = OnceBox<Result<Started, Error>>()
        let exclusions = exclusions
        Task { [self] in
            do {
                let (filter, scDisplay) = try await contentFilter(displayId: nil, exclusions: exclusions)
                let scale = Double(filter.pointPixelScale)
                let frame = scDisplay.frame
                guard let size = filmOutputSize(points: (frame.width, frame.height), scale: scale, longEdge: FilmPlan.displayLongEdge, codec: .h264) else {
                    throw ScreenWriterError.refused("the display has no size")
                }
                let stream = SCStream(filter: filter, configuration: streamConfiguration(size: size, fps: fps), delegate: self)
                try await stream.startCapture()
                // The stream must be capturing before the buffer can be added.
                let clip = SCClipBufferingOutput(delegate: self)
                try stream.addClipBufferingOutput(clip)
                let display = FilmDisplay(
                    id: scDisplay.displayID,
                    frame: FilmRect(x: frame.minX, y: frame.minY, width: frame.width, height: frame.height),
                    scale: scale
                )
                _ = box.set(.success(Started(stream: stream, clip: clip, size: size, display: display)))
            } catch {
                _ = box.set(.failure(error))
            }
            wait.signal()
        }
        // The film's queue waits for the stream: the actions after it need it.
        wait.wait()
        switch box.value {
        case let .success(started):
            stream = started.stream
            clip = started.clip
            outputSize = started.size
            display = started.display
            rate = fps
        case let .failure(error):
            report(.failed("the screen could not be filmed: \(error.localizedDescription)"))
        case nil:
            report(.failed("the screen could not be filmed"))
        }
    }

    private func setRate(_ fps: Int32) {
        guard let stream, fps != rate else { return }
        rate = fps
        stream.updateConfiguration(streamConfiguration(size: outputSize, fps: fps)) { [report] error in
            if let error { report(.failed("the stream's rate did not change: \(error.localizedDescription)")) }
        }
    }

    /// The stream's settings (Hex's `native.rs`): BGRA in sRGB, the cursor drawn, clicks not
    /// shown, no sound. A deeper queue while filming, a shallow one while only the buffer runs.
    private func streamConfiguration(size: (width: UInt32, height: UInt32), fps: Int32) -> SCStreamConfiguration {
        let configuration = SCStreamConfiguration()
        configuration.width = Int(size.width)
        configuration.height = Int(size.height)
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: fps)
        configuration.pixelFormat = kCVPixelFormatType_32BGRA
        configuration.colorSpaceName = CGColorSpace.sRGB
        configuration.queueDepth = fps == FilmPlan.filmingFps ? FilmPlan.filmingQueueDepth : FilmPlan.bufferQueueDepth
        configuration.showsCursor = true
        configuration.showMouseClicks = false
        configuration.capturesAudio = false
        return configuration
    }

    private func openPiece() {
        guard let stream else { return }
        pieceIndex += 1
        let url = folder.appending(path: String(format: "piece-%03d.mp4", pieceIndex))
        do {
            let writer = try ScreenWriter(url: url, size: outputSize, fps: FilmPlan.filmingFps)
            writer.attach(atTicks: mach_absolute_time())
            sampleLock.withLock { self.writer = writer }
            if !outputAttached {
                try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: samples)
                outputAttached = true
            }
        } catch {
            report(.failed("a piece of film could not start: \(error.localizedDescription)"))
        }
    }

    /// Closes the filmed piece: our output comes off the stream at once, on this queue, so a
    /// piece opened right after never loses its frames; the writer finishes on the stopper's.
    private func closePiece() {
        let writer = takeWriterAndDetach()
        guard let writer else { return }
        // The samples' clock is the host clock as Core Media keeps it.
        let end = CMClockMakeHostTimeFromSystemUnits(mach_absolute_time())
        FilmStopper.stop(FilmStop(film: self, writer: writer, end: end), stopStream: false) { [self] result in
            queue.async { [self] in
                let duration = writer.duration(endingAt: end)
                let start = writer.firstFrameTicks.map { clock.continuousNanos(HostTime(ticks: $0)) } ?? 0
                chmod(writer.url.path(percentEncoded: false), 0o600)
                report(.piece(FilmPiece(
                    file: writer.url.lastPathComponent, kind: .filmed, startNs: start,
                    durationMs: duration.map { UInt64(max($0.seconds, 0) * 1_000) } ?? 0,
                    width: writer.size.width, height: writer.size.height, fps: writer.fps,
                    error: result.error?.message
                )))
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

    private func exportBuffer(seconds: Double) {
        guard let clip else { return }
        pieceIndex += 1
        let url = folder.appending(path: String(format: "piece-%03d.mp4", pieceIndex))
        let asked = mach_absolute_time()
        let size = outputSize
        exportsInFlight += 1
        clip.exportClip(to: url, duration: seconds) { [self] error in
            queue.async { [self] in
                defer { exportDone() }
                if let error {
                    report(.piece(FilmPiece(file: url.lastPathComponent, kind: .buffer, startNs: 0, durationMs: 0,
                                            width: size.width, height: size.height, fps: FilmPlan.bufferFps,
                                            error: "the last seconds were not exported: \(error.localizedDescription)")))
                    return
                }
                chmod(url.path(percentEncoded: false), 0o600)
                // The clip holds the buffer's most recent samples, up to the moment it was asked.
                let duration = clipDuration(url)
                let end = clock.continuousNanos(HostTime(ticks: asked))
                let durationNs = UInt64(max(duration, 0) * 1_000_000_000)
                report(.piece(FilmPiece(file: url.lastPathComponent, kind: .buffer, startNs: end > durationNs ? end - durationNs : 0,
                                        durationMs: durationNs / 1_000_000, width: size.width, height: size.height,
                                        fps: FilmPlan.bufferFps)))
            }
        }
    }

    private func exportDone() {
        exportsInFlight -= 1
        if exportsInFlight == 0 {
            let waiters = exportWaiters
            exportWaiters = []
            waiters.forEach { $0() }
        }
    }

    // MARK: What a stop drives

    fileprivate func whenExportsDone(_ done: @escaping @Sendable () -> Void) {
        queue.async { [self] in
            if exportsInFlight == 0 { done() } else { exportWaiters.append(done) }
        }
    }

    fileprivate func stopCapture(_ done: @escaping @Sendable (String?) -> Void) {
        let (stream, clip) = queue.sync { (self.stream, self.clip) }
        guard let stream else { return done(nil) }
        if let clip { try? stream.removeClipBufferingOutput(clip) }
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

    public func clipBufferingOutput(_ output: SCClipBufferingOutput, didFailWithError error: any Error) {
        report(.failed("the last seconds' buffer failed: \(error.localizedDescription)"))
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

    private func clipDuration(_ url: URL) -> Double {
        let asset = AVURLAsset(url: url)
        let wait = DispatchSemaphore(value: 0)
        let box = OnceBox<Double>()
        Task {
            let duration = (try? await asset.load(.duration))?.seconds ?? 0
            _ = box.set(duration)
            wait.signal()
        }
        wait.wait()
        return box.value ?? 0
    }
}

/// One stop of a film: a piece's writer to finish, and, when the call ends, the stream. Our output
/// already came off the stream on the film's queue.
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

    func whenExportsDone(_ done: @escaping @Sendable () -> Void) { film.whenExportsDone(done) }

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
