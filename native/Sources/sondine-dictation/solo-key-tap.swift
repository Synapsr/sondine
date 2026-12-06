import AppKit
import SondineDictation

/// The keys alone (ADR 056): one listen-only event tap on modifier changes
/// and nothing else (`CGEventMaskBit(kCGEventFlagsChanged)`), for all the
/// keys chosen. It never sees a keystroke and changes nothing; it exists
/// only while such a key is a shortcut. macOS counts it as Input Monitoring.
@MainActor
final class SoloKeyTap {
    var onChange: (SoloKeyTracker.Change) -> Void = { _ in }
    /// The tap was lost and could not be made again (false), or is back (true).
    var onRunning: (Bool) -> Void = { _ in }

    private var tap: CFMachPort?
    private var source: CFRunLoopSource?
    private var tracker: SoloKeyTracker?

    /// The chosen key whose press is under way.
    var held: SoloKey? { tracker?.held }

    /// Listens for `keys`; false when macOS refused the tap (Input Monitoring not granted).
    func start(_ keys: [SoloKey]) -> Bool {
        if tracker?.keys == keys, tap != nil { return true }
        stop()
        guard makeTap() else { return false }
        tracker = SoloKeyTracker(keys: keys)
        return true
    }

    func stop() {
        dropTap()
        tracker = nil
    }

    /// Makes sure the tap still runs, after a wake or a session switch: macOS
    /// may disable or invalidate a tap and say nothing. A disabled tap is
    /// turned on again, a dead one made again, and what the key did meanwhile
    /// is read back from the modifiers' state. No timer: it is asked when
    /// something happened.
    /// A tap that could not be made again stays missing until a later call
    /// makes it, as long as keys are chosen.
    func refresh() {
        guard tracker != nil else { return }
        let valid = tap.map { CFMachPortIsValid($0) } ?? false
        let enabled = tap.map { CGEvent.tapIsEnabled(tap: $0) } ?? false
        switch TapRepair.needed(exists: tap != nil, valid: valid, enabled: enabled) {
        case .none:
            break
        case .reenable:
            warn("tap-reenabled")
            if let tap { CGEvent.tapEnable(tap: tap, enable: true) }
        case .remake:
            let lost = tap == nil
            dropTap()
            guard makeTap() else {
                warn("tap-refused")
                if !lost { onRunning(false) }
                return
            }
            warn("tap-remade")
            if lost { onRunning(true) }
        }
        resync()
    }

    private func makeTap() -> Bool {
        let mask = CGEventMask(1) << CGEventMask(CGEventType.flagsChanged.rawValue)
        let me = Unmanaged.passUnretained(self).toOpaque()
        guard let tap = CGEvent.tapCreate(
            tap: .cgSessionEventTap,
            place: .tailAppendEventTap,
            options: .listenOnly,
            eventsOfInterest: mask,
            callback: { _, type, event, userData in
                if let userData {
                    let tap = Unmanaged<SoloKeyTap>.fromOpaque(userData).takeUnretainedValue()
                    MainActor.assumeIsolated { tap.receive(type, event) }
                }
                return Unmanaged.passUnretained(event)
            },
            userInfo: me
        ) else { return false }
        let source = CFMachPortCreateRunLoopSource(nil, tap, 0)
        CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
        CGEvent.tapEnable(tap: tap, enable: true)
        self.tap = tap
        self.source = source
        return true
    }

    private func dropTap() {
        if let source { CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes) }
        if let tap { CFMachPortInvalidate(tap) }
        tap = nil
        source = nil
    }

    /// What the keys did while the tap was off, read from the state now: the
    /// modifiers', and each modifier's own by its key code (a state, not a
    /// keystroke, read under the Input Monitoring the tap already has).
    private func resync() {
        guard tracker != nil else { return }
        let flags = CGEventSource.flagsState(.combinedSessionState).rawValue
        let down = SoloKeyTracker.modifierKeyCodes.filter {
            CGEventSource.keyState(.combinedSessionState, key: CGKeyCode($0))
        }
        for change in tracker?.resync(flags: flags, keyCodesDown: down) ?? [] { onChange(change) }
    }

    private func receive(_ type: CGEventType, _ event: CGEvent) {
        switch type {
        case .tapDisabledByTimeout, .tapDisabledByUserInput:
            // macOS turned the tap off: on again, and what it missed read back.
            warn(type == .tapDisabledByTimeout ? "tap-disabled-timeout" : "tap-disabled-user-input")
            if let tap { CGEvent.tapEnable(tap: tap, enable: true) }
            resync()
        case .flagsChanged:
            // The ⌘ of our own paste is not the user's.
            guard event.getIntegerValueField(.eventSourceUserData) != PasteKeys.marker else { return }
            let code = Int(event.getIntegerValueField(.keyboardEventKeycode))
            if let change = tracker?.handle(keyCode: code, flags: event.flags.rawValue) { onChange(change) }
        default:
            break
        }
    }
}
