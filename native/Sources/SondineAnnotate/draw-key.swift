// Sondine's own (ADR 065, amended 2026-12-16): the key that draws, and what keeps it from drawing
// or filming when the user meant something else. Hex has no such guard: its ⇧ draws only during a
// recording the user started; Sondine's draws at any time of a recorded call.

/// The key held to draw: modifiers only, read on each pointer event (`NSEvent.modifierFlags`),
/// never from the keyboard, so it needs no permission. ⇧ alone by default, as in Hex. A part names
/// a modifier on either side (`shift`), one side (`right-option`), or Fn (🌐); several make a
/// combination, held together and alone.
public struct DrawKey: Sendable, Equatable {
    public enum Modifier: String, Sendable, CaseIterable {
        case shift, control, option, command, fn
    }

    public enum Side: Sendable, Equatable {
        case either, left, right
    }

    public struct Part: Sendable, Equatable {
        public let modifier: Modifier
        public let side: Side

        public init(_ modifier: Modifier, _ side: Side = .either) {
            self.modifier = modifier
            self.side = side
        }

        /// `shift`, `left-shift`, `right-option`, `fn`… as the wire writes it.
        public init?(wire: String) {
            let side: Side
            var name = Substring(wire)
            if name.hasPrefix("left-") {
                side = .left
                name = name.dropFirst(5)
            } else if name.hasPrefix("right-") {
                side = .right
                name = name.dropFirst(6)
            } else {
                side = .either
            }
            guard let modifier = Modifier(rawValue: String(name)), modifier != .fn || side == .either else { return nil }
            self.init(modifier, side)
        }
    }

    public let parts: [Part]

    public static let standard = DrawKey(parts: [Part(.shift)])

    public init(parts: [Part]) {
        self.parts = parts
    }

    /// `shift`, `right-option`, `control+option`: one to four parts, each modifier once.
    public init?(wire: String) {
        let parts = wire.split(separator: "+", omittingEmptySubsequences: false).map { Part(wire: String($0)) }
        guard (1 ... 4).contains(parts.count), parts.allSatisfy({ $0 != nil }) else { return nil }
        let found = parts.compactMap(\.self)
        guard Set(found.map(\.modifier)).count == found.count else { return nil }
        self.init(parts: found)
    }

    /// Whether the key is held, and whether anything else is held with it: another modifier, or the
    /// other side of a one-sided part.
    public func state(_ held: Modifiers) -> (key: Bool, others: Bool) {
        var key = true
        var others = false
        for modifier in Modifier.allCases {
            let (on, left, right) = held.sides(modifier)
            guard let part = parts.first(where: { $0.modifier == modifier }) else {
                if on { others = true }
                continue
            }
            switch part.side {
            case .either:
                if !on { key = false }
            case .left:
                if !left { key = false }
                if right { others = true }
            case .right:
                if !right { key = false }
                if left { others = true }
            }
        }
        return (key, others)
    }
}

/// Device-dependent modifier bits (IOKit's `NX_DEVICE…KEYMASK`), in the low word of an event's flags.
public enum DeviceModifier {
    public static let leftControl: UInt32 = 0x0000_0001
    public static let leftShift: UInt32 = 0x0000_0002
    public static let rightShift: UInt32 = 0x0000_0004
    public static let leftCommand: UInt32 = 0x0000_0008
    public static let rightCommand: UInt32 = 0x0000_0010
    public static let leftOption: UInt32 = 0x0000_0020
    public static let rightOption: UInt32 = 0x0000_0040
    public static let rightControl: UInt32 = 0x0000_2000
}

extension Modifiers {
    /// Whether `modifier` is held, and on which side. An event with no device bits counts the key as
    /// held on neither side, so a one-sided draw key never fires on a guess.
    func sides(_ modifier: DrawKey.Modifier) -> (on: Bool, left: Bool, right: Bool) {
        func bit(_ mask: UInt32) -> Bool { device & mask != 0 }
        switch modifier {
        case .shift: return (shift, bit(DeviceModifier.leftShift), bit(DeviceModifier.rightShift))
        case .control: return (control, bit(DeviceModifier.leftControl), bit(DeviceModifier.rightControl))
        case .option: return (option, bit(DeviceModifier.leftOption), bit(DeviceModifier.rightOption))
        case .command: return (command, bit(DeviceModifier.leftCommand), bit(DeviceModifier.rightCommand))
        case .fn: return (function, false, false)
        }
    }
}

