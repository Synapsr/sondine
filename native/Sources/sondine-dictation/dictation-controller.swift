import AppKit
import Carbon.HIToolbox
import SondineDictation
import SondineNotch

/// A diagnostic for main's log: a category, never words or text.
func warn(_ category: String) {
    FileHandle.standardError.write(Data("sondine-dictation: \(category)\n".utf8))
}

/// The key, the paste, the sounds and the capsule (ADR 056). At rest it
/// waits on its hot key or its tap, stdin and two distributed
/// notifications: no timer, no polling.
@MainActor
final class DictationController {
    private let hotKeys = HotKeys()
    private let soloTap = SoloKeyTap()
    private let indicator = Indicator()
    private let keys = PasteKeys()
    private lazy var paster = DictationPaster(pasteboard: GeneralPasteboard(), environment: keys)

    private var config: DictationConfig?
    private var gesture: DictationGesture?
    private var status: ShortcutStatus?
    /// How the « Recoller » chord went; nil when there is none.
    private var pasteLastStatus: PasteLastStatus?
    /// The latest dictation's id; main's lines for an older one are ignored.
    private var current: String?
    /// The current dictation heard speech, as core says: a click then no longer cancels a long hold.
    private var speechHeard = false
    private var permissions: DictationPermissions?
    /// While one key alone is down: what had been typed and clicked at its press, and whether anything else came.
    private var press: (keyDowns: UInt32, clicks: UInt32, posted: Int, dirty: Bool)?
    private var wake: DispatchWorkItem?
    private var observers: [NSObjectProtocol] = []

