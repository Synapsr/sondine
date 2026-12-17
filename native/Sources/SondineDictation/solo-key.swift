/// The keys alone the user chose, read from the modifier changes a
/// listen-only tap sees (`flagsChanged`, ADR 056): never a keystroke. Each
/// change carries the key code of the modifier that moved and every
/// modifier's state, side by side (the device-dependent bits of
/// `CGEventFlags`). Several keys may be chosen (Fn and right ⌥): the first
/// one down is the press, and any other chosen key moving before its release
/// is another modifier, as any other.
public struct SoloKeyTracker: Equatable, Sendable {
    public enum Change: Equatable, Sendable {
        /// A chosen key went down; `alone`: no other modifier was down.
        case down(alone: Bool)
        case up
        /// Another modifier moved while the key was down.
        case other
        /// The tap was off while the key stayed down: what came meanwhile is
        /// unknown, so the press can no longer be taken as clean.
        case gap
    }

    /// `kCGEventFlagMaskSecondaryFn`: Fn, or 🌐.
    public static let fnFlag: UInt64 = 0x80_0000
    /// Each side's modifier bits (IOKit's `NX_DEVICE*KEYMASK`).
    public static let leftControl: UInt64 = 0x0001
    public static let leftShift: UInt64 = 0x0002
    public static let rightShift: UInt64 = 0x0004
    public static let leftCommand: UInt64 = 0x0008
    public static let rightCommand: UInt64 = 0x0010
    public static let leftOption: UInt64 = 0x0020
    public static let rightOption: UInt64 = 0x0040
    public static let rightControl: UInt64 = 0x2000
    /// `kCGEventFlagMaskAlphaShift`: set as long as Caps Lock is on, so never
    /// counted beside a key; only Caps Lock's key moving (key code 57) is
    /// another modifier.
    public static let capsLock: UInt64 = 0x1_0000
    /// The modifiers' side-blind bits (`kCGEventFlagMaskAlternate`, …).
    public static let option: UInt64 = 0x8_0000
    public static let command: UInt64 = 0x10_0000
    public static let shift: UInt64 = 0x2_0000
    public static let control: UInt64 = 0x4_0000
    static let sides: UInt64 = leftControl | leftShift | rightShift | leftCommand | rightCommand
        | leftOption | rightOption | rightControl
    static let everyModifier: UInt64 = sides | fnFlag
    static let sideBlindBits: UInt64 = option | command | shift | control

    public let keys: [SoloKey]
    /// The chosen key whose press is being watched; nil when none is down.
    public private(set) var held: SoloKey?

    public init(keys: [SoloKey]) {
        self.keys = keys
    }

    public var down: Bool { held != nil }

    /// One modifier change; nil when it says nothing about the chosen keys.
    public mutating func handle(keyCode: Int, flags: UInt64) -> Change? {
        guard let key = keys.first(where: { $0.keyCodes.contains(keyCode) }) else { return down ? .other : nil }
        let isDown = flags & key.flag != 0
        if let held {
            guard key == held else { return .other }
            guard !isDown else { return nil }
            self.held = nil
            return .up
        }
        // A chosen key let go with none watched (its press came with another): nothing.
        guard isDown else { return nil }
        held = key
        return .down(alone: flags & Self.everyModifier & ~key.flag == 0)
    }

    /// The modifiers' key codes, each side its own (`kVK_*`): read back one
    /// by one after a gap, since a state without sides hides the other one.
    /// Not Caps Lock's (57): what it reports may be its lock, not its key.
    public static let modifierKeyCodes: Set<Int> = [54, 55, 56, 58, 59, 60, 61, 62, 63, 179]

    /// The tap was off or was made again: what it missed is read back from
    /// the state now: `flags`, the modifiers' (Fn's bit), and `keyCodesDown`,
    /// the modifiers the keyboard holds by their own key codes (a state that
    /// tells no side would take left ⌥ for right ⌥, or hide it beside it).
    /// A press it missed counts as not alone. For the key held: anything else
    /// down beside it spoils the press (`other`); else what came meanwhile is
    /// unknown (`gap`), said before a release it missed too, so a press not
    /// yet started is no longer clean when it comes up.
    public mutating func resync(flags: UInt64, keyCodesDown: Set<Int>) -> [Change] {
        let isDown = { (key: SoloKey) in
            key == .fn ? flags & Self.fnFlag != 0 : !key.keyCodes.isDisjoint(with: keyCodesDown)
        }
        guard let held else {
            guard let key = keys.first(where: isDown) else { return [] }
            self.held = key
            return [.down(alone: false)]
        }
        let others = !keyCodesDown.subtracting(held.keyCodes).isEmpty
            || flags & Self.everyModifier & ~held.flag & ~Self.sides != 0
            || flags & Self.sides & ~held.flag != 0
            || flags & Self.sideBlindBits & ~held.sideBlind != 0
        let seen: Change = others ? .other : .gap
        guard isDown(held) else {
            self.held = nil
            return [seen, .up]
        }
        return [seen]
    }
}

extension SoloKey {
    /// The key codes that move this key: `kVK_Function` (63), and 179 for the 🌐 key of some keyboards.
    public var keyCodes: Set<Int> {
        switch self {
        case .fn: [63, 179]
        case .leftOption: [58]
        case .rightOption: [61]
        case .rightCommand: [54]
        case .rightShift: [60]
        case .rightControl: [62]
        }
    }

    /// The bit that says this key is down.
    public var flag: UInt64 {
        switch self {
        case .fn: SoloKeyTracker.fnFlag
        case .leftOption: SoloKeyTracker.leftOption
        case .rightOption: SoloKeyTracker.rightOption
        case .rightCommand: SoloKeyTracker.rightCommand
        case .rightShift: SoloKeyTracker.rightShift
        case .rightControl: SoloKeyTracker.rightControl
        }
    }

    /// The side-blind bit of this key's modifier.
    var sideBlind: UInt64 {
        switch self {
        case .fn: SoloKeyTracker.fnFlag
        case .leftOption, .rightOption: SoloKeyTracker.option
        case .rightCommand: SoloKeyTracker.command
        case .rightShift: SoloKeyTracker.shift
        case .rightControl: SoloKeyTracker.control
        }
    }

}

/// What the keys' tap needs when it is checked (after a wake, ADR 056).
public enum TapRepair: Equatable, Sendable {
    case none
    /// macOS turned it off: on again.
    case reenable
    /// Invalidated, or lost by a remake that failed before: made again.
    case remake

    /// `exists`: a tap is held; `valid`: macOS still has its port; `enabled`: it runs.
    public static func needed(exists: Bool, valid: Bool, enabled: Bool) -> TapRepair {
        guard exists, valid else { return .remake }
        return enabled ? .none : .reenable
    }

    /// The shortcuts' statuses once the tap runs again (`ok`) or could not
    /// be made again (`refused`): the chords' stay as they were.
    public static func statuses(_ statuses: [ShortcutStatus], of shortcuts: [DictationShortcut], tapRunning: Bool) -> [ShortcutStatus] {
        guard statuses.count == shortcuts.count else { return statuses }
        return zip(shortcuts, statuses).map { shortcut, status in
            if case .key = shortcut { tapRunning ? .ok : .refused } else { status }
        }
    }
}
