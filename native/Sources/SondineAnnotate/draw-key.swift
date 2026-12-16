// Sondine's own (ADR 065, amended 2026-12-16): the key that draws, and what keeps it from drawing
// or filming when the user meant something else. Hex has no such guard: its ⇧ draws only during a
// recording the user started; Sondine's draws at any time of a recorded call.

/// The key held to draw: modifiers only, read on each pointer event (`NSEvent.modifierFlags`),
/// never from the keyboard, so it needs no permission. ⌃ alone by default (Téo's choice; Hex draws with ⇧). A part names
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

    public static let standard = DrawKey(parts: [Part(.control)])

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

    /// The modifiers of the key held alone, each on its side (the left one for either side): what
    /// the lab's scripted strokes are drawn with.
    public var heldAlone: Modifiers {
        var held = Modifiers()
        for part in parts {
            let right = part.side == .right
            switch part.modifier {
            case .shift:
                held.shift = true
                held.device |= right ? DeviceModifier.rightShift : DeviceModifier.leftShift
            case .control:
                held.control = true
                held.device |= right ? DeviceModifier.rightControl : DeviceModifier.leftControl
            case .option:
                held.option = true
                held.device |= right ? DeviceModifier.rightOption : DeviceModifier.leftOption
            case .command:
                held.command = true
                held.device |= right ? DeviceModifier.rightCommand : DeviceModifier.leftCommand
            case .fn:
                held.function = true
            }
        }
        return held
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

/// What a gate's step decided that a trace says (ADR 065's local trace): never a key's name.
public enum DrawGateNote: String, Sendable, Equatable {
    /// The key went down alone: a press begins.
    case pressSeen = "press-seen"
    /// Held past the hold and moved: ink flows.
    case inkStarted = "ink-started"
    /// A button pressed while the key was held: a selection.
    case refusedClick = "refused-click"
    /// A button held from before (a drag): an axis locked, not ink.
    case refusedDrag = "refused-drag"
    case refusedScroll = "refused-scroll"
    /// A key typed on the keyboard since the key went down.
    case refusedTyping = "refused-typing"
    /// A key-down an app posted since the key went down (no key of the keyboard): no typing, the
    /// press goes on (Téo's fifth test: a first ⇧ in Discord refused for one).
    case postedKeystroke = "posted-keystroke"
    /// The key held with another modifier, or left over from a chord: it waits to come up.
    case refusedChord = "refused-chord"
    /// Let go before the hold.
    case tooShort = "too-short"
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
    /// How long after the key went down a key-down counts as typing, and how much later than a
    /// press's start the key may read as gone down and still be that press: two readings of
    /// `CGEventSourceSecondsSinceLastEventType` differ by a millisecond or so, and macOS may
    /// count the key's own press as a key-down at that instant; a person's next key or next
    /// press comes 50 ms later or more.
    public static let keystrokeMarginMs: UInt64 = 30

    public enum Input: Sendable, Equatable {
        case move
        case button
        /// A move with a button held from before: a drag under way.
        case drag
        case scroll

        /// What a pointer event is to the gate: a move with a button held (a drag under way, the
        /// key pressed after it began, as in a design app to lock an axis) counts as a button.
        public static func of(_ input: PointerInput, buttonsDown: Bool) -> Input {
            switch input {
            case let .button(down, _, _, _, _): down ? .button : buttonsDown ? .drag : .move
            case .moved, .modifiersChanged: buttonsDown ? .drag : .move
            case .scroll: .scroll
            }
        }
    }

    enum Phase: Sendable, Equatable {
        case idle
        case held(since: UInt64)
        case void
    }

    var phase: Phase = .idle
    var awaitRelease = false
    /// Whether the press under way already inked (for the note).
    var inked = false
    /// What the last step decided, when it was worth a trace.
    public private(set) var note: DrawGateNote?
    /// The modifiers' change count when the press was voided or left waiting for its release.
    var blockedAt: UInt64?
    /// The modifiers' change count when the press under way began.
    var pressFlags: UInt64?
    /// How long after the press's start the keystroke came, for the trace of `refusedTyping` and
    /// `postedKeystroke`.
    public private(set) var keystrokeGapMs: UInt64?
    /// A posted keystroke was already said for the press under way.
    var postedSaid = false
    public let key: DrawKey

    /// Waiting for the key itself to come up: it was held with other modifiers (a chord: ⌃⌥⌘A,
    /// ⌃⌥⌘V…), or held as it became the draw key. Then only seeing it released frees it, never a
    /// count of modifier changes: letting go of ⌘ then ⌥ is two changes with ⌃ still held
    /// (the fourth review).
    var chordHeld = false

    public init(key: DrawKey = .standard, heldAtStart: Bool = false) {
        self.key = key
        awaitRelease = heldAtStart
        chordHeld = heldAtStart
    }

    /// The modifiers as read between pointer events (the session's 20 Hz poll during a call): the
    /// key seen up frees a press that waited; seen held with others, it waits for its release.
    public mutating func observe(_ held: Modifiers) {
        let state = key.state(held)
        if !state.key {
            awaitRelease = false
            chordHeld = false
            blockedAt = nil
            if phase != .idle {
                phase = .idle
                inked = false
            }
        } else if state.others {
            awaitRelease = true
            chordHeld = true
            if case .held = phase { phase = .idle }
            inked = false
        }
    }

    /// A chord holding the key was pressed (the annotation key, ⌃⌥⌘A): nothing draws until the key
    /// comes up.
    public mutating func waitForRelease() {
        awaitRelease = true
        chordHeld = true
        if case .held = phase { phase = .idle }
        inked = false
    }

    /// One pointer event. `keyDownAt`: when the modifiers last changed (the key going down), when
    /// known; `lastKeystrokeAt`: when a key last went down, when known; `flagsCount`: how many
    /// times the modifiers changed so far (`CGEventSourceCounterForEventType`), when known.
    ///
    /// The gate sees the keys only through pointer events, so a press voided (or a key left over
    /// from a chord) would stay blocked through a release and a new press made with the pointer
    /// still. Two changes of the modifiers since it was blocked, the key now held alone, are that
    /// new press. One change is not: ⌘ let go of ⌘⇧ leaves ⇧ held from the chord.
    ///
    /// `lastKeystrokeAt` is the keyboard's (HID: keys pressed on a keyboard only); `postedKeystrokeAt`
    /// the session's, which also counts the key-downs apps post (a paste, a shortcut sent by a
    /// utility): those never void a press, they are only said.
    public mutating func step(
        _ input: Input, held: Modifiers, now: UInt64, keyDownAt: UInt64?, lastKeystrokeAt: UInt64?, flagsCount: UInt64? = nil,
        postedKeystrokeAt: UInt64? = nil
    ) -> DrawVerdict {
        note = nil
        keystrokeGapMs = nil
        let state = key.state(held)
        // Two changes since a press was voided (a click, typing) with the key alone held are a release
        // and a new press; never after a chord, where they may be the other keys let go.
        if !chordHeld, let blockedAt, let flagsCount, flagsCount >= blockedAt + 2, state.key, !state.others {
            awaitRelease = false
            phase = .idle
            self.blockedAt = nil
        }
        let wasAwaiting = awaitRelease
        let pure = pureShiftState(shift: state.key, otherModifiers: state.others, awaitShiftRelease: &awaitRelease)
        if state.key, state.others { chordHeld = true }
        if !state.key { chordHeld = false }
        if awaitRelease, blockedAt == nil { blockedAt = flagsCount }
        guard pure else {
            if case .held = phase, !inked, !state.key { note = .tooShort }
            if awaitRelease, !wasAwaiting, state.key { note = .refusedChord }
            phase = .idle
            inked = false
            if !awaitRelease { blockedAt = nil }
            return .idle
        }
        // A press held from before, let go and pressed again with no pointer event between: the
        // gate saw no release, but the key went down again since (`keyDownAt` after the press's
        // start by more than a reading's jitter, or the modifiers changed since). It is a new
        // press: its hold and its typing are counted from it, never from the old one.
        if case let .held(start) = phase,
           (keyDownAt.map { $0 > start + Self.keystrokeMarginMs } ?? false) || (pressFlags != nil && flagsCount != nil && flagsCount != pressFlags) {
            phase = .idle
        }
        let since: UInt64
        switch phase {
        case .void:
            return .idle
        case .idle:
            blockedAt = nil
            inked = false
            since = min(keyDownAt ?? now, now)
            phase = .held(since: since)
            pressFlags = flagsCount
            postedSaid = false
            note = .pressSeen
        case let .held(start):
            since = start
        }
        // A keystroke counts once it came after the key: macOS may count the key's own press
        // as a key-down at the same instant (seen on this Mac), which is no typing.
        let typed = lastKeystrokeAt.map { $0 > since + Self.keystrokeMarginMs } ?? false
        if typed, let at = lastKeystrokeAt { keystrokeGapMs = at - since }
        if !typed, !postedSaid, let at = postedKeystrokeAt, at > since + Self.keystrokeMarginMs {
            postedSaid = true
            keystrokeGapMs = at - since
            note = .postedKeystroke
        }
        if input != .move || typed {
            phase = .void
            blockedAt = flagsCount
            note = switch input {
            case .button: .refusedClick
            case .drag: .refusedDrag
            case .scroll: .refusedScroll
            case .move: .refusedTyping
            }
            return .cancel
        }
        guard now - since >= drawHoldMs else { return .idle }
        if !inked {
            inked = true
            note = .inkStarted
        }
        return .ink
    }

    /// Whether the press under way was voided.
    public var voided: Bool { phase == .void }
}

/// Which times the gate reads for a press, from the keyboard's (HID) and the session's counts:
/// the key's press is the latest of the two; when only the session saw it (a modifier an app
/// posted: Universal Control, Screen Sharing, a KVM, the Accessibility Keyboard), that source is
/// the keyboard and its keystrokes are typing; otherwise typing is the keyboard's, and a key-down
/// only the session saw is one an app posted (Téo's fifth test, the fourth review).
public func drawPressTimes(
    hidKeyDown: UInt64?, sessionKeyDown: UInt64?, hidKeystroke: UInt64?, sessionKeystroke: UInt64?
) -> (keyDownAt: UInt64?, lastKeystrokeAt: UInt64?, postedKeystrokeAt: UInt64?) {
    let posted = (sessionKeyDown ?? 0) > (hidKeyDown ?? 0) + DrawGate.keystrokeMarginMs
    let keyDownAt = [hidKeyDown, sessionKeyDown].compactMap(\.self).max()
    return posted
        ? (keyDownAt, sessionKeystroke, nil)
        : (keyDownAt, hidKeystroke ?? sessionKeystroke, sessionKeystroke)
}

/// A pointing phrase heard on the microphone (« regarde ici », « regarde ça », « look at this »,
/// « mira aquí »): an attention verb said to someone (« regarde », « look », « schau »…) and a
/// word that points (« ici », « là », « ça », « this », « hier »…), both among Hex's spoken cues
/// (`spokenCues`, every language), at most `spokenPairWords` words and `spokenPairMs` apart.
///
/// Two cues alone are not enough: in Téo's calls over a month (24.8 h), « ça, voilà », « voilà
/// là », « là maintenant » and « tu vois ça » came back 2 to 15 times an hour, as filler; time
/// words (« maintenant », « now »), presentatives (« voilà », « voici ») and « tu vois » never
/// count. « regarde ça » or « regarde là » close together came from the user 3 times that month.
public enum PointingPhrase {
    public static let spokenPairWords = 3
    public static let spokenPairMs: UInt64 = 2_000

    /// Attention verbs, said to someone, in every language `spokenCues` lists.
    public static let attentionVerbs: Set<String> = [
        "look", "watch", "mira", "mire", "miren", "fíjate", "fijate", "regarde", "regardez", "regardons",
        "schau", "schauen", "guck", "guckt", "olha", "olhe", "veja", "guarda", "guardate", "bak", "bakın",
        "bakalım", "kijk", "kijken", "kig", "kigge", "titta", "kolla", "katso", "katsokaa", "vaata",
        "vaadake", "nézd", "nézze", "nézzük", "patrz", "patrzcie", "spójrz", "spojrz", "zobacz", "podívej",
        "podívejte", "koukej", "koukni", "pozri", "pozrite", "poglej", "poglejte", "glej", "gledaj",
        "gledajte", "pogledaj", "pogledajte", "uite", "uitați", "uitaţi", "privește", "priveşte", "skaties",
        "skatieties", "paskaties", "žiūrėk", "žiūrėkite", "pažiūrėk", "pažiūrėkite", "ara", "ħares", "ħarsu",
        "κοίτα", "κοιτα", "κοιτάξτε", "κοιταξτε", "δες", "δείτε", "δειτε", "виж", "вижте", "гледай",
        "погледни", "смотри", "смотрите", "посмотри", "посмотрите", "гляди", "дивись", "дивіться", "подивись",
        "подивіться",
    ]

    /// Cues that never point: time words, presentatives, « you see » (a filler in every language).
    public static let notPointing: Set<String> = [
        "now", "ahora", "maintenant", "jetzt", "agora", "ora", "adesso", "şimdi", "nu", "nyt", "nüüd",
        "praegu", "most", "teraz", "teď", "nyní", "zdaj", "sedaj", "sada", "sad", "acum", "tagad", "dabar",
        "issa", "τώρα", "τωρα", "сега", "сейчас", "теперь", "зараз", "тепер",
        "voilà", "voila", "voici", "ecco", "işte", "dikkat", "oto", "evo", "eto", "iată", "lūk", "štai",
        "íme", "вот", "ось", "ето",
        "see", "ves", "vois", "voyez", "siehst", "vê", "vedi", "zie", "látod", "widzisz", "vidíš", "vidiš",
        "vezi", "redzi", "matai", "βλέπεις", "βλεπεις", "виждаш", "видишь", "бачиш",
    ]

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

    enum Role { case verb, points }

    static func role(_ text: String) -> Role? {
        guard let cue = spokenCue(text) else { return nil }
        if attentionVerbs.contains(cue.word) { return .verb }
        return notPointing.contains(cue.word) ? nil : .points
    }

    /// The end of each pointing phrase in `words` (in time order), on the words' clock.
    public static func ends(in words: [Word]) -> [UInt64] {
        let roles = words.map { role($0.text) }
        var ends: [UInt64] = []
        var index = 0
        while index < words.count {
            defer { index += 1 }
            guard let first = roles[index] else { continue }
            let window = words.indices.dropFirst(index + 1).prefix(spokenPairWords)
            guard let pair = window.first(where: { other in
                guard let second = roles[other], second != first else { return false }
                let (end, start) = (words[index].endUs, words[other].startUs)
                return (start > end ? start - end : 0) / 1_000 <= spokenPairMs
            }) else { continue }
            ends.append(words[pair].endUs)
            index = pair
        }
        return ends
    }
}