    init() {
        hotKeys.onKey = { [weak self] key, pressed in self?.hotKey(key, pressed: pressed) }
        soloTap.onChange = { [weak self] change in self?.soloKey(change) }
        let center = DistributedNotificationCenter.default()
        observers = [
            // Some input methods drop hot keys when the layout changes: they are taken again.
            center.addObserver(
                forName: Notification.Name(kTISNotifySelectedKeyboardInputSourceChanged as String),
                object: nil, queue: .main
            ) { [weak self] _ in MainActor.assumeIsolated { self?.layoutChanged() } },
            // Accessibility granted or removed for some app: macOS updates its answer a moment later.
            center.addObserver(forName: Notification.Name("com.apple.accessibility.api"), object: nil, queue: .main) { [weak self] _ in
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
                    MainActor.assumeIsolated { self?.permissionsMayHaveChanged() }
                }
            },
        ]
    }

    func begin() {
        let notch = NSScreen.screens.contains { screen in
            NotchGeometry(
                screenFrame: screen.frame,
                topLeftArea: screen.auxiliaryTopLeftArea,
                topRightArea: screen.auxiliaryTopRightArea,
                topInset: screen.safeAreaInsets.top
            ) != nil
        }
        send(.ready(notch: notch))
    }

    func receive(_ line: Data) {
        let command: DictationCommand
        do {
            command = try DictationCommand.decode(line: line)
        } catch {
            warn("bad-command")
            return
        }
        switch command {
        case let .config(config): apply(config)
        case let .indicator(indicator): show(indicator)
        case let .flash(id, label, tone):
            guard id == current else { return }
            endRecording()
            indicator.flash(label, tone: tone)
        case let .deliver(id, text, output): deliver(id: id, text: text, output: output)
        case .checkPermissions: permissionsMayHaveChanged(always: true)
        case let .requestPermission(which):
            Permissions.request(which)
            permissionsMayHaveChanged(always: true)
        }
    }

    /// Main is gone: everything is given back, and the helper exits once the user's clipboard is back.
    func end() {
        wake?.cancel()
        hotKeys.close()
        soloTap.stop()
        indicator.close()
        for observer in observers { DistributedNotificationCenter.default().removeObserver(observer) }
        observers = []
        if keys.pending == 0 { exit(0) }
        keys.onSettled = { exit(0) }
    }

    // MARK: The shortcut

    private func apply(_ next: DictationConfig) {
        let previous = config
        config = next
        let trigger: DictationGesture.Trigger = if case .key = next.shortcut { .key } else { .chord }
        if previous?.shortcut != next.shortcut || status != .ok {
            // The « Recoller » chord may hold the dictation's new chord: it lets go first.
            hotKeys.unregister(.pasteLast)
            install(next.shortcut)
        }
        installPasteLast(next)
        sayShortcut()
        if gesture?.mode != next.mode || gesture?.trigger != trigger || previous?.shortcut != next.shortcut {
            gesture = gesture?.carried(into: next.mode, trigger: trigger) ?? DictationGesture(mode: next.mode, trigger: trigger)
            press = nil
            wake?.cancel()
        }
    }

    /// Takes the shortcut, and gives back the previous one.
    private func install(_ shortcut: DictationShortcut) {
        switch shortcut {
        case let .chord(code, modifiers):
            soloTap.stop()
            status = hotKeys.register(.dictation, code: code, modifiers: HotKeys.carbonModifiers(modifiers))
        case let .key(key):
            hotKeys.unregister(.dictation)
            status = Permissions.canListen ? (soloTap.start(key) ? .ok : .needsPermission) : .needsPermission
        }
    }

    /// Takes the « Recoller » chord, or gives it back when there is none. The
    /// dictation's own chord is `taken`.
    private func installPasteLast(_ config: DictationConfig) {
        guard let chord = config.pasteLast else {
            hotKeys.unregister(.pasteLast)
            pasteLastStatus = nil
            return
        }
        if config.shortcut == .chord(keyCode: chord.keyCode, modifiers: chord.modifiers) {
            hotKeys.unregister(.pasteLast)
            pasteLastStatus = .taken
            return
        }
        pasteLastStatus = switch hotKeys.register(.pasteLast, code: chord.keyCode, modifiers: HotKeys.carbonModifiers(chord.modifiers)) {
        case .ok: .ok
        case .taken: .taken
        case .refused, .needsPermission: .refused
        }
    }

    private func sayShortcut() {
        send(.shortcut(status ?? .refused, pasteLast: pasteLastStatus))
    }

    private func layoutChanged() {
        // A held chord would lose its release: it is taken again at rest only.
        guard gesture?.recording != true else { return }
        hotKeys.renew()
    }

    private func hotKey(_ key: HotKeys.Key, pressed: Bool) {
        let now = ProcessInfo.processInfo.systemUptime
        switch key {
        case .dictation:
            guard var gesture else { return }
            let action = pressed ? gesture.press(at: now).action : gesture.release(at: now)
            self.gesture = gesture
            act(action)
        case .escape:
            guard pressed, var gesture else { return }
            let action = gesture.escape()
            self.gesture = gesture
            act(action)
        case .pasteLast:
            // The press only: main delivers the last text again.
            if pressed { send(.pasteLast) }
        }
    }

    private func soloKey(_ change: SoloKeyTracker.Change) {
        guard var gesture else { return }
        let now = ProcessInfo.processInfo.systemUptime
        switch change {
        case let .down(alone):
            press = (Self.keyDowns(), Self.clicks(), keys.posted, !alone)
            let (action, wakeAt) = gesture.press(at: now, clean: alone)
            self.gesture = gesture
            act(action)
            if let wakeAt { schedule(at: wakeAt) }
        case .other:
            press?.dirty = true
        case .up:
            wake?.cancel()
            let action = gesture.release(
                at: now, clean: pressClean(), onlyClicks: pressOnlyClicked(), speechHeard: speechHeard
            )
            self.gesture = gesture
            press = nil
            act(action)
        }
    }

    /// Nothing typed or clicked since the key went down, nor another modifier moved.
    private func pressClean() -> Bool {
        guard let press, !press.dirty, Self.clicks() == press.clicks else { return false }
        // A paste of ours types too: then only the clicks and the modifiers tell.
        return keys.posted != press.posted || Self.keyDowns() == press.keyDowns
    }

    /// Spoiled by clicks alone: no key typed, no other modifier moved since the key went down.
    private func pressOnlyClicked() -> Bool {
        guard let press, !press.dirty, Self.clicks() != press.clicks else { return false }
        return keys.posted != press.posted || Self.keyDowns() == press.keyDowns
    }

    /// How many keys the session has seen go down: read twice, compared. No keystroke is seen.
    private static func keyDowns() -> UInt32 {
        CGEventSource.counterForEventType(.combinedSessionState, eventType: .keyDown)
    }

    /// How many clicks the session has seen.
    private static func clicks() -> UInt32 {
        [CGEventType.leftMouseDown, .rightMouseDown, .otherMouseDown].reduce(UInt32(0)) {
            $0 &+ CGEventSource.counterForEventType(.combinedSessionState, eventType: $1)
        }
    }

    /// One one-shot timer, only while one key alone is held.
    private func schedule(at time: TimeInterval) {
        wake?.cancel()
        let item = DispatchWorkItem { [weak self] in
            MainActor.assumeIsolated { self?.tick() }
        }
        wake = item
        let delay = max(0, time - ProcessInfo.processInfo.systemUptime)
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: item)
    }

    private func tick() {
        guard var gesture else { return }
        let action = gesture.tick(at: ProcessInfo.processInfo.systemUptime, clean: pressClean())
        self.gesture = gesture
        act(action)
    }

    private func act(_ action: DictationGesture.Action?) {
        guard let action else { return }
        switch action {
        case .start:
            let id = newDictationId()
            current = id
            speechHeard = false
            send(.start(id: id))
            play("Tink")
            indicator.record()
        case .stop:
            guard let current else { return }
            send(.stop(id: current))
            play("Pop")
            indicator.transcribe()
        case let .cancel(reason):
            guard let current else { return }
            send(.cancel(id: current, reason: reason))
            // A tap is nothing: no sound for it.
            if reason != .short { play("Funk") }
            indicator.hide()
        }
        syncEscape()
    }

    /// ⎋ is taken only while recording.
    private func syncEscape() {
        if gesture?.recording == true {
            if !hotKeys.isRegistered(.escape) {
                _ = hotKeys.register(.escape, code: kVK_Escape, modifiers: 0)
            }
        } else {
            hotKeys.unregister(.escape)
        }
    }

    /// Main ended the recording (no microphone, too long): no `stop` back.
    private func endRecording() {
        guard var gesture, gesture.recording else { return }
        gesture.end()
        self.gesture = gesture
        syncEscape()
    }

    // MARK: The capsule and the text

    private func show(_ update: DictationIndicator) {
        guard update.id == current else { return }
        switch update.phase {
        case .recording:
            guard gesture?.recording == true else { return }
            speechHeard = speechHeard || update.speechHeard
            indicator.record(level: update.level ?? 0, text: update.text)
        case .transcribing:
            endRecording()
            indicator.transcribe()
        case .hidden:
            endRecording()
            indicator.hide()
        }
    }

    private func deliver(id: String, text: String, output: DeliveryOutput) {
        let outcome = paster.deliver(text, output: output)
        send(.delivered(id: id, outcome: outcome, app: NSWorkspace.shared.frontmostApplication?.bundleIdentifier))
        // A dictation begun since keeps the capsule.
        guard id == current, gesture?.recording != true else { return }
        switch outcome {
        case .pasted: indicator.hide()
        case .copied, .notAllowed: flash(\.copied, tone: .info)
        case .secureInput: flash(\.secureInput, tone: .info)
        case .failed: flash(\.error, tone: .error)
        }
    }

    private func flash(_ label: KeyPath<DictationLabels, String>, tone: FlashTone) {
        guard let labels = config?.labels else {
            indicator.hide()
            return
        }
        indicator.flash(labels[keyPath: label], tone: tone)
    }

    private func play(_ name: String) {
        guard config?.sounds == true, let sound = NSSound(named: NSSound.Name(name)) else { return }
        sound.stop()
        sound.play()
    }

    // MARK: Permissions

    /// Says the permissions when asked or when they changed, and takes one key
    /// alone once Input Monitoring lets it.
    private func permissionsMayHaveChanged(always: Bool = false) {
        let now = Permissions.current()
        if always || now != permissions { send(.permissions(now)) }
        permissions = now
        if status == .needsPermission, let shortcut = config?.shortcut, Permissions.canListen {
            install(shortcut)
            sayShortcut()
        }
    }

    private func send(_ event: DictationEvent) {
        do {
            try FileHandle.standardOutput.write(contentsOf: event.encodedLine())
        } catch {
            // Main is gone.
            exit(0)
        }
    }
}
