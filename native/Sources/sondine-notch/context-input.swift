import AppKit
import Carbon.HIToolbox

// What the island takes for the call's conversation (ADR 053): ⌘V while the
// pointer rests on it, and a file dragged up to it.

/// ⌘V while the pointer rests on the island. The panel never becomes key, so
/// the app in front keeps the keyboard and its own ⌘V; the island takes ⌘V
/// as an exclusive hot key (Carbon's `RegisterEventHotKey`: no permission
/// asked, and the keystroke reaches the helper alone) that exists only while
/// the pointer is on the island. The controller takes it back before the
/// island shrinks, moves, hides or sleeps, so ⌘V anywhere else stays the app
/// in front's. With a password field in front (secure input), macOS sends no
/// hot key at all.
@MainActor
final class PasteKey {
    private static let signature: OSType = 0x534E_4450 // 'SNDP'
    private static let id: UInt32 = 1

    private var hotKey: EventHotKeyRef?
    /// The key code held, which a change of keyboard layout may move.
    private var code: Int?
    private var handler: EventHandlerRef?
    private var layoutObserver: NSObjectProtocol?
    private let onPress: @MainActor () -> Void

    init(onPress: @escaping @MainActor () -> Void) {
        self.onPress = onPress
        // QWERTY ↔ Dvorak under a still pointer: the key that types « v » moves with it.
        layoutObserver = DistributedNotificationCenter.default().addObserver(
            forName: Notification.Name(kTISNotifySelectedKeyboardInputSourceChanged as String),
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.layoutChanged() }
        }
    }

    /// Takes ⌘V; false when it could not: another app holds it, or Carbon refused.
    @discardableResult
    func register() -> Bool {
        if hotKey != nil { return true }
        guard installHandler() else { return false }
        let code = Self.keyCode()
        var ref: EventHotKeyRef?
        let status = RegisterEventHotKey(
            UInt32(code),
            UInt32(cmdKey),
            EventHotKeyID(signature: Self.signature, id: Self.id),
            GetApplicationEventTarget(),
            OptionBits(kEventHotKeyExclusive),
            &ref
        )
        guard status == noErr, let ref else {
            // Another app holds ⌘V exclusively: it keeps it, and the island does without.
            warn(status == OSStatus(eventHotKeyExistsErr) ? "paste-key-taken" : "paste-key-refused")
            return false
        }
        hotKey = ref
        self.code = code
        return true
    }

    func unregister() {
        guard let hotKey else { return }
        UnregisterEventHotKey(hotKey)
        self.hotKey = nil
        code = nil
    }

    /// Gives everything back: the key, the handler, the layout observer.
    func close() {
        unregister()
        if let handler {
            RemoveEventHandler(handler)
            self.handler = nil
        }
        if let layoutObserver {
            DistributedNotificationCenter.default().removeObserver(layoutObserver)
            self.layoutObserver = nil
        }
    }

    private func layoutChanged() {
        guard hotKey != nil, Self.keyCode() != code else { return }
        unregister()
        register()
    }

    /// Hears the hot key; false when Carbon refused, and then nothing is registered.
    private func installHandler() -> Bool {
        if handler != nil { return true }
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        let me = Unmanaged.passUnretained(self).toOpaque()
        // Carbon calls it on the main thread, from the app's run loop.
        let status = InstallEventHandler(GetApplicationEventTarget(), { _, event, userData in
            guard let event, let userData else { return OSStatus(eventNotHandledErr) }
            var pressed = EventHotKeyID()
            let read = GetEventParameter(
                event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID),
                nil, MemoryLayout<EventHotKeyID>.size, nil, &pressed
            )
            guard read == noErr, pressed.signature == PasteKey.signature, pressed.id == PasteKey.id else {
                return OSStatus(eventNotHandledErr)
            }
            let key = Unmanaged<PasteKey>.fromOpaque(userData).takeUnretainedValue()
            MainActor.assumeIsolated { key.onPress() }
            return noErr
        }, 1, &spec, me, &handler)
        guard status == noErr else {
            warn("paste-key-handler")
            handler = nil
            return false
        }
        return true
    }

    /// The key that types « v » with ⌘ in the current layout (AZERTY, Dvorak,
    /// « Dvorak - QWERTY ⌘ »…), looked up at each hover; the ANSI V otherwise.
    private static func keyCode() -> Int {
        guard let source = TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue(),
              let pointer = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData)
        else { return kVK_ANSI_V }
        let data = Unmanaged<CFData>.fromOpaque(pointer).takeUnretainedValue() as Data
        return data.withUnsafeBytes { raw -> Int in
            guard let layout = raw.baseAddress?.assumingMemoryBound(to: UCKeyboardLayout.self) else { return kVK_ANSI_V }
            let v = UniChar(UInt8(ascii: "v"))
            for code in 0..<128 {
                var dead: UInt32 = 0
                var length = 0
                var chars = [UniChar](repeating: 0, count: 4)
                let status = UCKeyTranslate(
                    layout, UInt16(code), UInt16(kUCKeyActionDown), UInt32((cmdKey >> 8) & 0xFF),
                    UInt32(LMGetKbdType()), OptionBits(kUCKeyTranslateNoDeadKeysBit), &dead, chars.count, &length, &chars
                )
                if status == noErr, length == 1, chars[0] == v { return code }
            }
            return kVK_ANSI_V
        }
    }
}

