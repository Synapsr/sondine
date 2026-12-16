/// When the screen is filmed during a call, and what the stream does about it (ADR 065, « The
/// film, the pause and the last 15 seconds »).
///
/// One stream per call, from its first annotation until the call's recording ends, with two
/// outputs: ours, to the writer at 60 fps while filming, and ScreenCaptureKit's clip buffer, which
/// keeps the last 15 seconds in `replayd`. After 5 minutes with no stroke, no click and no scene
/// change, filming pauses: our output goes and the stream drops to 15 fps. A stroke, the pen or the
/// key films again, starting with the buffer's last 15 seconds, so the moment that led to it is
/// filmed too. A new annotation in a call that already buffers starts the same way.
///
/// Pure: it says what to do; `ScreenFilm` does it. Times are host-clock milliseconds.
public struct FilmSchedule: Sendable, Equatable {
    /// How long nothing happens before filming pauses.
    public static let idlePauseMs: UInt64 = 5 * 60 * 1_000

    public enum State: Sendable, Equatable {
        /// No stream: the call has had no annotation yet, or it ended.
        case off
        /// The stream buffers at 15 fps; no annotation is open.
        case buffering
        /// An annotation is open and filmed.
        case filming(lastActivityMs: UInt64)
        /// An annotation is open, its filming paused; the stream buffers at 15 fps.
        case paused(sinceMs: UInt64)
    }

    public enum Event: Sendable, Equatable {
        /// The annotation key, tapped. Starts an annotation, films a paused one again, or ends a
        /// filmed one.
        case keyTap
        /// A ⇧ stroke or the pen's ink began.
        case stroke
        /// A click, a drag or a scene change: keeps filming, never restarts it.
        case activity
        /// A clock tick, to notice 5 minutes of nothing.
        case tick
        /// ✕ confirmed, the call's recording ended, the Mac slept or locked, the display changed,
        /// or listening was paused: the annotation ends where it is.
        case endAnnotation
        /// The call's recording ended: the stream goes too.
        case callEnded
    }

    public enum Action: Sendable, Equatable {
        /// Start the stream on the display under the pointer, at `fps`, with the clip buffer.
        case startStream(fps: Int32)
        /// Export the buffer's last seconds as a piece of its own, before what is filmed next.
        case exportBuffer(seconds: Double)
        /// Change the stream's rate.
        case setRate(fps: Int32)
        /// Open a filmed piece: our output on, a new writer.
        case openPiece
        /// Close the filmed piece: our output off, the writer finished with its last frame held.
        case closePiece
        /// An annotation began or ended; `ScreenFilm` tells its owner.
        case annotationStarted
        case annotationEnded
        /// Stop the stream, once every export has finished.
        case stopStream
    }

    public private(set) var state: State = .off
    /// `idlePauseMs` unless a lab shortens it.
    public let idleMs: UInt64

    public init(idleMs: UInt64 = FilmSchedule.idlePauseMs) {
        self.idleMs = idleMs
    }

    public var annotationOpen: Bool {
        switch state {
        case .filming, .paused: true
        case .off, .buffering: false
        }
    }

    public mutating func handle(_ event: Event, atMs now: UInt64) -> [Action] {
        switch (state, event) {
        case (.off, .keyTap):
            state = .filming(lastActivityMs: now)
            return [.startStream(fps: FilmPlan.filmingFps), .annotationStarted, .openPiece]
        case (.buffering, .keyTap):
            state = .filming(lastActivityMs: now)
            return [.annotationStarted, .exportBuffer(seconds: FilmPlan.bufferSeconds), .setRate(fps: FilmPlan.filmingFps), .openPiece]
        case (.filming, .keyTap):
            state = .buffering
            return [.closePiece, .setRate(fps: FilmPlan.bufferFps), .annotationEnded]
        case (.paused, .keyTap), (.paused, .stroke):
            state = .filming(lastActivityMs: now)
            return [.exportBuffer(seconds: FilmPlan.bufferSeconds), .setRate(fps: FilmPlan.filmingFps), .openPiece]
        case (.filming, .stroke), (.filming, .activity):
            state = .filming(lastActivityMs: now)
            return []
        case let (.filming(last), .tick):
            guard now >= last, now - last >= idleMs else { return [] }
            state = .paused(sinceMs: now)
            return [.closePiece, .setRate(fps: FilmPlan.bufferFps)]
        case (.filming, .endAnnotation):
            state = .buffering
            return [.closePiece, .setRate(fps: FilmPlan.bufferFps), .annotationEnded]
        case (.paused, .endAnnotation):
            state = .buffering
            return [.annotationEnded]
        case (.filming, .callEnded):
            state = .off
            return [.closePiece, .annotationEnded, .stopStream]
        case (.paused, .callEnded):
            state = .off
            return [.annotationEnded, .stopStream]
        case (.buffering, .callEnded):
            state = .off
            return [.stopStream]
        case (.off, _), (.buffering, _), (.paused, _):
            return []
        }
    }
}
