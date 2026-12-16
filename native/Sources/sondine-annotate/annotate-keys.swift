import AppKit
import Carbon.HIToolbox

/// The annotation key (⌃⌥⌘A) and ⎋, as exclusive Carbon hot keys (ADR 053's and ADR 056's
/// way): no permission asked, no keyboard watched, and Carbon says the press and the release,
/// which tap-or-hold needs. The key exists only while a call is recorded (in the lab: while its
/// fake call runs); ⎋ only while the pen is on, to put it down. With a password field in front
/// (secure input), macOS sends no hot key at all.
@MainActor
final class AnnotateKeys {
    enum Key: UInt32 {
        case annotate = 1
        case escape = 2
    }

    enum Status: Equatable {
        case ok, taken, refused
    }

    private static let signature: OSType = 0x534E_4441 // 'SNDA'

    var onKey: (Key, _ pressed: Bool) -> Void = { _, _ in }

    private var handler: EventHandlerRef?
    private var registered: [Key: EventHotKeyRef] = [:]

    /// ⌃⌥⌘ and the key that types « a » on the current layout (AZERTY, Dvorak…), else ANSI A.
    @discardableResult
    func registerAnnotate() -> Status {
        register(.annotate, code: keyCode(typing: "a") ?? kVK_ANSI_A, modifiers: UInt32(controlKey | optionKey | cmdKey))
    }

    @discardableResult
    func registerEscape() -> Status {
        register(.escape, code: kVK_Escape, modifiers: 0)
    }

    func unregister(_ key: Key) {
        guard let ref = registered.removeValue(forKey: key) else { return }
        UnregisterEventHotKey(ref)
    }

    func isRegistered(_ key: Key) -> Bool { registered[key] != nil }

    func close() {
        for key in Array(registered.keys) { unregister(key) }
        if let handler {
            RemoveEventHandler(handler)
            self.handler = nil
        }
    }

    private func register(_ key: Key, code: Int, modifiers: UInt32) -> Status {
        if registered[key] != nil { return .ok }
        guard installHandler() else { return .refused }
        var ref: EventHotKeyRef?
        let status = RegisterEventHotKey(
            UInt32(code), modifiers, EventHotKeyID(signature: Self.signature, id: key.rawValue),
            GetApplicationEventTarget(), OptionBits(kEventHotKeyExclusive), &ref
        )
        guard status == noErr, let ref else {
            return status == OSStatus(eventHotKeyExistsErr) ? .taken : .refused
        }
        registered[key] = ref
        return .ok
    }

    private func installHandler() -> Bool {
        if handler != nil { return true }
        var specs = [
            EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed)),
            EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyReleased)),
        ]
        let me = Unmanaged.passUnretained(self).toOpaque()
        let status = InstallEventHandler(GetApplicationEventTarget(), { _, event, userData in
            guard let event, let userData else { return OSStatus(eventNotHandledErr) }
            var id = EventHotKeyID()
            let read = GetEventParameter(
                event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID),
                nil, MemoryLayout<EventHotKeyID>.size, nil, &id
            )
            guard read == noErr, id.signature == AnnotateKeys.signature, let key = Key(rawValue: id.id) else {
                return OSStatus(eventNotHandledErr)
            }
            let pressed = GetEventKind(event) == UInt32(kEventHotKeyPressed)
            let keys = Unmanaged<AnnotateKeys>.fromOpaque(userData).takeUnretainedValue()
            MainActor.assumeIsolated { keys.onKey(key, pressed) }
            return noErr
        }, specs.count, &specs, me, &handler)
        guard status == noErr else {
            handler = nil
            return false
        }
        return true
    }
}

/// The virtual key that types `character` with ⌘ on the current keyboard layout.
func keyCode(typing character: Character) -> Int? {
    guard let source = TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue(),
          let pointer = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) else { return nil }
    let data = Unmanaged<CFData>.fromOpaque(pointer).takeUnretainedValue() as Data
    let wanted = String(character).lowercased()
    return data.withUnsafeBytes { bytes -> Int? in
        guard let layout = bytes.baseAddress?.assumingMemoryBound(to: UCKeyboardLayout.self) else { return nil }
        for code in 0 ..< 128 {
            var dead: UInt32 = 0
            var length = 0
            var chars = [UniChar](repeating: 0, count: 4)
            let status = UCKeyTranslate(
                layout, UInt16(code), UInt16(kUCKeyActionDisplay), UInt32((cmdKey >> 8) & 0xFF),
                UInt32(LMGetKbdType()), OptionBits(kUCKeyTranslateNoDeadKeysBit), &dead, chars.count, &length, &chars
            )
            if status == noErr, length > 0, String(utf16CodeUnits: chars, count: length).lowercased() == wanted {
                return code
            }
        }
        return nil
    }
}