/// What the draw key does now.
public enum DrawVerdict: Sendable, Equatable {
    /// Not drawing.
    case idle
    /// Ink flows with the pointer.
    case ink
    /// The press was something else (a click, a scroll, typing): the stroke under way goes, kept
    /// nowhere, and nothing more is drawn until the key comes up.
    case cancel
}

/// The draw key's guards, for calls an hour long:
///
/// - **Pure.** The key must be held alone; a key left over from a chord must come up once (Hex's
///   `pure_shift_state`, the same rule for any draw key).
/// - **Held.** Ink flows only once the key has been down `drawHoldMs` (the hold Hex gives its key),
///   so a quick ⇧ for a capital or a selection never draws.
/// - **Not a click, a scroll or typing.** A button pressed or a scroll while the key is held, or a
///   keystroke since it went down, makes the press a selection, a sideways scroll or typing: what
///   was drawn of it goes, nothing is filmed for it, and it draws no more until the key comes up.
///
/// The keystroke's time comes from `CGEventSourceSecondsSinceLastEventType`, which says when the
/// last key went down, never which: no keyboard event is read. A stroke starts a capture only when
/// it ends as real ink (Hex's two points over 6 pt), so a press voided after it began films nothing.
/// Clock-injected: milliseconds on any monotonic clock.
public struct DrawGate: Sendable, Equatable {
    public enum Input: Sendable, Equatable {
        case move
        case button
        case scroll
    }

    enum Phase: Sendable, Equatable {
        case idle
        case held(since: UInt64)
        case void
    }

    var phase: Phase = .idle
    var awaitRelease = false
    public let key: DrawKey

    public init(key: DrawKey = .standard, heldAtStart: Bool = false) {
        self.key = key
        awaitRelease = heldAtStart
    }

    /// One pointer event. `keyDownAt`: when the modifiers last changed (the key going down), when
    /// known; `lastKeystrokeAt`: when a key last went down, when known.
    public mutating func step(_ input: Input, held: Modifiers, now: UInt64, keyDownAt: UInt64?, lastKeystrokeAt: UInt64?) -> DrawVerdict {
        let state = key.state(held)
        let pure = pureShiftState(shift: state.key, otherModifiers: state.others, awaitShiftRelease: &awaitRelease)
        guard pure else {
            phase = .idle
            return .idle
        }
        let since: UInt64
        switch phase {
        case .void:
            return .idle
        case .idle:
            since = min(keyDownAt ?? now, now)
            phase = .held(since: since)
        case let .held(start):
            since = start
        }
        if input != .move {
            phase = .void
            return .cancel
        }
        if let lastKeystrokeAt, lastKeystrokeAt >= since {
            phase = .void
            return .cancel
        }
        return now - since >= drawHoldMs ? .ink : .idle
    }

    /// Whether the press under way was voided.
    public var voided: Bool { phase == .void }
}

/// A pointing phrase heard on the microphone (« regarde ici », « look here », « mira aquí »):
/// two of Hex's spoken cues (`spokenCues`, every language) at most `spokenPairWords` words and
/// `spokenPairMs` apart, one of them strong, two different words. One word alone does not count:
/// « voilà », « maintenant » or « now » come back dozens of times an hour in a call.
public enum PointingPhrase {
    public static let spokenPairWords = 3
    public static let spokenPairMs: UInt64 = 2_000

    public struct Word: Sendable, Equatable {
        public let startUs: UInt64
        public let endUs: UInt64
        public let text: String

        public init(startUs: UInt64, endUs: UInt64, text: String) {
            self.startUs = startUs
            self.endUs = endUs
            self.text = text
        }
    }

    /// The end of each pointing phrase in `words` (in time order), on the words' clock.
    public static func ends(in words: [Word]) -> [UInt64] {
        let cues = words.map { spokenCue($0.text) }
        var ends: [UInt64] = []
        var index = 0
        while index < words.count {
            defer { index += 1 }
            guard let first = cues[index] else { continue }
            let window = words.indices.dropFirst(index + 1).prefix(spokenPairWords)
            guard let pair = window.first(where: { other in
                guard let second = cues[other] else { return false }
                let (end, start) = (words[index].endUs, words[other].startUs)
                return second.word != first.word && (first.strong || second.strong)
                    && (start > end ? start - end : 0) / 1_000 <= spokenPairMs
            }) else { continue }
            ends.append(words[pair].endUs)
            index = pair
        }
        return ends
    }
}
