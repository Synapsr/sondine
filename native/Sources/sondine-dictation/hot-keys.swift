import AppKit
import Carbon.HIToolbox
import SondineDictation

/// The dictation's chord, the « Recoller » chord and ⎋, as exclusive Carbon
/// hot keys (ADR 053's way):
/// no permission asked, no keyboard watched, and the keystroke reaches the
/// helper alone. Carbon says the press and the release of each. ⎋ is one
/// only when its tap could not be made (`EscapeTap`: no Accessibility, no
/// Input Monitoring), and only while a dictation records. With a password
/// field in front (secure input), macOS sends no hot key at all.
@MainActor
final class HotKeys {
    enum Key: Hashable {
        /// One of the dictation's chords, by its place among the shortcuts.
        case dictation(Int)
        case escape
        case pasteLast

        /// Carbon's id for it.
        var id: UInt32 {
            switch self {
            case .escape: 2
            case .pasteLast: 3
            case let .dictation(index): 16 + UInt32(index)
            }
        }

        init?(id: UInt32) {
            switch id {
            case 2: self = .escape
            case 3: self = .pasteLast
            case 16..<(16 + UInt32(DictationLimits.shortcutsMax)): self = .dictation(Int(id - 16))
            default: return nil
            }
        }
    }

    private static let signature: OSType = 0x534E_4444 // 'SNDD'

    var onKey: (Key, _ pressed: Bool) -> Void = { _, _ in }

    private var handler: EventHandlerRef?
    private var registered: [Key: (ref: EventHotKeyRef, code: Int, modifiers: UInt32)] = [:]

    /// Takes the key; `.taken` when another app holds it, `.refused` when Carbon would not.
    func register(_ key: Key, code: Int, modifiers: UInt32) -> ShortcutStatus {
        if let current = registered[key] {
            if current.code == code, current.modifiers == modifiers { return .ok }
            unregister(key)
        }
        guard installHandler() else { return .refused }
        var ref: EventHotKeyRef?
        let status = RegisterEventHotKey(
            UInt32(code),
            modifiers,
            EventHotKeyID(signature: Self.signature, id: key.id),
            GetApplicationEventTarget(),
            OptionBits(kEventHotKeyExclusive),
            &ref
        )
        guard status == noErr, let ref else {
            return status == OSStatus(eventHotKeyExistsErr) ? .taken : .refused
        }
        registered[key] = (ref, code, modifiers)
        return .ok
    }

    func unregister(_ key: Key) {
        guard let current = registered.removeValue(forKey: key) else { return }
        UnregisterEventHotKey(current.ref)
    }

    func isRegistered(_ key: Key) -> Bool {
        registered[key] != nil
    }

    /// Registers every key again, as it was: some input methods drop hot keys when the layout changes.
    func renew() {
        for (key, current) in registered {
            UnregisterEventHotKey(current.ref)
            registered[key] = nil
            _ = register(key, code: current.code, modifiers: current.modifiers)
        }
    }

    func close() {
        for key in Array(registered.keys) { unregister(key) }
        if let handler {
            RemoveEventHandler(handler)
            self.handler = nil
        }
    }

    /// Carbon's modifier bits for the wire's modifiers.
    static func carbonModifiers(_ modifiers: Set<DictationModifier>) -> UInt32 {
        modifiers.reduce(into: UInt32(0)) { bits, modifier in
            let bit = switch modifier {
            case .command: cmdKey
            case .option: optionKey
            case .control: controlKey
            case .shift: shiftKey
            }
            bits |= UInt32(bit)
        }
    }

    /// Hears the hot keys going down and up; false when Carbon refused.
    private func installHandler() -> Bool {
        if handler != nil { return true }
        var specs = [
            EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed)),
            EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyReleased)),
        ]
        let me = Unmanaged.passUnretained(self).toOpaque()
        // Carbon calls it on the main thread, from the app's run loop.
        let status = InstallEventHandler(GetApplicationEventTarget(), { _, event, userData in
            guard let event, let userData else { return OSStatus(eventNotHandledErr) }
            var id = EventHotKeyID()
            let read = GetEventParameter(
                event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID),
                nil, MemoryLayout<EventHotKeyID>.size, nil, &id
            )
            guard read == noErr, id.signature == HotKeys.signature, let key = Key(id: id.id) else {
                return OSStatus(eventNotHandledErr)
            }
            let pressed = GetEventKind(event) == UInt32(kEventHotKeyPressed)
            let hotKeys = Unmanaged<HotKeys>.fromOpaque(userData).takeUnretainedValue()
            MainActor.assumeIsolated { hotKeys.onKey(key, pressed) }
            return noErr
        }, specs.count, &specs, me, &handler)
        guard status == noErr else {
            warn("hot-key-handler")
            handler = nil
            return false
        }
        return true
    }
}
