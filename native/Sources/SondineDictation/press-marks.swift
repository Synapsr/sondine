/// What one key alone saw from its press to its release (ADR 056): the
/// session's key and click counters (read twice, compared: no keystroke is
/// seen), the pastes the helper itself posted, and another modifier moving.
/// ⎋ is no other key (amended 2026-12-10): a short ⎋ mid-dictation goes to
/// the app in front and spoils nothing, so the ⎋ the tap saw are counted
/// apart (its presses, and its presses with their repeats, as the session's
/// counter may hold the repeats the tap kept back or not).
public struct PressMarks: Equatable, Sendable {
    public let keyDowns: UInt32
    public let clicks: UInt32
    public let posted: Int
    /// ⎋ seen by the tap at the press: its presses, and its presses and repeats.
    public let escapes: Escapes
    /// Another modifier was down at the press, or moved since.
    public var dirty: Bool

    public struct Escapes: Equatable, Sendable {
        public let downs: UInt32
        public let events: UInt32

        public init(downs: UInt32 = 0, events: UInt32 = 0) {
            self.downs = downs
            self.events = events
        }
    }

    public init(keyDowns: UInt32, clicks: UInt32, posted: Int, escapes: Escapes = Escapes(), dirty: Bool) {
        self.keyDowns = keyDowns
        self.clicks = clicks
        self.posted = posted
        self.escapes = escapes
        self.dirty = dirty
    }

    /// Nothing typed or clicked since, nor another modifier moved. A paste of
    /// ours types too: then only the clicks and the modifiers tell.
    public func clean(keyDowns now: UInt32, clicks nowClicks: UInt32, posted nowPosted: Int, escapes nowEscapes: Escapes = Escapes()) -> Bool {
        guard !dirty, nowClicks == clicks else { return false }
        return nowPosted != posted || onlyEscapes(keyDowns: now, escapes: nowEscapes)
    }

    /// Spoiled by clicks alone: no key typed, no other modifier moved. A paste
    /// of ours in between hides whether a key was typed: then not clicks alone.
    public func onlyClicks(keyDowns now: UInt32, clicks nowClicks: UInt32, posted nowPosted: Int, escapes nowEscapes: Escapes = Escapes()) -> Bool {
        !dirty && nowClicks != clicks && nowPosted == posted && onlyEscapes(keyDowns: now, escapes: nowEscapes)
    }

    /// The keys that went down since were ⎋ alone, or none.
    private func onlyEscapes(keyDowns now: UInt32, escapes nowEscapes: Escapes) -> Bool {
        let typed = now &- keyDowns
        return typed == 0 || typed == nowEscapes.downs &- escapes.downs || typed == nowEscapes.events &- escapes.events
    }
}
