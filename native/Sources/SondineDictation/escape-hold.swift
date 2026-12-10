import Foundation

/// ⎋ held to cancel a recording (ADR 056, amended 2026-12-10): a short press
/// of ⎋ belongs to the app in front (a window to close while one speaks), and
/// only ⎋ held `hold` seconds cancels. A pure machine, like the gesture: the
/// press and the release come in with their time, and it says when to call
/// `tick`, where the caller sets a one-shot timer.
public struct EscapeHold: Equatable, Sendable {
    /// Long enough that no press meant for a window gets there (those last
    /// about 0.1 s), short enough to cancel without waiting.
    public static let defaultHold: TimeInterval = 1

    /// When the press under way began; nil when none counts.
    public private(set) var since: TimeInterval?

    public init() {}

    /// ⎋ went down. Counts only while a dictation records, and only its first
    /// down: a repeat of a press already seen is nothing. Says when to call
    /// `tick`, or nil when the press does not count.
    public mutating func down(at time: TimeInterval, recording: Bool, hold: TimeInterval) -> TimeInterval? {
        guard recording, since == nil else { return nil }
        since = time
        return time + hold
    }

    /// ⎋ came up. True when a hold was under way: let go before its end, nothing is cancelled.
    public mutating func up() -> Bool {
        defer { since = nil }
        return since != nil
    }

    /// The time `down` asked for: true when ⎋ has been held `hold`, and the recording is cancelled.
    public mutating func tick(at time: TimeInterval, hold: TimeInterval) -> Bool {
        guard let since, time - since >= hold - 0.001 else { return false }
        self.since = nil
        return true
    }

    /// The recording ended some other way: a hold under way counts no more.
    public mutating func reset() {
        since = nil
    }

    /// How far the hold is, 0 to 1, for the capsule.
    public func progress(at time: TimeInterval, hold: TimeInterval) -> Double {
        guard let since, hold > 0 else { return 0 }
        return min(1, max(0, (time - since) / hold))
    }
}

/// What a tap on the keyboard does with one ⎋ event while it watches (ADR
/// 056): the press always goes on to the app in front; its repeats are
/// held back when the tap may filter, so a held ⎋ reaches the app once, as
/// a short press would.
public enum EscapeEvent: Equatable, Sendable {
    case down
    case repeated
    case up

    /// Whether the event goes on to the app. `filtering`: the tap may drop events (Accessibility).
    public func passes(filtering: Bool) -> Bool {
        self != .repeated || !filtering
    }
}
