// The film's schedule (ADR 065), and Hex's stop order (github.com/anomalyco/hex, MIT, commit
// 2bf034f: crates/capture-core/src/session/tests.rs), ported to the steps Sondine's stop takes.

import Dispatch
import Foundation
import SondineAnnotate
import Testing

struct FilmScheduleTests {
    @Test func theFirstAnnotationStartsTheStreamAndFilms() {
        var schedule = FilmSchedule()
        #expect(schedule.handle(.keyTap, atMs: 0) == [.startStream(fps: 60), .annotationStarted, .openPiece])
        #expect(schedule.state == .filming(lastActivityMs: 0))
        #expect(schedule.annotationOpen)
    }

    @Test func fiveMinutesOfNothingPausesAndTheBufferRuns() {
        var schedule = FilmSchedule()
        _ = schedule.handle(.keyTap, atMs: 0)
        #expect(schedule.handle(.tick, atMs: 299_999) == [])
        #expect(schedule.handle(.activity, atMs: 200_000) == [])
        #expect(schedule.handle(.tick, atMs: 499_999) == [], "a click keeps filming")
        #expect(schedule.handle(.tick, atMs: 500_000) == [.closePiece, .setRate(fps: 15)])
        #expect(schedule.state == .paused(sinceMs: 500_000))
        #expect(schedule.annotationOpen, "a paused annotation stays open")
    }

    @Test func aStrokeOrTheKeyFilmsAgainWithTheLast15Seconds() {
        for event in [FilmSchedule.Event.stroke, .keyTap] {
            var schedule = FilmSchedule(idleMs: 1_000)
            _ = schedule.handle(.keyTap, atMs: 0)
            _ = schedule.handle(.tick, atMs: 1_000)
            #expect(schedule.handle(event, atMs: 9_000) == [.exportBuffer(seconds: 15), .setRate(fps: 60), .openPiece])
            #expect(schedule.state == .filming(lastActivityMs: 9_000))
        }
    }

    @Test func aClickDoesNotRestartAPausedFilm() {
        var schedule = FilmSchedule(idleMs: 1_000)
        _ = schedule.handle(.keyTap, atMs: 0)
        _ = schedule.handle(.tick, atMs: 1_000)
        #expect(schedule.handle(.activity, atMs: 2_000) == [])
        #expect(schedule.state == .paused(sinceMs: 1_000))
    }

    @Test func theKeyEndsAFilmedAnnotationAndTheBufferGoesOn() {
        var schedule = FilmSchedule()
        _ = schedule.handle(.keyTap, atMs: 0)
        #expect(schedule.handle(.keyTap, atMs: 5_000) == [.closePiece, .setRate(fps: 15), .annotationEnded])
        #expect(schedule.state == .buffering)
        // The next annotation in the same call starts 15 seconds back.
        #expect(schedule.handle(.keyTap, atMs: 60_000) == [.annotationStarted, .exportBuffer(seconds: 15), .setRate(fps: 60), .openPiece])
    }

    @Test func endingAPausedAnnotationClosesNothing() {
        var schedule = FilmSchedule(idleMs: 1_000)
        _ = schedule.handle(.keyTap, atMs: 0)
        _ = schedule.handle(.tick, atMs: 1_000)
        #expect(schedule.handle(.endAnnotation, atMs: 2_000) == [.annotationEnded])
        #expect(schedule.state == .buffering)
    }

    @Test func theCallsEndStopsTheStreamFromEveryState() {
        var filming = FilmSchedule()
        _ = filming.handle(.keyTap, atMs: 0)
        #expect(filming.handle(.callEnded, atMs: 1) == [.closePiece, .annotationEnded, .stopStream])
        var paused = FilmSchedule(idleMs: 1)
        _ = paused.handle(.keyTap, atMs: 0)
        _ = paused.handle(.tick, atMs: 1)
        #expect(paused.handle(.callEnded, atMs: 2) == [.annotationEnded, .stopStream])
        var buffering = FilmSchedule()
        _ = buffering.handle(.keyTap, atMs: 0)
        _ = buffering.handle(.keyTap, atMs: 1)
        #expect(buffering.handle(.callEnded, atMs: 2) == [.stopStream])
        #expect(buffering.state == .off)
        var off = FilmSchedule()
        #expect(off.handle(.callEnded, atMs: 0) == [])
    }