/// A file dragged from another app toward the island: the island opens on its
/// way, before it reaches the compact one. Watches the mouse only while the
/// island takes files (global monitors of the left button: no permission),
/// and does nothing but arithmetic until the pointer is in the zone; there,
/// it asks the drag pasteboard once per drag whether it holds files or links.
@MainActor
final class DragWatch {
    /// Whether a point is near the island (`NotchGeometry.approaches`).
    var zone: (CGPoint) -> Bool = { _ in false }
    /// A file came into the zone, or left it.
    var onChange: (Bool) -> Void = { _ in }
    /// The button came up: the drag is over, dropped or not.
    var onEnd: () -> Void = {}

    private(set) var approaching = false
    private var monitors: [Any] = []
    /// The drag pasteboard's count when the button went down: a drag writes it.
    private var countAtDown = 0
    /// The count checked last, and whether it carries files or links.
    private var checked: (count: Int, carries: Bool)?

    func start() {
        guard monitors.isEmpty else { return }
        countAtDown = NSPasteboard(name: .drag).changeCount
        monitors = [
            watch(.leftMouseDown) { $0.down() },
            watch(.leftMouseDragged) { $0.dragged() },
            watch(.leftMouseUp) { $0.up() },
        ].compactMap { $0 }
    }

    private func watch(_ mask: NSEvent.EventTypeMask, _ run: @escaping @MainActor (DragWatch) -> Void) -> Any? {
        NSEvent.addGlobalMonitorForEvents(matching: mask) { [weak self] _ in
            MainActor.assumeIsolated { if let self { run(self) } }
        }
    }

    func stop() {
        for monitor in monitors { NSEvent.removeMonitor(monitor) }
        monitors = []
        approaching = false
    }

    private func down() {
        countAtDown = NSPasteboard(name: .drag).changeCount
        checked = nil
    }

    private func dragged() {
        let coming = zone(NSEvent.mouseLocation) && carries()
        guard coming != approaching else { return }
        approaching = coming
        onChange(coming)
    }

    private func up() {
        guard approaching else { return }
        approaching = false
        onEnd()
    }

    /// A drag started since the button went down, with files or a link.
    private func carries() -> Bool {
        let board = NSPasteboard(name: .drag)
        let count = board.changeCount
        guard count != countAtDown else { return false }
        if let checked, checked.count == count { return checked.carries }
        let carries = board.canReadObject(forClasses: [NSURL.self], options: nil)
        checked = (count, carries)
        return carries
    }
}
