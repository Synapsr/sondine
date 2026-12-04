/// What one key alone saw from its press to its release (ADR 056): the
/// session's key and click counters (read twice, compared: no keystroke is
/// seen), the pastes the helper itself posted, and another modifier moving.
public struct PressMarks: Equatable, Sendable {
    public let keyDowns: UInt32
    public let clicks: UInt32
    public let posted: Int
    /// Another modifier was down at the press, or moved since.
    public var dirty: Bool

    public init(keyDowns: UInt32, clicks: UInt32, posted: Int, dirty: Bool) {
        self.keyDowns = keyDowns
        self.clicks = clicks
        self.posted = posted
        self.dirty = dirty
    }

    /// Nothing typed or clicked since, nor another modifier moved. A paste of
    /// ours types too: then only the clicks and the modifiers tell.
    public func clean(keyDowns now: UInt32, clicks nowClicks: UInt32, posted nowPosted: Int) -> Bool {
        guard !dirty, nowClicks == clicks else { return false }
        return nowPosted != posted || now == keyDowns
    }

    /// Spoiled by clicks alone: no key typed, no other modifier moved. A paste
    /// of ours in between hides whether a key was typed: then not clicks alone.
    public func onlyClicks(keyDowns now: UInt32, clicks nowClicks: UInt32, posted nowPosted: Int) -> Bool {
        !dirty && nowClicks != clicks && nowPosted == posted && now == keyDowns
    }
}
