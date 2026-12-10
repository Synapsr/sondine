import AppKit
import Carbon.HIToolbox
import SondineDictation

/// ⎋ watched while a dictation records (ADR 056, amended 2026-12-10): a tap
/// on key presses and releases whose callback is `EscapeFilter`: it reads one
/// thing of each event, its code, and lets every key but ⎋ by untouched. ⎋'s
/// press and release go on to the app in front too; its repeats are held
/// back, so a held ⎋ closes one window, not ten. The tap exists only while a
/// dictation records, or while the ⎋ that cancelled one is still down, and
/// never keeps or says a key.
///
/// Filtering needs Accessibility, which the paste already asks for. Without
/// it, Input Monitoring alone gives a listen-only tap: the repeats then reach
/// the app too. With neither, `start` fails and the caller takes ⎋ as a
/// Carbon hot key, as before: held, it still cancels, but the app never gets it.
@MainActor
final class EscapeTap {
    /// ⎋ went down (its first press) or up, a missed release included.
    var onKey: (_ down: Bool) -> Void = { _ in }

    private var tap: CFMachPort?
    private var source: CFRunLoopSource?
    /// What the callback decides; kept across taps, so its counts only grow.
    private(set) var filter = EscapeFilter(filtering: false)

    var running: Bool { tap != nil }
    /// ⎋'s press seen, its release not yet.
    var held: Bool { filter.held }

    /// Watches ⎋; false when macOS gave no tap at all.
    func start() -> Bool {
        if tap != nil { return true }
        if make(options: .defaultTap) {
            filter = filter.carried(filtering: true)
        } else if make(options: .listenOnly) {
            filter = filter.carried(filtering: false)
            warn("escape-listen-only")
        } else {
            return false
        }
        // ⎋ may have come up while no tap watched it.
        reconcile()
        return true
    }

    func stop() {
        if let source { CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes) }
        if let tap { CFMachPortInvalidate(tap) }
        tap = nil
        source = nil
        _ = filter.reconcile(physicallyDown: false)
    }

    /// Reads ⎋'s real state: a release the tap missed (turned off for a while,
    /// a password field in front) is said now, so ⎋ is never held back for it.
    func reconcile() {
        guard tap != nil else { return }
        let down = CGEventSource.keyState(.combinedSessionState, key: CGKeyCode(kVK_Escape))
        if filter.reconcile(physicallyDown: down) == .up { say(.up) }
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
            // What came while it was off: a release it missed.
            DispatchQueue.main.async { [weak self] in
                MainActor.assumeIsolated { self?.reconcile() }
            }
            return true
        default:
            let (passes, change) = filter.receive(type, event)
            if let change { say(change) }
            return passes
        }
    }

    /// Said after the callback: the answer may stop this very tap.
    private func say(_ change: EscapeFilter.Change) {
        DispatchQueue.main.async { [weak self] in
            MainActor.assumeIsolated { self?.onKey(change == .down) }
        }
    }
}
