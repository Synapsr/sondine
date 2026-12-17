import AppKit
import SondineAnnotate

/// The pointer, during a recorded call with a draw key (or during a capture), without a permission
/// (ADR 065): global `NSEvent`
/// monitors for moves, drags, buttons and scrolls (ADR 053 relies on them, no permission), local
/// ones for the same events while the overlay takes the pointer, and each event's own modifier
/// flags. A stroke that ends with ⇧ coming up and no move is ended by a 60 Hz poll of
/// `NSEvent.modifierFlags`, which needs no permission either, and runs only while a stroke is
/// open. The draw key is read from each event's flags. No keyboard event is ever read.
@MainActor
final class PointerMonitor {
    private var monitors: [Any] = []
    private var poll: Timer?
    var onInput: (PointerInput, _ uptime: TimeInterval) -> Void = { _, _ in }

    private static let mask: NSEvent.EventTypeMask = [
        .mouseMoved, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged,
        .leftMouseDown, .leftMouseUp, .rightMouseDown, .rightMouseUp, .scrollWheel,
    ]

    var running: Bool { !monitors.isEmpty }

    func start() {
        guard monitors.isEmpty else { return }
        if let global = NSEvent.addGlobalMonitorForEvents(matching: Self.mask, handler: { [weak self] event in
            MainActor.assumeIsolated { self?.handle(event) }
        }) {
            monitors.append(global)
        }
        if let local = NSEvent.addLocalMonitorForEvents(matching: Self.mask, handler: { [weak self] event in
            MainActor.assumeIsolated { self?.handle(event) }
            return event
        }) {
            monitors.append(local)
        }
    }

    func stop() {
        monitors.forEach(NSEvent.removeMonitor)
        monitors = []
        setPolling(false)
    }

    /// The 60 Hz poll, while a stroke is open.
    func setPolling(_ on: Bool) {
        if on, poll == nil {
            let timer = Timer(timeInterval: 1.0 / 60, repeats: true) { [weak self] _ in
                MainActor.assumeIsolated {
                    let (x, y) = currentPointer()
                    self?.onInput(.modifiersChanged(x: x, y: y, modifiers: heldNow()), ProcessInfo.processInfo.systemUptime)
                }
            }
            RunLoop.main.add(timer, forMode: .common)
            poll = timer
        } else if !on {
            poll?.invalidate()
            poll = nil
        }
    }

    private func handle(_ event: NSEvent) {
        let location = event.cgEvent?.location ?? CGPoint(x: currentPointer().x, y: currentPointer().y)
        let (x, y) = (Double(location.x), Double(location.y))
        let held = modifiers(event.modifierFlags)
        let input: PointerInput
        switch event.type {
        case .leftMouseDown: input = .button(down: true, right: false, x: x, y: y, modifiers: held)
        case .leftMouseUp: input = .button(down: false, right: false, x: x, y: y, modifiers: held)
        case .rightMouseDown: input = .button(down: true, right: true, x: x, y: y, modifiers: held)
        case .rightMouseUp: input = .button(down: false, right: true, x: x, y: y, modifiers: held)
        case .scrollWheel: input = .scroll(x: x, y: y, dx: Double(event.scrollingDeltaX), dy: Double(event.scrollingDeltaY))
        default: input = .moved(x: x, y: y, modifiers: held)
        }
        onInput(input, event.timestamp)
    }
}

/// The modifiers in an event's flags, with Fn and each key's side (the device-dependent bits the
/// flags carry in their low word).
func modifiers(_ flags: NSEvent.ModifierFlags) -> Modifiers {
    Modifiers(
        command: flags.contains(.command), control: flags.contains(.control), option: flags.contains(.option), shift: flags.contains(.shift),
        function: flags.contains(.function), device: UInt32(truncatingIfNeeded: flags.rawValue & 0xFFFF)
    )
}

/// The modifiers held now, with their sides: the session's flag state as Quartz keeps it
/// (`CGEventSource.flagsState`), whose low word holds the device bits `NSEvent.modifierFlags` may
/// leave out. No permission: it says which modifiers are down, never a keystroke.
func heldNow(_ source: CGEventSourceStateID = .combinedSessionState) -> Modifiers {
    modifiers(NSEvent.ModifierFlags(rawValue: UInt(CGEventSource.flagsState(source).rawValue)))
}

/// The pointer in global top-left points.
func currentPointer() -> (x: Double, y: Double) {
    let location = CGEvent(source: nil)?.location ?? .zero
    return (Double(location.x), Double(location.y))
}
