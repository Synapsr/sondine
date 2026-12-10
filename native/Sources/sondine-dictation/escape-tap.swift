import AppKit
import Carbon.HIToolbox
import SondineDictation

/// ⎋ watched while a dictation records (ADR 056, amended 2026-12-10): a tap
/// on key presses and releases that reads one thing of each, its key code,
/// and lets every key but ⎋ by untouched. ⎋'s press and release go on to
/// the app in front too; its repeats are held back, so a held ⎋ closes one
/// window, not ten. The tap exists only while a dictation records, or while
/// the ⎋ that cancelled one is still down, and never keeps or says a key.
///
/// Filtering needs Accessibility, which the paste already asks for. Without
/// it, Input Monitoring alone gives a listen-only tap: the repeats then reach
/// the app too. With neither, `start` fails and the caller takes ⎋ as a
/// Carbon hot key, as before: held, it still cancels, but the app never gets it.
@MainActor
final class EscapeTap {
    /// ⎋ went down (its first press) or up.
    var onKey: (_ down: Bool) -> Void = { _ in }

    private var tap: CFMachPort?
    private var source: CFRunLoopSource?
    /// The tap may drop events: ⎋'s repeats are held back.
    private(set) var filtering = false
    /// ⎋'s press seen, its release not yet.
    private(set) var held = false

    var running: Bool { tap != nil }

    /// Watches ⎋; false when macOS gave no tap at all.
    func start() -> Bool {
        if tap != nil { return true }
        if make(options: .defaultTap) {
            filtering = true
        } else if make(options: .listenOnly) {
            filtering = false
            warn("escape-listen-only")
        } else {
            return false
        }
        // ⎋ already down when the tap came: its release is still awaited.
        held = CGEventSource.keyState(.combinedSessionState, key: CGKeyCode(kVK_Escape))
        return true
    }

    func stop() {
        if let source { CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes) }
        if let tap { CFMachPortInvalidate(tap) }
        tap = nil
        source = nil
        held = false
    }

    private func make(options: CGEventTapOptions) -> Bool {
        let mask = (CGEventMask(1) << CGEventMask(CGEventType.keyDown.rawValue))
            | (CGEventMask(1) << CGEventMask(CGEventType.keyUp.rawValue))
        let me = Unmanaged.passUnretained(self).toOpaque()
        guard let tap = CGEvent.tapCreate(
            tap: .cgSessionEventTap,
            place: .headInsertEventTap,
            options: options,
            eventsOfInterest: mask,
            callback: { _, type, event, userData in
                guard let userData else { return Unmanaged.passUnretained(event) }
                let tap = Unmanaged<EscapeTap>.fromOpaque(userData).takeUnretainedValue()
                let passes = MainActor.assumeIsolated { tap.receive(type, event) }
                return passes ? Unmanaged.passUnretained(event) : nil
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

    /// Whether the event goes on. Any key but ⎋ goes on at once, unread past its code.
    private func receive(_ type: CGEventType, _ event: CGEvent) -> Bool {
        switch type {
        case .tapDisabledByTimeout, .tapDisabledByUserInput:
            warn(type == .tapDisabledByTimeout ? "escape-tap-disabled-timeout" : "escape-tap-disabled-user-input")
            if let tap { CGEvent.tapEnable(tap: tap, enable: true) }
            return true
        case .keyDown, .keyUp:
            guard event.getIntegerValueField(.keyboardEventKeycode) == Int64(kVK_Escape) else { return true }
            let escape: EscapeEvent = if type == .keyUp {
                .up
            } else if event.getIntegerValueField(.keyboardEventAutorepeat) != 0 {
                .repeated
            } else {
                .down
            }
            switch escape {
            case .down: held = true
            case .up: held = false
            case .repeated: break
            }
            // Said after the callback: the answer may stop this very tap.
            if escape != .repeated {
                let down = escape == .down
                DispatchQueue.main.async { [weak self] in
                    MainActor.assumeIsolated { self?.onKey(down) }
                }
            }
            return escape.passes(filtering: filtering)
        default:
            return true
        }
    }
}
