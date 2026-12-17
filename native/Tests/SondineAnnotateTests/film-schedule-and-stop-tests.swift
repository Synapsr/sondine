// The film's schedule (ADR 065), and Hex's stop order (github.com/anomalyco/hex, MIT, commit
// 2bf034f: crates/capture-core/src/session/tests.rs), ported to the steps Sondine's stop takes.

import Dispatch
import Foundation
import SondineAnnotate
import Testing

struct FilmScheduleTests {
    @Test func aTriggerStartsTheStreamAndAnAnnotation() {
        var schedule = FilmSchedule()
        #expect(schedule.handle(.trigger, atMs: 0) == [.startCapture, .annotationStarted])
        #expect(schedule.state == .capturing(lastTriggerMs: 0, lastActivityMs: 0))
        #expect(schedule.capturing)
    }

    @Test func nothingButATriggerStartsACapture() {
        var schedule = FilmSchedule()
        for event in [FilmSchedule.Event.sceneChange, .tick, .end] {
            #expect(schedule.handle(event, atMs: 0) == [])
        }
        #expect(schedule.state == .off)
    }

    @Test func theQuietEndsTheCaptureAndTheStream() {
        var schedule = FilmSchedule()
        _ = schedule.handle(.trigger, atMs: 0)
        #expect(schedule.handle(.tick, atMs: 9_999) == [])
        #expect(schedule.handle(.tick, atMs: 10_000) == [.stopCapture, .annotationEnded])
        #expect(schedule.state == .off)
    }

    @Test func closeTriggersJoinOneCapture() {
        var schedule = FilmSchedule()
        _ = schedule.handle(.trigger, atMs: 0)
        #expect(schedule.handle(.trigger, atMs: 8_000) == [], "a stroke or a phrase within the quiet adds to it")
        #expect(schedule.handle(.tick, atMs: 17_999) == [])
        #expect(schedule.handle(.tick, atMs: 18_000) == [.stopCapture, .annotationEnded])
        // A trigger after the end starts the next annotation, with a stream of its own.
        #expect(schedule.handle(.trigger, atMs: 30_000) == [.startCapture, .annotationStarted])
    }

    @Test func aSceneChangeKeepsACaptureGoingUpToItsLimit() {
        var schedule = FilmSchedule()
        _ = schedule.handle(.trigger, atMs: 0)
        _ = schedule.handle(.sceneChange, atMs: 9_000)
        #expect(schedule.handle(.tick, atMs: 18_999) == [])
        // Windows changing all the time, or a video: the capture still ends 20 s after its
        // trigger, so gestures 25 s apart stay annotations of their own.
        _ = schedule.handle(.sceneChange, atMs: 10_000)
        _ = schedule.handle(.sceneChange, atMs: 10_001)
        _ = schedule.handle(.sceneChange, atMs: 15_000)
        #expect(schedule.state == .capturing(lastTriggerMs: 0, lastActivityMs: 10_000))
        #expect(schedule.handle(.tick, atMs: 19_999) == [])
        #expect(schedule.handle(.tick, atMs: 20_000) == [.stopCapture, .annotationEnded])
        #expect(schedule.handle(.trigger, atMs: 25_000) == [.startCapture, .annotationStarted])
    }

    @Test func drawingKeepsACaptureOpenHoweverLong() {
        var schedule = FilmSchedule()
        _ = schedule.handle(.trigger, atMs: 0)
        // A stroke held 30 s: each second it is still being drawn.
        for second in 1 ... 30 {
            _ = schedule.handle(.drawing, atMs: UInt64(second) * 1_000)
            #expect(schedule.handle(.tick, atMs: UInt64(second) * 1_000) == [])
        }
        #expect(schedule.handle(.tick, atMs: 39_999) == [])
        #expect(schedule.handle(.tick, atMs: 40_000) == [.stopCapture, .annotationEnded])
        // Drawing never starts a capture: a stroke does, once it is ink.
        #expect(schedule.handle(.drawing, atMs: 50_000) == [])
        #expect(schedule.state == .off)
    }

    @Test func theEndStopsACaptureAtOnce() {
        var schedule = FilmSchedule()
        _ = schedule.handle(.trigger, atMs: 0)
        #expect(schedule.handle(.end, atMs: 1) == [.stopCapture, .annotationEnded])
        #expect(schedule.handle(.end, atMs: 2) == [])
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

    func stopStream(_ done: @escaping @Sendable (String?) -> Void) {
        note("stop")
        lock.withLock { streamStoppedAt = .now() }
        answer(stream, { $0 }, done)
    }
}

private func stop(_ target: FakeTarget, timeouts: FilmStopTimeouts = .hex) -> FilmStopResult {
    let box = ResultBox()
    let done = DispatchSemaphore(value: 0)
    FilmStopper.stop(target, timeouts: timeouts) { result in
        box.result = result
        done.signal()
    }
    #expect(done.wait(timeout: .now() + 30) == .success)
    return box.result ?? FilmStopResult(error: .ancillary("no result"), notes: [])
}

private final class ResultBox: @unchecked Sendable {
    var result: FilmStopResult?
}

private let quick = FilmStopTimeouts(writer: 0.2, stream: 0.2)

struct FilmStopTests {
    /// session/tests.rs `stop_returns_at_once_while_the_output_finishes`.
    @Test func stopReturnsAtOnceWhileTheWriterFinishes() {
        let target = FakeTarget()
        target.writer = .after(0.3, nil)
        let started = DispatchTime.now()
        let done = DispatchSemaphore(value: 0)
        FilmStopper.stop(target) { _ in done.signal() }
        let returned = DispatchTime.now().uptimeNanoseconds - started.uptimeNanoseconds
        #expect(returned < 100_000_000, "stop returned in \(returned / 1_000_000) ms")
        #expect(done.wait(timeout: .now() + 5) == .success)
    }

    /// session/tests.rs `the_stream_keeps_running_until_the_detached_output_finishes`.
    @Test func theStreamKeepsRunningUntilTheWriterFinishes() throws {
        let target = FakeTarget()
        target.writer = .after(0.15, nil)
        let result = stop(target)
        #expect(result.error == nil)
        #expect(target.calls == ["detach", "finish", "stop"])
        let finished = try #require(target.writerFinishedAt)
        let stopped = try #require(target.streamStoppedAt)
        #expect(stopped > finished)
    }

    /// session/tests.rs `join_output_still_runs_when_detach_fails`.
    @Test func theWriterStillFinishesWhenDetachFails() {
        let target = FakeTarget()
        target.detachFails = true
        let result = stop(target)
        #expect(target.calls == ["detach", "finish", "stop"])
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
        #expect(target.calls == ["detach", "finish", "cancel", "stop"])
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
}
