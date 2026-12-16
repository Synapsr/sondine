// Ported from Hex (github.com/anomalyco/hex, MIT, Copyright (c) 2026 Christopher Langton):
// src/capture_host/drawing.rs (the drawing state machine) and crates/capture/src/hosted_input.rs
// with capture.rs's `pure_shift_state` (⇧ alone draws), at commit 2bf034f.
// See HEX-LICENSE and UPSTREAM.md beside this file.

/// A press shorter than this is a tap; held longer while filming, it draws.
public let drawHoldMs: UInt64 = 250

/// When a key event happened, in ms of uptime: its own time (Carbon's `GetEventTime`, on the
/// uptime clock), not when the main thread got to it. A press handled on time and a release
/// handled late would otherwise read a tap as a hold, and the annotation would go on filming.
/// The handling time stands in for an event time that is missing or later than it.
public func keyEventMs(eventUptime: Double?, handledUptime: Double) -> UInt64 {
    let at = eventUptime.flatMap { $0 > 0 && $0 <= handledUptime + 0.001 ? $0 : nil } ?? handledUptime
    return UInt64(max(at, 0) * 1_000)
}

/// What the annotation key's release while filming was.
public enum KeyUp: Sendable, Equatable {
    /// Not pressed while filming: nothing.
    case unpressed
    /// Let go before `drawHoldMs`: the tap that ends (or restarts) the annotation.
    case tap
    /// Held to draw: drawing ends (the pen too) and the film goes on.
    case drew
}

/// One key does everything: a tap starts an annotation and a tap ends it; held past
/// `drawHoldMs` while filming, the pointer draws without a click until the key comes up. The
/// island's pen turns drawing on until clicked again, the key is held and let go, or ⎋.
/// Clock-injected: times are milliseconds on any monotonic clock.
public struct Drawing: Sendable, Equatable {
    enum Mode: Sendable, Equatable {
        case off
        /// The pen is on; ink flows only while the button is down.
        case pen(buttonDown: Bool)
        /// The key went down at `since`. `penBefore` holds the pen's button when the pen was
        /// on, so drawing stays on during the first `drawHoldMs`, and a release past it turns the
        /// pen off too.
        case keyDown(since: UInt64, penBefore: Bool?)
    }

    var mode: Mode = .off

    public init() {}

    /// Whether the overlay takes the pointer now: the pen on, or the key held past `drawHoldMs`.
    public func drawing(armed: Bool, now: UInt64) -> Bool {
        guard armed else { return false }
        switch mode {
        case .off: return false
        case .pen: return true
        case let .keyDown(since, penBefore): return penBefore != nil || (now >= since && now - since >= drawHoldMs)
        }
    }

    /// Whether a pointer move lays ink now: the held key as the pointer moves, with no click; the
    /// pen, like a real one, only while the button is down.
    public func inking(armed: Bool, now: UInt64) -> Bool {
        guard armed else { return false }
        switch mode {
        case .off: return false
        case let .pen(buttonDown): return buttonDown
        case let .keyDown(since, penBefore): return (now >= since && now - since >= drawHoldMs) || penBefore == true
        }
    }

    /// The mouse button went down or up while drawing. Only the pen tracks it. True when a pen
    /// stroke just ended.
    public mutating func penButton(down: Bool, armed: Bool, now: UInt64) -> Bool {
        switch mode {
        case let .pen(was):
            mode = .pen(buttonDown: down && armed)
            return was && !down
        case let .keyDown(since, .some(was)):
            let held = now >= since && now - since >= drawHoldMs
            mode = .keyDown(since: since, penBefore: down && armed && !held)
            return was && !down && !held
        case .off, .keyDown(_, nil):
            return false
        }
    }

    public mutating func keyDown(now: UInt64) {
        switch mode {
        case .off: mode = .keyDown(since: now, penBefore: nil)
        case let .pen(buttonDown): mode = .keyDown(since: now, penBefore: buttonDown)
        // Autorepeat or a duplicate down keeps the first press.
        case .keyDown: break
        }
    }

    /// The release, and whether a stroke should end.
    public mutating func keyUp(now: UInt64) -> (KeyUp, endStroke: Bool) {
        guard case let .keyDown(since, penBefore) = mode else { return (.unpressed, false) }
        if now < since || now - since < drawHoldMs {
            mode = penBefore.map { .pen(buttonDown: $0) } ?? .off
            return (.tap, false)
        }
        mode = .off
        return (.drew, true)
    }

    public var penIsOn: Bool {
        switch mode {
        case .pen, .keyDown(_, .some): true
        case .off, .keyDown(_, nil): false
        }
    }

    public struct PenTransition: Sendable, Equatable {
        public let changed: Bool
        public let on: Bool
        public let endStroke: Bool
    }

    public mutating func setPen(_ on: Bool, armed: Bool) -> PenTransition {
        guard armed else {
            if case .pen = mode { mode = .off }
            return PenTransition(changed: false, on: false, endStroke: false)
        }
        switch (mode, on) {
        case (.pen, true):
            mode = .pen(buttonDown: false)
            return PenTransition(changed: false, on: true, endStroke: false)
        case let (.keyDown(since, penBefore), true):
            mode = .keyDown(since: since, penBefore: false)
            return PenTransition(changed: penBefore == nil, on: true, endStroke: false)
        case (.off, true):
            mode = .pen(buttonDown: false)
            return PenTransition(changed: true, on: true, endStroke: false)
        case (.pen, false):
            mode = .off
            return PenTransition(changed: true, on: false, endStroke: true)
        case let (.keyDown(since, penBefore), false):
            mode = .keyDown(since: since, penBefore: nil)
            return PenTransition(changed: penBefore != nil, on: false, endStroke: penBefore != nil)
        case (.off, false):
            return PenTransition(changed: false, on: false, endStroke: false)
        }
    }

    /// ⎋: stops drawing, never the film. True when something was drawing.
    public mutating func exit(armed: Bool, now: UInt64) -> Bool {
        let drew = drawing(armed: armed, now: now)
        mode = .off
        return drew
    }

    /// Forgets the key and the pen: an annotation started, ended, or the film paused.
    public mutating func reset() {
        mode = .off
    }
}

/// The modifiers held with an event.
public struct Modifiers: Sendable, Equatable {
    public var command: Bool
    public var control: Bool
    public var option: Bool
    public var shift: Bool

    public init(command: Bool = false, control: Bool = false, option: Bool = false, shift: Bool = false) {
        self.command = command
        self.control = control
        self.option = option
        self.shift = shift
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

/// Turns pointer events into ink inputs, remembering whether ⇧ is left over from a chord. ⌘/⌃
/// chords are not read at all: no keyboard tap, no Input Monitoring (ADR 065).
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
