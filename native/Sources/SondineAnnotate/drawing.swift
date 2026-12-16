// Ported from Hex (github.com/anomalyco/hex, MIT, Copyright (c) 2026 Christopher Langton):
// src/capture_host/drawing.rs (the key held to draw) and crates/capture/src/hosted_input.rs with
// capture.rs's `pure_shift_state` (⇧ alone draws), at commit 2bf034f.
// See HEX-LICENSE and UPSTREAM.md beside this file.

/// Held this long, the annotation key draws, and so does the draw key (ADR 065's guards).
public let drawHoldMs: UInt64 = 250

/// When a key event happened, in ms of uptime: its own time (Carbon's `GetEventTime`, on the
/// uptime clock), not when the main thread got to it. A press handled on time and a release
/// handled late would otherwise read a short press as a hold, and draw.
/// The handling time stands in for an event time that is missing or later than it.
public func keyEventMs(eventUptime: Double?, handledUptime: Double) -> UInt64 {
    let at = eventUptime.flatMap { $0 > 0 && $0 <= handledUptime + 0.001 ? $0 : nil } ?? handledUptime
    return UInt64(max(at, 0) * 1_000)
}

/// The annotation key held to draw (Hex's hold): a press starts or keeps a capture going; held
/// past `drawHoldMs`, the pointer draws without a click until the key comes up. Clock-injected:
/// times are milliseconds on any monotonic clock.
public struct Drawing: Sendable, Equatable {
    /// When the key went down; nil while it is up.
    var keyDownSince: UInt64?

    public init() {}

    /// Whether the held key draws now (and the overlay takes the pointer).
    public func drawing(now: UInt64) -> Bool {
        guard let since = keyDownSince else { return false }
        return now >= since && now - since >= drawHoldMs
    }

    public mutating func keyDown(now: UInt64) {
        // Autorepeat or a duplicate down keeps the first press.
        if keyDownSince == nil { keyDownSince = now }
    }

    /// The release; true when the key drew, so its stroke ends.
    public mutating func keyUp(now: UInt64) -> Bool {
        defer { keyDownSince = nil }
        return drawing(now: now)
    }

    /// Forgets the key: a capture started or ended.
    public mutating func reset() {
        keyDownSince = nil
    }
}

/// The modifiers held with an event.
public struct Modifiers: Sendable, Equatable {
    public var command: Bool
    public var control: Bool
    public var option: Bool
    public var shift: Bool
    /// Fn (🌐).
    public var function: Bool
    /// The side of each key held, as the event's device-dependent flags say (`NX_DEVICE…`); 0
    /// when the event gave none.
    public var device: UInt32

    public init(command: Bool = false, control: Bool = false, option: Bool = false, shift: Bool = false, function: Bool = false, device: UInt32 = 0) {
        self.command = command
        self.control = control
        self.option = option
        self.shift = shift
        self.function = function
        self.device = device
    }

    /// ⇧ without ⌘, ⌃ or ⌥.
    public var shiftOnly: Bool { shift && !others }
    var others: Bool { command || control || option }
}

/// Whether ⇧ is held alone and is not left over from a chord (such as ⌃⌥⌘A held with ⇧, or
/// Hex's ⌥⇧S) before ⇧ came up once.
public func pureShiftState(shift: Bool, otherModifiers: Bool, awaitShiftRelease: inout Bool) -> Bool {
    if !shift {
        awaitShiftRelease = false
    } else if otherModifiers {
        awaitShiftRelease = true
    }
    return shift && !otherModifiers && !awaitShiftRelease
}

/// One pointer event as Sondine's monitors see it, in global top-left points.
public enum PointerInput: Sendable, Equatable {
    case button(down: Bool, right: Bool, x: Double, y: Double, modifiers: Modifiers)
    /// The pointer moved, with or without a button held.
    case moved(x: Double, y: Double, modifiers: Modifiers)
    case scroll(x: Double, y: Double, dx: Double, dy: Double)
    /// The modifiers changed with the pointer at `x`, `y` (the stroke timer's poll).
    case modifiersChanged(x: Double, y: Double, modifiers: Modifiers)
}

/// What the ink recorder takes, with whether ⇧ alone was held.
public enum InkInput: Sendable, Equatable {
    case buttonDown(tMs: UInt64, x: Double, y: Double, right: Bool, shiftOnly: Bool)
    case buttonUp(tMs: UInt64, x: Double, y: Double, right: Bool, shiftOnly: Bool)
    case move(tMs: UInt64, x: Double, y: Double, shiftOnly: Bool)
    case scroll(tMs: UInt64, x: Double, y: Double, dx: Double, dy: Double)
}

/// Turns pointer events into ink inputs, remembering whether ⇧ is left over from a chord (Hex's
/// hosted input, kept for its tests and the lab's scripts; the session reads the draw key through
/// `DrawKey` and `DrawGate`). ⌘/⌃ chords are not read at all: no keyboard tap, no Input
/// Monitoring (ADR 065).
public struct PointerTranslator: Sendable {
    var awaitShiftRelease: Bool

    public init(shiftHeld: Bool = false) {
        awaitShiftRelease = shiftHeld
    }

    public mutating func translate(tMs: UInt64, _ input: PointerInput) -> InkInput? {
        switch input {
        case let .button(down, right, x, y, modifiers):
            let shiftOnly = pureShiftState(shift: modifiers.shift, otherModifiers: modifiers.others, awaitShiftRelease: &awaitShiftRelease)
            return down
                ? .buttonDown(tMs: tMs, x: x, y: y, right: right, shiftOnly: shiftOnly)
                : .buttonUp(tMs: tMs, x: x, y: y, right: right, shiftOnly: shiftOnly)
        case let .moved(x, y, modifiers), let .modifiersChanged(x, y, modifiers):
            return .move(tMs: tMs, x: x, y: y, shiftOnly: pureShiftState(shift: modifiers.shift, otherModifiers: modifiers.others, awaitShiftRelease: &awaitShiftRelease))
        case let .scroll(x, y, dx, dy):
            return dx != 0 || dy != 0 ? .scroll(tMs: tMs, x: x, y: y, dx: dx, dy: dy) : nil
        }
    }
}
