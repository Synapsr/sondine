import AppKit
import Carbon.HIToolbox
import SondineDictation
import SondineNotch

/// A diagnostic for main's log: a category, never words or text.
func warn(_ category: String) {
    FileHandle.standardError.write(Data("sondine-dictation: \(category)\n".utf8))
}

/// The key, the paste, the sounds and the capsule (ADR 056). At rest it
/// waits on its hot key or its tap, stdin, two distributed notifications and
/// the wake of the Mac: no timer, no polling.
@MainActor
final class DictationController {
    private let hotKeys = HotKeys()
    private let soloTap = SoloKeyTap()
    private let escapeTap = EscapeTap()
    private let indicator = Indicator()
    private let keys = PasteKeys()
    private let sounds = FeedbackSounds()
    private lazy var paster = DictationPaster(pasteboard: GeneralPasteboard(), environment: keys)

    private var config: DictationConfig?
    private var gesture: DictationGesture?
    /// Each shortcut's, in the config's order.
    private var statuses: [ShortcutStatus] = []
    /// The chord whose press is being watched: another chord's release is not its.
    private var chordHold = ChordHold()
    /// How the « Recoller » chord went; nil when there is none.
    private var pasteLastStatus: PasteLastStatus?
    /// The latest dictation's id; main's lines for an older one are ignored.
    private var current: String?
    private var permissions: DictationPermissions?
    /// While one key alone is down: what had been typed and clicked at its press, and whether anything else came.
    private var press: PressMarks?
    /// When that key went down: how long a press that started nothing was held.
    private var pressedAt: TimeInterval?
    /// Which key alone it is: a click spoils ⌥ or ⌘ before the threshold, not Fn.
    private var pressKey: SoloKey?
    private var wake: DispatchSourceTimer?
    /// Fn answers at its press: its sound and capsule before the threshold, taken back if spoiled.
    private var early = EarlyAnswer()
    /// Its checks every 10 ms, only while Fn is held and under its threshold.
    private var earlyTimer: DispatchSourceTimer?
    /// ⎋ held while recording: cancels once held the time chosen.
    private var escapeHold = EscapeHold()
    /// Its end, only while ⎋ is held during a recording.
    private var escapeTimer: DispatchSourceTimer?
    /// Without a tap, ⎋ is a Carbon hot key: down since its press, until its release.
    private var carbonEscapeHeld = false
    /// While the tap stays only for a held ⎋ (a recording over): its real state, read every half second.
    private var releaseCheck: DispatchSourceTimer?
    private var observers: [NSObjectProtocol] = []
    private var workspaceObservers: [NSObjectProtocol] = []

