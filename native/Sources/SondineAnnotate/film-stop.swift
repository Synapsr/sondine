// Ported from Hex (github.com/anomalyco/hex, MIT, Copyright (c) 2026 Christopher Langton):
// crates/capture-core/src/session.rs's stop order and timeouts and video_writer.rs's finish
// timeout, at commit 2bf034f.
// See HEX-LICENSE and UPSTREAM.md beside this file.

import Dispatch
import Foundation

/// How long each step of a stop may take. Hex's numbers.
public struct FilmStopTimeouts: Sendable, Equatable {
    /// The writer's finish (`video_writer.rs`'s `FINISH_TIMEOUT`); past it the writing is cancelled.
    public var writer: Double
    /// The stream's stop (`session.rs`'s `STREAM_STOP_TIMEOUT`): the capture service can stop answering.
    public var stream: Double

    public static let hex = FilmStopTimeouts(writer: 20, stream: 10)

    public init(writer: Double, stream: Double) {
        self.writer = writer
        self.stream = stream
    }
}

/// Why a stop did not end cleanly.
public enum FilmStopError: Error, Sendable, Equatable {
    /// The film's own failure: the writer failed, or never finished in time.
    case recording(String)
    /// Everything else: the stream's stop failed or hung.
    case ancillary(String)

    public var message: String {
        switch self {
        case let .recording(text), let .ancillary(text): text
        }
    }
}

/// What a stop drives: the stream, our output on it and the writer behind it. `ScreenFilm` is the
/// real one; the tests drive a fake.
public protocol FilmStopTarget: AnyObject, Sendable {
    /// Takes our output off the stream. Its frames stop; the stream keeps running.
    func detachOutput() throws
    /// Finishes the writer; calls back once with nil or the failure. Nil when there is no writer.
    func finishWriter(_ done: @escaping @Sendable (String?) -> Void)
    /// Abandons the writer, after its finish timed out.
    func cancelWriter()
    /// Stops the stream; calls back once with nil or the failure.
    func stopStream(_ done: @escaping @Sendable (String?) -> Void)
}

/// The result of a stop. A film error outranks every other, which only says what else went wrong.
public struct FilmStopResult: Sendable, Equatable {
    public var error: FilmStopError?
    public var notes: [String]

    public init(error: FilmStopError?, notes: [String]) {
        self.error = error
        self.notes = notes
    }
}

/// Stops a film in Hex's order. `stop` returns at once; the steps run on a queue of their own:
///
/// 1. our output comes off the stream (a failure there is noted, and the rest still runs);
/// 2. the writer finishes, within its timeout, or is cancelled;
/// 3. only then does the stream stop, within its timeout.
///
/// Stopping the stream before its outputs can make ScreenCaptureKit abort what it still writes
/// (Hex's `session.rs`).
public enum FilmStopper {
    public static func stop(
        _ target: FilmStopTarget,
        timeouts: FilmStopTimeouts = .hex,
        queue: DispatchQueue = DispatchQueue(label: "annotate.film-stop"),
        done: @escaping @Sendable (FilmStopResult) -> Void
    ) {
        queue.async {
            var notes: [String] = []
            var recording: FilmStopError?
            var ancillary: FilmStopError?
            do {
                try target.detachOutput()
            } catch {
                notes.append("detach: \(error)")
            }
            switch wait(timeouts.writer, target.finishWriter) {
            case .some(nil):
                break
            case let .some(.some(failure)):
                recording = .recording(failure)
            case .none:
                target.cancelWriter()
                recording = .recording("the film's writer did not finish within \(Int(timeouts.writer)) s")
            }
            switch wait(timeouts.stream, target.stopStream) {
            case .some(nil):
                break
            case let .some(.some(failure)):
                ancillary = .ancillary(failure)
            case .none:
                ancillary = .ancillary("ScreenCaptureKit stopped responding while stopping the film")
            }
            if recording != nil, let ancillary { notes.append(ancillary.message) }
            done(FilmStopResult(error: recording ?? ancillary, notes: notes))
        }
    }

    /// Calls `start` with a one-shot callback and waits for it at most `seconds`; nil on timeout.
    static func wait<Value: Sendable>(_ seconds: Double, _ start: (@escaping @Sendable (Value) -> Void) -> Void) -> Value? {
        let box = OnceBox<Value>()
        let signal = DispatchSemaphore(value: 0)
        start { value in
            if box.set(value) { signal.signal() }
        }
        guard signal.wait(timeout: .now() + seconds) == .success else {
            _ = box.close()
            return nil
        }
        return box.value
    }
}

/// Holds the first value a callback gives; later ones, and any after a timeout, are dropped.
final class OnceBox<Value: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: Value?
    private var closed = false

    func set(_ value: Value) -> Bool {
        lock.withLock {
            guard !closed, stored == nil else { return false }
            stored = value
            return true
        }
    }

    func close() -> Bool {
        lock.withLock {
            closed = true
            return stored != nil
        }
    }

    var value: Value? { lock.withLock { stored } }
}
