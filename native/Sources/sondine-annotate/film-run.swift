import Darwin
import Foundation
import ScreenCaptureKit
import SondineAnnotate

/// Films the display under the pointer as one capture would (ADR 065): the stream starts cold, a
/// trigger every `--trigger-every` seconds keeps it going, and it ends after `quietMs` without one,
/// or at `seconds`. It prints how long the stream took from the trigger to its first frame
/// (`firstFrameMs`), for the measures. Writes the piece and
/// `film.json` into `folder` and prints what it did as one JSON line, with this process's CPU time
/// and peak memory (ADR 065, « Measures »).
func runFilm(folder: URL, seconds: Double, triggerEvery: Double?, quietMs: UInt64, excluded: Set<String>) {
    do {
        try FilmFolder.create(folder)
    } catch {
        fail("the folder could not be made: \(error.localizedDescription)")
    }
    let state = FilmRunState()
    let asked = mach_absolute_time()
    let film = ScreenFilm(folder: folder, pieceName: "capture.mp4", exclusions: FilmExclusions(bundleIds: excluded)) { event in
        state.record(event)
    }
    let clock = FilmRunClock(quietMs: quietMs, film: film)
    clock.send(.trigger)
    let main = DispatchQueue.main
    let ticker = DispatchSource.makeTimerSource(queue: main)
    ticker.schedule(deadline: .now() + 1, repeating: 1)
    ticker.setEventHandler {
        let now = clock.ms()
        if let triggerEvery, Double(now) / 1_000 < seconds, (now / 1_000) % UInt64(max(triggerEvery, 1)) == 0 {
            clock.send(.trigger, at: now)
        }
        clock.send(.tick, at: now)
    }
    ticker.resume()
    main.asyncAfter(deadline: .now() + seconds) { clock.send(.end) }
    state.onStopped = { result in
        ticker.cancel()
        let pieces = state.pieces
        var manifestError: String?
        if let display = film.filmedDisplay {
            do {
                try FilmManifest(clock: film.clock, display: display, pieces: pieces).publish(in: folder)
            } catch {
                manifestError = "\(error)"
            }
        }
        var usage = rusage()
        getrusage(RUSAGE_SELF, &usage)
        let cpu = Double(usage.ru_utime.tv_sec + usage.ru_stime.tv_sec) + Double(usage.ru_utime.tv_usec + usage.ru_stime.tv_usec) / 1_000_000
        let firstFrameMs = state.firstStillTicks.map { Double(HostTime(ticks: $0 &- asked).nanos()) / 1e6 }
        emit([
            "pieces": pieces.map { ["file": $0.file, "durationMs": $0.durationMs, "width": $0.width, "height": $0.height, "fps": $0.fps, "error": $0.error ?? NSNull()] },
            "stills": state.stills,
            "failures": state.failures,
            "stop": result.error?.message ?? NSNull(),
            "manifest": manifestError ?? "ok",
            "firstFrameMs": firstFrameMs ?? NSNull(),
            "cpuSeconds": cpu,
            "peakRssMiB": Double(usage.ru_maxrss) / 1_048_576,
            "wallSeconds": Double(clock.ms()) / 1_000,
        ])
        exit(state.failures.isEmpty && result.error == nil ? 0 : 1)
    }
    dispatchMain()
}

/// The run's schedule and its time, shared by the timers.
final class FilmRunClock: @unchecked Sendable {
    private let start = DispatchTime.now()
    private let lock = NSLock()
    private var schedule: FilmSchedule
    private let film: ScreenFilm

    init(quietMs: UInt64, film: ScreenFilm) {
        schedule = FilmSchedule(quietMs: quietMs)
        self.film = film
    }

    @Sendable func ms() -> UInt64 { (DispatchTime.now().uptimeNanoseconds - start.uptimeNanoseconds) / 1_000_000 }

    @Sendable func send(_ event: FilmSchedule.Event, at now: UInt64? = nil) {
        let actions = lock.withLock { schedule.handle(event, atMs: now ?? ms()) }
        film.perform(actions)
    }
}

final class FilmRunState: @unchecked Sendable {
    private let lock = NSLock()
    private(set) var pieces: [FilmPiece] = []
    private(set) var stills = 0
    /// When the first still came: the stream's first frame, near enough.
    private(set) var firstStillTicks: UInt64?
    private(set) var failures: [String] = []
    var onStopped: (@Sendable (FilmStopResult) -> Void)?

    func record(_ event: ScreenFilmEvent) {
        lock.lock()
        switch event {
        case let .piece(piece): pieces.append(piece)
        case .still:
            stills += 1
            if firstStillTicks == nil { firstStillTicks = mach_absolute_time() }
        case let .failed(message): failures.append(message)
        case .annotationStarted, .annotationEnded, .streamStarted: break
        case let .streamStopped(result):
            let done = onStopped
            lock.unlock()
            // Let the last pieces' reports land first.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { done?(result) }
            return
        }
        lock.unlock()
    }
}

/// How long one `SCScreenshotManager` still of the display under the pointer takes, `times` times
/// (ms each): what a still taken when a phrase is heard would cost against starting the stream.
func timeScreenshots(_ times: Int) async -> [Double] {
    var results: [Double] = []
    for _ in 0 ..< max(times, 1) {
        let start = DispatchTime.now()
        do {
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
            guard let display = content.displays.first(where: { $0.displayID == displayUnderPointer() }) ?? content.displays.first else { break }
            let filter = SCContentFilter(display: display, excludingApplications: [], exceptingWindows: [])
            let configuration = SCStreamConfiguration()
            configuration.width = Int(display.frame.width * CGFloat(filter.pointPixelScale))
            configuration.height = Int(display.frame.height * CGFloat(filter.pointPixelScale))
            _ = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration)
        } catch {
            fail("the still was refused: \(error.localizedDescription)")
        }
        results.append(Double(DispatchTime.now().uptimeNanoseconds - start.uptimeNanoseconds) / 1e6)
    }
    return results
}
