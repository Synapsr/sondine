import Darwin
import Foundation
import SondineAnnotate

/// Films the display under the pointer for `seconds`, as a call's annotation would: the key at
/// the start, a pause when nothing happens (`--pause-at` makes nothing happen from then, with a
/// shortened idle time), a stroke at `--resume-at`, the key again at the end, then the call's end.
/// Writes the pieces and `film.json` into `folder` and prints what it did as one JSON line, with
/// this process's CPU time and peak memory for the measures (ADR 065, « Measures »).
func runFilm(folder: URL, seconds: Double, pauseAt: Double?, resumeAt: Double?, idleMs: UInt64, excluded: Set<String>) {
    do {
        try FilmFolder.create(folder)
    } catch {
        fail("the folder could not be made: \(error.localizedDescription)")
    }
    let state = FilmRunState()
    let film = ScreenFilm(folder: folder, exclusions: FilmExclusions(bundleIds: excluded)) { event in
        state.record(event)
    }
    let clock = FilmRunClock(idleMs: idleMs, film: film)
    clock.send(.keyTap)
    let main = DispatchQueue.main
    // Activity keeps filming until the pause is wanted; after it, only ticks.
    let ticker = DispatchSource.makeTimerSource(queue: main)
    ticker.schedule(deadline: .now() + 1, repeating: 1)
    ticker.setEventHandler {
        let now = clock.ms()
        if let pauseAt, Double(now) / 1_000 < pauseAt { clock.send(.activity, at: now) }
        if pauseAt == nil { clock.send(.activity, at: now) }
        clock.send(.tick, at: now)
    }
    ticker.resume()
    if let resumeAt {
        main.asyncAfter(deadline: .now() + resumeAt) { clock.send(.stroke) }
    }
    main.asyncAfter(deadline: .now() + seconds) {
        ticker.cancel()
        clock.send(.endAnnotation)
        clock.send(.callEnded)
    }
    state.onStopped = { result in
        let pieces = state.pieces.sorted { $0.file < $1.file }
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
        emit([
            "pieces": pieces.map { ["file": $0.file, "kind": $0.kind.rawValue, "durationMs": $0.durationMs, "width": $0.width, "height": $0.height, "fps": $0.fps, "error": $0.error ?? NSNull()] },
            "stills": state.stills,
            "failures": state.failures,
            "stop": result.error?.message ?? NSNull(),
            "manifest": manifestError ?? "ok",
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

    init(idleMs: UInt64, film: ScreenFilm) {
        schedule = FilmSchedule(idleMs: idleMs)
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
    private(set) var failures: [String] = []
    var onStopped: (@Sendable (FilmStopResult) -> Void)?

    func record(_ event: ScreenFilmEvent) {
        lock.lock()
        switch event {
        case let .piece(piece): pieces.append(piece)
        case .still: stills += 1
        case let .failed(message): failures.append(message)
        case .annotationStarted, .annotationEnded: break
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