    init() {
        hotKeys.onKey = { [weak self] key, pressed in self?.hotKey(key, pressed: pressed) }
        soloTap.onChange = { [weak self] change in self?.soloKey(change) }
        soloTap.onRunning = { [weak self] running in self?.tapRunning(running) }
        escapeTap.onKey = { [weak self] down in self?.escapeKey(down: down) }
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
        // macOS may turn the key's tap off across a sleep or a session switch, and say nothing.
        let workspace = NSWorkspace.shared.notificationCenter
        workspaceObservers = [
            NSWorkspace.didWakeNotification, NSWorkspace.screensDidWakeNotification,
            NSWorkspace.sessionDidBecomeActiveNotification,
        ].map { name in
            workspace.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.soloTap.refresh() }
            }
        }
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
        escapeTimer?.cancel()
        releaseCheck?.cancel()
        hotKeys.close()
        soloTap.stop()
        escapeTap.stop()
        sounds.close()
        indicator.close()
        for observer in observers { DistributedNotificationCenter.default().removeObserver(observer) }
        observers = []
        for observer in workspaceObservers { NSWorkspace.shared.notificationCenter.removeObserver(observer) }
        workspaceObservers = []
        if keys.pending == 0 { exit(0) }
        keys.onSettled = { exit(0) }
    }

    // MARK: The shortcut

    private func apply(_ next: DictationConfig) {
        let previous = config
        config = next
        if previous?.shortcuts != next.shortcuts || statuses.contains(where: { $0 != .ok }) {
            // The « Recoller » chord may hold one of the dictation's new chords: it lets go first.
            hotKeys.unregister(.pasteLast)
            install(next.shortcuts)
        }
        installPasteLast(next)
        sayShortcut()
        if gesture?.mode != next.mode || previous?.shortcuts != next.shortcuts {
            let trigger: DictationGesture.Trigger = if case .key = next.shortcuts.first { .key } else { .chord }
            gesture = gesture?.carried(into: next.mode, trigger: trigger) ?? DictationGesture(mode: next.mode, trigger: trigger)
            press = nil
            pressKey = nil
            chordHold = ChordHold()
            takeBackEarly()
            wake?.cancel()
        }
    }

    /// Takes the shortcuts, and gives back the previous ones: each chord a
    /// Carbon hot key, every key alone through one tap.
    private func install(_ shortcuts: [DictationShortcut]) {
        for index in 0..<DictationLimits.shortcutsMax { hotKeys.unregister(.dictation(index)) }
        let keys = shortcuts.compactMap { shortcut -> SoloKey? in
            if case let .key(key) = shortcut { key } else { nil }
        }
        let listening: ShortcutStatus
        if keys.isEmpty {
            soloTap.stop()
            listening = .ok
        } else {
            listening = Permissions.canListen && soloTap.start(keys) ? .ok : .needsPermission
        }
        statuses = shortcuts.enumerated().map { index, shortcut in
            switch shortcut {
            case let .chord(code, modifiers):
                hotKeys.register(.dictation(index), code: code, modifiers: HotKeys.carbonModifiers(modifiers))
            case .key:
                listening
            }
        }
    }

    /// The keys' tap was lost after a wake and could not be made again, or is
    /// back: their statuses say so.
    private func tapRunning(_ running: Bool) {
        guard let shortcuts = config?.shortcuts else { return }
        statuses = TapRepair.statuses(statuses, of: shortcuts, tapRunning: running)
        sayShortcut()
    }

    /// Takes the « Recoller » chord, or gives it back when there is none. One
    /// of the dictation's own chords is `taken`.
    private func installPasteLast(_ config: DictationConfig) {
        guard let chord = config.pasteLast else {
            hotKeys.unregister(.pasteLast)
            pasteLastStatus = nil
            return
        }
        if config.shortcuts.contains(.chord(keyCode: chord.keyCode, modifiers: chord.modifiers)) {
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
        send(.shortcut(statuses.isEmpty ? [.refused] : statuses, pasteLast: pasteLastStatus))
    }

    private func layoutChanged() {
        // A held chord would lose its release: it is taken again at rest only.
        guard gesture?.recording != true else { return }
        hotKeys.renew()
    }

    private func hotKey(_ key: HotKeys.Key, pressed: Bool) {
        let now = ProcessInfo.processInfo.systemUptime
        switch key {
        case let .dictation(index):
            // One chord at a time: another one's press or release is not this press's.
            let taking = gesture?.taking(.chord)
            if pressed {
                guard chordHold.press(index, taken: taking != nil), var gesture = taking else { return }
                let action = gesture.press(at: now).action
                self.gesture = gesture
                act(action)
            } else {
                guard chordHold.release(index, taken: taking != nil), var gesture = taking else { return }
                let action = gesture.release(at: now)
                self.gesture = gesture
                act(action)
            }
        case .escape:
            // Without a tap, ⎋ is a Carbon hot key: the app never gets it, but held it still cancels.
            carbonEscapeHeld = pressed
            escapeKey(down: pressed)
        case .pasteLast:
            // The press only: main delivers the last text again.
            if pressed { send(.pasteLast) }
        }
    }

    private func soloKey(_ change: SoloKeyTracker.Change) {
        // A chord's press under way: the keys alone wait (one dictation at a time).
        guard var gesture = gesture?.taking(.key) else { return }
        let now = ProcessInfo.processInfo.systemUptime
        switch change {
        case let .down(alone):
            // The output wakes during the wait, so the start sound is out at once.
            if alone, config?.sounds == true { sounds.warm() }
            press = PressMarks(
                keyDowns: Self.keyDowns(), clicks: Self.clicks(), posted: keys.posted, escapes: escapeTap.filter.escapes, dirty: !alone
            )
            pressedAt = now
            pressKey = soloTap.held
            let (action, wakeAt) = gesture.press(at: now, clean: alone)
            self.gesture = gesture
            act(action)
            if let wakeAt { schedule(at: wakeAt) }
            // Fn answers at once (Hex's way); the other keys alone wait for their threshold.
            if case .pending = gesture.state, let key = soloTap.held, EarlyAnswer.applies(to: key) {
                scheduleEarly(at: early.press(at: now))
            }
        case .other:
            press?.dirty = true
            checkEarly()
        case .gap:
            // Unseen for a while: not clean enough to start, but a recording under way goes on.
            if !gesture.recording { press?.dirty = true }
            checkEarly()
        case .up:
            wake?.cancel()
            earlyTimer?.cancel()
            let startable = pressStartable()
            // Held past the threshold, its timer not yet fired (the main thread was busy): it started.
            let started = gesture.tick(at: now, clean: startable)
            self.gesture = gesture
            act(started, soundOut: started == .start && early.started())
            let before = gesture.state
            // Something else came with the key: the helper's ear says whether anything was said.
            let spoiled = !pressClean()
            // A hold ends whatever came; a lock, a tap's start or its end are judged as a start
            // is: a click does not spoil Fn, it spoils ⌥ or ⌘.
            let clean = startable
            let action = gesture.release(at: now, clean: clean)
            self.gesture = gesture
            // Nothing started, no sound: said, so the misses can be counted.
            if action == nil, let pressedAt, let miss = PressMiss.of(state: before, clean: clean, heldFor: now - pressedAt) {
                warn(miss.rawValue)
            }
            press = nil
            pressedAt = nil
            pressKey = nil
            // Fn's early answer for a press that started nothing: taken back.
            if started == nil, early.ended() == .retract { retract() }
            act(action, spoiled: spoiled)
        }
    }

    /// Nothing typed or clicked since the key went down, nor another modifier moved.
    private func pressClean() -> Bool {
        press?.clean(keyDowns: Self.keyDowns(), clicks: Self.clicks(), posted: keys.posted, escapes: escapeTap.filter.escapes) ?? false
    }

    /// Clean as this key's press is judged (to start, lock, or end in tap mode): a click does
    /// not spoil Fn, which is not how one clicks.
    private func pressStartable() -> Bool {
        press?.clean(keyDowns: Self.keyDowns(), clicks: Self.clicks(), posted: keys.posted, escapes: escapeTap.filter.escapes, for: pressKey) ?? false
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

    /// One one-shot timer, only while one key alone is held: strict, so macOS
    /// does not coalesce it (`asyncAfter` came 14 ms late, median).
    private func schedule(at time: TimeInterval) {
        wake?.cancel()
        let timer = DispatchSource.makeTimerSource(flags: .strict, queue: .main)
        let delay = max(0, time - ProcessInfo.processInfo.systemUptime)
        timer.schedule(deadline: .now() + delay, leeway: .nanoseconds(0))
        timer.setEventHandler { [weak self] in
            MainActor.assumeIsolated {
                self?.wake?.cancel()
                self?.wake = nil
                self?.tick()
            }
        }
        wake = timer
        timer.resume()
    }

    private func tick() {
        guard var gesture else { return }
        earlyTimer?.cancel()
        let action = gesture.tick(at: ProcessInfo.processInfo.systemUptime, clean: pressStartable())
        self.gesture = gesture
        if action == .start {
            act(action, soundOut: early.started())
        } else if case .spoiled = gesture.state, early.ended() == .retract {
            // Spoiled by the threshold: Fn's early answer taken back.
            retract()
        }
    }

    // MARK: Fn's early answer

    /// The next check of Fn's press, until its threshold: strict, like the threshold's.
    private func scheduleEarly(at time: TimeInterval) {
        earlyTimer?.cancel()
        let timer = DispatchSource.makeTimerSource(flags: .strict, queue: .main)
        timer.schedule(deadline: .now() + max(0, time - ProcessInfo.processInfo.systemUptime), leeway: .nanoseconds(0))
        timer.setEventHandler { [weak self] in
            MainActor.assumeIsolated { self?.checkEarly() }
        }
        earlyTimer = timer
        timer.resume()
    }

    private func checkEarly() {
        earlyTimer?.cancel()
        earlyTimer = nil
        let (step, next) = early.check(at: ProcessInfo.processInfo.systemUptime, clean: pressStartable())
        switch step {
        case .show:
            if config?.sounds == true { sounds.play(.start) }
            indicator.record()
        case .retract:
            retract()
        case nil:
            break
        }
        if let next { scheduleEarly(at: next) }
    }

    /// The early sound fades and the capsule goes: nothing was sent, nothing is kept, no « Funk ».
    private func retract() {
        sounds.fade(.start)
        if gesture?.recording != true { indicator.hide() }
    }

    /// The shortcut changed under a press: its early answer goes too.
    private func takeBackEarly() {
        earlyTimer?.cancel()
        earlyTimer = nil
        if early.ended() == .retract { retract() }
    }

    /// `soundOut`: Fn's early answer already played the start sound. `spoiled`:
    /// another key or a click came with the key alone, said with its stop.
    private func act(_ action: DictationGesture.Action?, soundOut: Bool = false, spoiled: Bool = false) {
        // Back at rest: the sounds' output closes a little later, once the last sound is out.
        defer { if gesture?.active != true { sounds.rest() } }
        guard let action else { return }
        switch action {
        case .start:
            let id = newDictationId()
            current = id
            // Where it is said: core pastes it with the one before only in the same app.
            send(.start(id: id, app: NSWorkspace.shared.frontmostApplication?.bundleIdentifier))
            if !soundOut { play(.start) }
            indicator.record()
        case .stop:
            guard let current else { return }
            send(.stop(id: current, spoiled: spoiled))
            play(.stop)
            indicator.transcribe()
        case let .cancel(reason):
            guard let current else { return }
            send(.cancel(id: current, reason: reason))
            // A tap is nothing: no sound for it.
            if reason != .short { play(.cancel) }
            indicator.hide()
        }
        syncEscape()
    }

    /// ⎋ is watched only while recording, and while the ⎋ that cancelled is
    /// still down, so its repeats never reach the app: by a tap that lets it
    /// through, or, without one, a Carbon hot key that takes it.
    private func syncEscape() {
        let recording = gesture?.recording == true
        if !recording {
            escapeHold.reset()
            escapeTimer?.cancel()
            escapeTimer = nil
            indicator.releaseEscape()
        }
        if recording || escapeTap.held || carbonEscapeHeld {
            if escapeTap.start() {
                hotKeys.unregister(.escape)
                carbonEscapeHeld = false
            } else if !hotKeys.isRegistered(.escape) {
                // Kept until the held ⎋ comes up, so its repeats never reach the app after a cancel.
                _ = hotKeys.register(.escape, code: kVK_Escape, modifiers: 0)
            }
        } else {
            escapeTap.stop()
            hotKeys.unregister(.escape)
        }
        checkRelease(!recording && escapeTap.held)
    }

    /// While the tap stays only for a held ⎋, its real state is read every half
    /// second: a release the tap missed never leaves ⎋ held back at rest.
    private func checkRelease(_ on: Bool) {
        guard on else {
            releaseCheck?.cancel()
            releaseCheck = nil
            return
        }
        guard releaseCheck == nil else { return }
        let timer = DispatchSource.makeTimerSource(queue: .main)
        timer.schedule(deadline: .now() + 0.5, repeating: 0.5, leeway: .milliseconds(100))
        timer.setEventHandler { [weak self] in
            MainActor.assumeIsolated { self?.escapeTap.reconcile() }
        }
        releaseCheck = timer
        timer.resume()
    }

    /// ⎋ went down or up: a hold begins, or is let go before its end.
    private func escapeKey(down: Bool) {
        let hold = config?.escapeHold ?? EscapeHold.defaultHold
        let now = ProcessInfo.processInfo.systemUptime
        if down {
            guard let end = escapeHold.down(at: now, recording: gesture?.recording == true, hold: hold) else { return }
            indicator.holdEscape(for: hold)
            scheduleEscape(at: end)
        } else {
            escapeTimer?.cancel()
            escapeTimer = nil
            if escapeHold.up() { indicator.releaseEscape() }
            // The ⎋ that cancelled is up: the tap goes.
            syncEscape()
        }
    }

    /// The hold's end: strict, like the threshold's.
    private func scheduleEscape(at time: TimeInterval) {
        escapeTimer?.cancel()
        let timer = DispatchSource.makeTimerSource(flags: .strict, queue: .main)
        timer.schedule(deadline: .now() + max(0, time - ProcessInfo.processInfo.systemUptime), leeway: .nanoseconds(0))
        timer.setEventHandler { [weak self] in
            MainActor.assumeIsolated { self?.escapeHeld() }
        }
        escapeTimer = timer
        timer.resume()
    }

    private func escapeHeld() {
        escapeTimer?.cancel()
        escapeTimer = nil
        // Let go while the tap was off: no cancel (the missed release is said now).
        if escapeTap.running {
            escapeTap.reconcile()
            guard escapeTap.held else { return }
        }
        let hold = config?.escapeHold ?? EscapeHold.defaultHold
        guard escapeHold.tick(at: ProcessInfo.processInfo.systemUptime, hold: hold), var gesture else { return }
        let action = gesture.escape()
        self.gesture = gesture
        act(action)
    }

    /// Main ended the recording (no microphone, too long): no `stop` back.
    private func endRecording() {
        guard var gesture, gesture.recording else { return }
        gesture.end()
        self.gesture = gesture
        syncEscape()
        sounds.rest()
    }

    // MARK: The capsule and the text

    private func show(_ update: DictationIndicator) {
        guard update.id == current else { return }
        switch update.phase {
        case .recording:
            guard gesture?.recording == true else { return }
            indicator.record(level: update.level ?? 0, text: update.text)
        case .transcribing:
            endRecording()
            indicator.transcribe()
        case .cleaning:
            // « Nettoyage », its word from main, then the dots (ADR 064).
            endRecording()
            indicator.transcribe(label: update.text)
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

    private func play(_ sound: FeedbackSounds.Sound) {
        guard config?.sounds == true else { return }
        sounds.play(sound)
    }

    // MARK: Permissions

    /// Says the permissions when asked or when they changed, and takes one key
    /// alone once Input Monitoring lets it.
    private func permissionsMayHaveChanged(always: Bool = false) {
        let now = Permissions.current()
        if always || now != permissions { send(.permissions(now)) }
        permissions = now
        if statuses.contains(.needsPermission), let shortcuts = config?.shortcuts, Permissions.canListen {
            install(shortcuts)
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
