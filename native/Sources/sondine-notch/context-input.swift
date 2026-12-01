import AppKit
import Carbon.HIToolbox

// What the island takes for the call's conversation (ADR 053): ⌘V while the
// pointer rests on it, and a file dragged up to it.

/// ⌘V while the pointer rests on the island. The panel never becomes key, so
/// the app in front keeps the keyboard and its own ⌘V; the island takes ⌘V
/// as a hot key (Carbon's `RegisterEventHotKey`: no permission asked, and the
/// keystroke reaches the helper alone) that exists only while the pointer is
/// on the island. It goes the moment the pointer leaves, the island hides or
/// the session changes, so ⌘V anywhere else stays the app in front's. With
/// a password field in front (secure input), macOS sends no hot key at all.
@MainActor
final class PasteKey {
    private static let signature: OSType = 0x534E_4450 // 'SNDP'

    private var hotKey: EventHotKeyRef?
    private var handler: EventHandlerRef?
    private let onPress: @MainActor () -> Void

    init(onPress: @escaping @MainActor () -> Void) {
        self.onPress = onPress
    }

    func register() {
        guard hotKey == nil else { return }
        if handler == nil { installHandler() }
        var ref: EventHotKeyRef?
        let status = RegisterEventHotKey(
            UInt32(Self.keyCode()),
            UInt32(cmdKey),
            EventHotKeyID(signature: Self.signature, id: 1),
            GetApplicationEventTarget(),
            0,
            &ref
        )
        // Another app holds ⌘V as a hot key: it keeps it.
        if status == noErr { hotKey = ref } else { warn("paste-key-taken") }
    }

    func unregister() {
        guard let hotKey else { return }
        UnregisterEventHotKey(hotKey)
        self.hotKey = nil
    }

    private func installHandler() {
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        let me = Unmanaged.passUnretained(self).toOpaque()
        // Carbon calls it on the main thread, from the app's run loop.
        InstallEventHandler(GetApplicationEventTarget(), { _, _, userData in
            guard let userData else { return OSStatus(eventNotHandledErr) }
            let key = Unmanaged<PasteKey>.fromOpaque(userData).takeUnretainedValue()
            MainActor.assumeIsolated { key.onPress() }
            return noErr
        }, 1, &spec, me, &handler)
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
