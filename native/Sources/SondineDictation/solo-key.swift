/// One modifier key alone, read from the modifier changes a listen-only tap
/// sees (`flagsChanged`, ADR 056): never a keystroke. Each change carries the
/// key code of the modifier that moved and every modifier's state, side by
/// side (the device-dependent bits of `CGEventFlags`).
public struct SoloKeyTracker: Equatable, Sendable {
    public enum Change: Equatable, Sendable {
        /// The key went down; `alone`: no other modifier was down.
        case down(alone: Bool)
        case up
        /// Another modifier moved while the key was down.
        case other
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
    /// `kCGEventFlagMaskAlphaShift`: Caps Lock, which another modifier moving is.
    public static let capsLock: UInt64 = 0x1_0000
    /// The modifiers' side-blind bits (`kCGEventFlagMaskAlternate`, …).
    public static let option: UInt64 = 0x8_0000
    public static let command: UInt64 = 0x10_0000
    public static let shift: UInt64 = 0x2_0000
    public static let control: UInt64 = 0x4_0000
    static let sides: UInt64 = leftControl | leftShift | rightShift | leftCommand | rightCommand
        | leftOption | rightOption | rightControl
    static let everyModifier: UInt64 = leftControl | leftShift | rightShift | leftCommand | rightCommand
        | leftOption | rightOption | rightControl | fnFlag | capsLock

    public let key: SoloKey
    public private(set) var down = false

    public init(key: SoloKey) {
        self.key = key
    }

    /// The key codes that move this key: `kVK_Function` (63), and 179 for the 🌐 key of some keyboards.
    public var keyCodes: Set<Int> {
        switch key {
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
        switch key {
        case .fn: Self.fnFlag
        case .leftOption: Self.leftOption
        case .rightOption: Self.rightOption
        case .rightCommand: Self.rightCommand
        case .rightShift: Self.rightShift
        case .rightControl: Self.rightControl
        }
    }

    /// The side-blind bit of this key's modifier.
    var sideBlind: UInt64 {
        switch key {
        case .fn: Self.fnFlag
        case .leftOption, .rightOption: Self.option
        case .rightCommand: Self.command
        case .rightShift: Self.shift
        case .rightControl: Self.control
        }
    }

    /// One modifier change; nil when it says nothing about this key.
    public mutating func handle(keyCode: Int, flags: UInt64) -> Change? {
        guard keyCodes.contains(keyCode) else { return down ? .other : nil }
        let isDown = flags & flag != 0
        guard isDown != down else { return nil }
        down = isDown
        return isDown ? .down(alone: flags & Self.everyModifier & ~flag == 0) : .up
    }

    /// The tap was off or was made again: what it missed is read back from
    /// the modifiers' state now. A release it missed is said; a press it
    /// missed counts as not alone, since what came with it is unknown.
    public mutating func resync(flags: UInt64) -> Change? {
        // A state without sides (some sources give none): the modifier's own bit tells.
        let isDown = flags & flag != 0 || (flags & Self.sides == 0 && flags & sideBlind != 0)
        guard isDown != down else { return nil }
        down = isDown
        return isDown ? .down(alone: false) : .up
    }
}
