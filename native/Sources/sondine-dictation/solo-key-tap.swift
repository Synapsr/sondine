import AppKit
import SondineDictation

/// One modifier key alone (ADR 056): a listen-only event tap on modifier
/// changes and nothing else (`CGEventMaskBit(kCGEventFlagsChanged)`). It
/// never sees a keystroke and changes nothing; it exists only while such a
/// key is the shortcut. macOS counts it as Input Monitoring.
@MainActor
final class SoloKeyTap {
    var onChange: (SoloKeyTracker.Change) -> Void = { _ in }

    private var tap: CFMachPort?
    private var source: CFRunLoopSource?
    private var tracker: SoloKeyTracker?

    var key: SoloKey? { tracker?.key }

    /// Listens for `key`; false when macOS refused the tap (Input Monitoring not granted).
    func start(_ key: SoloKey) -> Bool {
        if tracker?.key == key, tap != nil { return true }
        stop()
        guard makeTap() else { return false }
        tracker = SoloKeyTracker(key: key)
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
    func refresh() {
        guard tracker != nil, let tap else { return }
        if !CFMachPortIsValid(tap) {
            warn("tap-remade")
            dropTap()
            guard makeTap() else {
                warn("tap-refused")
                return
            }
        } else if !CGEvent.tapIsEnabled(tap: tap) {
            warn("tap-reenabled")
            CGEvent.tapEnable(tap: tap, enable: true)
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

    /// What the key did while the tap was off, read from the modifiers' state now.
    private func resync() {
        let flags = CGEventSource.flagsState(.combinedSessionState).rawValue
        if let change = tracker?.resync(flags: flags) { onChange(change) }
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
