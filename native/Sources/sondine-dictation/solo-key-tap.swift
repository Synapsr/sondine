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
        tracker = SoloKeyTracker(key: key)
        return true
    }

    func stop() {
        if let source { CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes) }
        if let tap { CFMachPortInvalidate(tap) }
        tap = nil
        source = nil
        tracker = nil
    }

    private func receive(_ type: CGEventType, _ event: CGEvent) {
        switch type {
        case .tapDisabledByTimeout, .tapDisabledByUserInput:
            // macOS turns a slow tap off; what it missed is not guessed.
            if let tap { CGEvent.tapEnable(tap: tap, enable: true) }
            tracker?.reset()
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
