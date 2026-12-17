import AppKit
import Carbon.HIToolbox
import SondineDictation

/// The general pasteboard for `DictationPaster`.
@MainActor
final class GeneralPasteboard: DictationPasteboard {
    private let board = NSPasteboard.general

    var changeCount: Int { board.changeCount }

    /// Each type is checked before its data is read: reading a promise asks
    /// the app that made it for the file.
    func items() -> [PasteboardItem] {
        (board.pasteboardItems ?? []).map { item in
            PasteboardItem(item.types.compactMap { type in
                guard DictationPaster.keeps(type.rawValue), let data = item.data(forType: type) else { return nil }
                return (type.rawValue, data)
            })
        }
    }

    func replace(with items: [PasteboardItem]) -> Bool {
        board.clearContents()
        guard !items.isEmpty else { return true }
        return board.writeObjects(items.map { item in
            let written = NSPasteboardItem()
            for entry in item.entries { written.setData(entry.data, forType: NSPasteboard.PasteboardType(entry.type)) }
            return written
        })
    }
}

/// ⌘V, posted as the keyboard would (ADR 056): ⌘ down, the key that types
/// « v » with ⌘ in the current layout, then up, 3 ms apart. Each event is
/// marked, so the helper's own tap tells it from the user's.
@MainActor
final class PasteKeys: PasteEnvironment {
    /// `kCGEventSourceUserData` of every event the helper posts: 'SNDD'.
    nonisolated static let marker: Int64 = 0x534E_4444

    /// Paste restores waiting to run: the helper stays until they have.
    private(set) var pending = 0
    var onSettled: () -> Void = {}
    /// Keys the helper posted, which the one-key-alone check does not count as the user's.
    private(set) var posted = 0

    var secureInput: Bool { IsSecureEventInputEnabled() }

    var canPost: Bool { AXIsProcessTrusted() && CGPreflightPostEventAccess() }

    func postPaste() -> Bool {
        let source = CGEventSource(stateID: .combinedSessionState)
        let v = CGKeyCode(Self.vKeyCode())
        let command = CGKeyCode(kVK_Command)
        guard let commandDown = CGEvent(keyboardEventSource: source, virtualKey: command, keyDown: true),
              let vDown = CGEvent(keyboardEventSource: source, virtualKey: v, keyDown: true),
              let vUp = CGEvent(keyboardEventSource: source, virtualKey: v, keyDown: false),
              let commandUp = CGEvent(keyboardEventSource: source, virtualKey: command, keyDown: false)
        else { return false }
        commandDown.flags = .maskCommand
        vDown.flags = .maskCommand
        vUp.flags = .maskCommand
        commandUp.flags = []
        let events = [commandDown, vDown, vUp, commandUp]
        for (index, event) in events.enumerated() {
            event.setIntegerValueField(.eventSourceUserData, value: Self.marker)
            if index > 0 { usleep(3_000) }
            event.post(tap: .cghidEventTap)
        }
        posted += 1
        return true
    }

    func after(_ delay: TimeInterval, _ work: @escaping @MainActor () -> Void) {
        pending += 1
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            MainActor.assumeIsolated {
                work()
                guard let self else { return }
                self.pending -= 1
                if self.pending == 0 { self.onSettled() }
            }
        }
    }

    /// The key that types « v » with ⌘ in the current layout (AZERTY, Dvorak,
    /// « Dvorak - QWERTY ⌘ »…), looked up at each paste; the ANSI V otherwise.
    private static func vKeyCode() -> Int {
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