    @Test func nothingButTheKeyStartsAFilm() {
        var schedule = FilmSchedule()
        for event in [FilmSchedule.Event.stroke, .activity, .tick, .endAnnotation] {
            #expect(schedule.handle(event, atMs: 0) == [])
        }
        #expect(schedule.state == .off)
    }
}

/// A scripted stop target: what each step answers, and the order it was called in.
private final class FakeTarget: FilmStopTarget, @unchecked Sendable {
    enum Answer { case now(String?), never, after(Double, String?) }

    private let lock = NSLock()
    /// Its own queue: the global one may be busy with the other suites' work.
    private let replies = DispatchQueue(label: "fake-target.replies", qos: .userInitiated)
    private var log: [String] = []
    var detachFails = false
    var writer: Answer = .now(nil)
    var exports: Answer = .now(nil)
    var stream: Answer = .now(nil)
    var streamStoppedAt: DispatchTime?
    var writerFinishedAt: DispatchTime?

    var calls: [String] { lock.withLock { log } }
    private func note(_ call: String) { lock.withLock { log.append(call) } }

    private func answer<V: Sendable>(_ answer: Answer, _ value: @escaping @Sendable (String?) -> V, _ done: @escaping @Sendable (V) -> Void, then: @escaping @Sendable () -> Void = {}) {
        switch answer {
        case let .now(result):
            then()
            done(value(result))
        case .never:
            break
        case let .after(seconds, result):
            replies.asyncAfter(deadline: .now() + seconds) {
                then()
                done(value(result))
            }
        }
    }

    func detachOutput() throws {
        note("detach")
        if detachFails { throw CocoaError(.featureUnsupported) }
    }

    func finishWriter(_ done: @escaping @Sendable (String?) -> Void) {
        note("finish")
        answer(writer, { $0 }, done) { [self] in lock.withLock { writerFinishedAt = .now() } }
    }

    func cancelWriter() { note("cancel") }

    func whenExportsDone(_ done: @escaping @Sendable () -> Void) {
        note("exports")
        answer(exports, { _ in () }, done)
    }

    func stopStream(_ done: @escaping @Sendable (String?) -> Void) {
        note("stop")
        lock.withLock { streamStoppedAt = .now() }
        answer(stream, { $0 }, done)
    }
}

private func stop(_ target: FakeTarget, stopStream: Bool = true, timeouts: FilmStopTimeouts = .hex) -> FilmStopResult {
    let box = ResultBox()
    let done = DispatchSemaphore(value: 0)
    FilmStopper.stop(target, stopStream: stopStream, timeouts: timeouts) { result in
        box.result = result
        done.signal()
    }
    #expect(done.wait(timeout: .now() + 30) == .success)
    return box.result ?? FilmStopResult(error: .ancillary("no result"), notes: [])
}

private final class ResultBox: @unchecked Sendable {
    var result: FilmStopResult?
}

private let quick = FilmStopTimeouts(writer: 0.2, export: 0.2, stream: 0.2)

struct FilmStopTests {
    /// session/tests.rs `stop_returns_at_once_while_the_output_finishes`.
    @Test func stopReturnsAtOnceWhileTheWriterFinishes() {
        let target = FakeTarget()
        target.writer = .after(0.3, nil)
        let started = DispatchTime.now()
        let done = DispatchSemaphore(value: 0)
        FilmStopper.stop(target, stopStream: true) { _ in done.signal() }
        let returned = DispatchTime.now().uptimeNanoseconds - started.uptimeNanoseconds
        #expect(returned < 100_000_000, "stop returned in \(returned / 1_000_000) ms")
        #expect(done.wait(timeout: .now() + 5) == .success)
    }

