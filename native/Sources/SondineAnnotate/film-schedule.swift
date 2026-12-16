/// When the screen is filmed during a call (ADR 065, amended 2026-12-16: « Capturing at once »).
///
/// Nothing films until something asks: the annotation key pressed, a stroke drawn with the draw
/// key, or a pointing phrase heard (« regarde ici »). Then the stream starts on the display under
/// the pointer, and the capture goes on while something happens: a stroke, a pointing phrase, the
/// key again, or a scene change. After `quietMs` with none of them, it ends on its own: our output
/// and the stream stop, and macOS's recording indicator goes with them. Triggers close together
/// join one capture; each capture is a moment of the call's one annotation. There is no buffer of the last seconds and no pause: the screen is filmed
/// only during a capture, as Hex with its replay off.
///
/// While a stroke is being drawn (the draw key or the capture key held), the capture never ends.
/// Scene changes keep a capture going, but it ends at most `sceneLimitMs` after its last trigger,
/// so a video playing in the call cannot keep it filming forever.
///
/// Pure: it says what to do; `ScreenFilm` does it. Times are host-clock milliseconds.
public struct FilmSchedule: Sendable, Equatable {
    /// How long nothing happens before a capture ends.
    public static let quietMs: UInt64 = 10_000
    /// How long after its last trigger scene changes alone may keep a capture going, its quiet
    /// included.
    public static let sceneLimitMs: UInt64 = 20_000

    public enum State: Sendable, Equatable {
        /// Nothing films.
        case off
        /// A capture runs: its last trigger, and its last sign of life (a trigger or a scene change).
        case capturing(lastTriggerMs: UInt64, lastActivityMs: UInt64)
    }

    public enum Event: Sendable, Equatable {
        /// The key, a stroke or a pointing phrase: starts a capture, or keeps one going.
        case trigger
        /// The screen changed: keeps a capture going, never starts one.
        case sceneChange
        /// A stroke is being drawn now: keeps a capture going as a trigger does, never starts one.
        case drawing
        /// A clock tick, to notice the quiet.
        case tick
        /// The call's recording ended, the Mac slept or locked, the display changed, or listening
        /// was paused: the capture ends where it is.
        case end
    }

    public enum Action: Sendable, Equatable {
        /// Start the stream on the display under the pointer and a filmed piece.
        case startCapture
        /// An annotation began or ended; `ScreenFilm` tells its owner.
        case annotationStarted
        case annotationEnded
        /// Stop the piece and the stream (Hex's order: outputs first).
        case stopCapture
    }

    public private(set) var state: State = .off
    /// `quietMs` unless a lab shortens it.
    public let quietMs: UInt64
    public let sceneLimitMs: UInt64

    public init(quietMs: UInt64 = FilmSchedule.quietMs, sceneLimitMs: UInt64 = FilmSchedule.sceneLimitMs) {
        self.quietMs = quietMs
        self.sceneLimitMs = sceneLimitMs
    }

    public var capturing: Bool {
        if case .capturing = state { return true }
        return false
    }

    public mutating func handle(_ event: Event, atMs now: UInt64) -> [Action] {
        switch (state, event) {
        case (.off, .trigger):
            state = .capturing(lastTriggerMs: now, lastActivityMs: now)
            return [.startCapture, .annotationStarted]
        case (.capturing, .trigger), (.capturing, .drawing):
            state = .capturing(lastTriggerMs: now, lastActivityMs: now)
            return []
        case let (.capturing(trigger, last), .sceneChange):
            // Its quiet must still end within the limit.
            guard now >= trigger, now - trigger + quietMs <= sceneLimitMs else { return [] }
            state = .capturing(lastTriggerMs: trigger, lastActivityMs: max(last, now))
            return []
        case let (.capturing(_, last), .tick):
            guard now >= last, now - last >= quietMs else { return [] }
            state = .off
            return [.stopCapture, .annotationEnded]
        case (.capturing, .end):
            state = .off
            return [.stopCapture, .annotationEnded]
        case (.off, _):
            return []
        }
    }
}