    /// session/tests.rs `the_stream_keeps_running_until_the_detached_output_finishes`.
    @Test func theStreamKeepsRunningUntilTheWriterAndExportsFinish() throws {
        let target = FakeTarget()
        target.writer = .after(0.15, nil)
        target.exports = .after(0.15, nil)
        let result = stop(target)
        #expect(result.error == nil)
        #expect(target.calls == ["detach", "finish", "exports", "stop"])
        let finished = try #require(target.writerFinishedAt)
        let stopped = try #require(target.streamStoppedAt)
        #expect(stopped > finished)
    }

    /// session/tests.rs `join_output_still_runs_when_detach_fails`.
    @Test func theWriterStillFinishesWhenDetachFails() {
        let target = FakeTarget()
        target.detachFails = true
        let result = stop(target)
        #expect(target.calls == ["detach", "finish", "exports", "stop"])
        #expect(result.error == nil)
        #expect(result.notes.count == 1)
    }

    /// session/tests.rs `a_failed_output_is_reported_and_the_stream_still_stops`.
    @Test func aFailedWriterIsReportedAndTheStreamStillStops() {
        let target = FakeTarget()
        target.writer = .now("the encoder failed")
        let result = stop(target)
        #expect(result.error == .recording("the encoder failed"))
        #expect(target.calls.last == "stop")
    }

    /// session/tests.rs `a_hung_stream_stop_is_bounded`.
    @Test func aHungStreamStopIsBounded() {
        let target = FakeTarget()
        target.stream = .never
        let started = DispatchTime.now()
        let result = stop(target, timeouts: quick)
        #expect(DispatchTime.now().uptimeNanoseconds - started.uptimeNanoseconds < 2_000_000_000)
        #expect(result.error == .ancillary("ScreenCaptureKit stopped responding while stopping the film"))
    }

    /// session/tests.rs `an_output_that_never_reports_times_out`.
    @Test func aWriterThatNeverFinishesTimesOutAndIsCancelled() {
        let target = FakeTarget()
        target.writer = .never
        let result = stop(target, timeouts: quick)
        #expect(target.calls == ["detach", "finish", "cancel", "exports", "stop"])
        #expect(result.error == .recording("the film's writer did not finish within 0 s"))
    }

    /// session/tests.rs `recording_errors_outrank_ancillary_stop_errors`.
    @Test func filmErrorsOutrankStreamErrors() {
        let target = FakeTarget()
        target.writer = .now("the encoder failed")
        target.stream = .now("the capture service went away")
        let result = stop(target)
        #expect(result.error == .recording("the encoder failed"))
        #expect(result.notes == ["the capture service went away"])
    }

    /// session/tests.rs `system_stream_stop_is_distinct_from_output_failure`.
    @Test func aStreamStopFailureIsNotAFilmFailure() {
        let target = FakeTarget()
        target.stream = .now("the capture service went away")
        #expect(stop(target).error == .ancillary("the capture service went away"))
    }

    /// Hex's replay waits for its export before the stream goes (`replay.rs`, `EXPORT_WAIT`).
    @Test func anExportThatNeverEndsIsBoundedAndTheStreamStillStops() {
        let target = FakeTarget()
        target.exports = .never
        let result = stop(target, timeouts: quick)
        #expect(target.calls == ["detach", "finish", "exports", "stop"])
        #expect(result.error == .ancillary("an export of the last seconds did not end within 0 s"))
    }

    /// Pausing, or an annotation ending while the call goes on, leaves the stream buffering.
    @Test func closingAPieceLeavesTheStreamRunning() {
        let target = FakeTarget()
        #expect(stop(target, stopStream: false).error == nil)
        #expect(target.calls == ["detach", "finish"])
    }
}
