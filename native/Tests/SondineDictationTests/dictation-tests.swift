import CoreGraphics
import Foundation
import SondineDictation
import Testing

private let fixtures = URL(filePath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .appending(path: "packages/protocol/fixtures")

private func lines(_ path: String) throws -> [String] {
    try String(contentsOf: fixtures.appending(path: path), encoding: .utf8)
        .split(separator: "\n")
        .map(String.init)
        .filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
}

private func object(_ line: some DataProtocol) throws -> NSDictionary {
    try #require(try JSONSerialization.jsonObject(with: Data(line)) as? NSDictionary)
}

private let id = "3f1c2b9e-8d7a-4e6f-9a1b-2c3d4e5f6a7b"

/// Golden fixtures shared with `packages/protocol` (dictation-messages.ts).
@Suite(.enabled(if: FileManager.default.fileExists(atPath: fixtures.appending(path: "dictation-commands.jsonl").path(percentEncoded: false))))
struct DictationMessageTests {
    @Test func mainsCommandsDecode() throws {
        let commands = try lines("dictation-commands.jsonl").map { try DictationCommand.decode(line: Data($0.utf8)) }
        #expect(commands.count == 18)
        let labels = DictationLabels(copied: "Copié", secureInput: "Champ protégé", error: "Erreur")
        #expect(commands[0] == .config(DictationConfig(
            shortcuts: [.chord(keyCode: 49, modifiers: [.control, .option])], mode: .holdOrDoubleTap,
            pasteLast: DictationChord(keyCode: 9, modifiers: [.control, .option]), sounds: true, labels: labels)))
        guard case let .config(fn) = commands[1] else { Issue.record("not a config"); return }
        #expect(fn.shortcuts == [.key(.fn)])
        #expect(fn.mode == .tap)
        #expect(fn.pasteLast == nil)
        #expect(!fn.sounds)
        #expect(fn.escapeHold == 0.5)
        #expect(commands[2] == .config(DictationConfig(
            shortcuts: [.key(.fn), .key(.rightOption), .chord(keyCode: 49, modifiers: [.control, .option])],
            mode: .holdOrDoubleTap, pasteLast: nil, sounds: true, labels: labels)))
        #expect(commands[3] == .config(DictationConfig(
            shortcuts: [.chord(keyCode: 105, modifiers: [])], mode: .hold, pasteLast: nil, sounds: true, escapeHold: 3,
            labels: labels)))
        #expect(commands[4] == .config(DictationConfig(
            shortcuts: [.chord(keyCode: 49, modifiers: [.control, .option])], mode: .doubleTap,
            pasteLast: DictationChord(keyCode: 105, modifiers: []), sounds: true, escapeHold: 2, labels: labels)))
        guard case let .indicator(level) = commands[5] else { Issue.record("not an indicator"); return }
        #expect(level.id == id && level.phase == .recording && level.level == 0.42 && level.text == nil)
        guard case let .indicator(words) = commands[6] else { Issue.record("not an indicator"); return }
        #expect(words.level == 0)
        #expect(words.text?.hasPrefix("Bonjour") == true)
        guard case let .indicator(transcribing) = commands[7] else { Issue.record("not an indicator"); return }
        #expect(transcribing.phase == .transcribing && transcribing.level == nil)
        guard case let .indicator(hidden) = commands[8] else { Issue.record("not an indicator"); return }
        #expect(hidden.phase == .hidden)
        #expect(commands[9] == .flash(id: id, label: "Rien entendu", tone: .info))
        #expect(commands[10] == .flash(id: id, label: "Aucun micro", tone: .error))
        #expect(commands[11] == .deliver(id: id, text: "Bonjour, je voulais te dire que la réunion est décalée à jeudi.", output: .paste))
        #expect(commands[12] == .deliver(id: "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d", text: "Ship it 🚢", output: .copy))
        #expect(commands[13] == .checkPermissions)
        #expect(commands[14] == .requestPermission(.accessibility))
        #expect(commands[15] == .requestPermission(.postEvents))
        #expect(commands[16] == .requestPermission(.listenEvents))
        guard case let .indicator(cleaning) = commands[17] else { Issue.record("not an indicator"); return }
        #expect(cleaning.phase == .cleaning && cleaning.text == "Nettoyage" && cleaning.level == nil)
    }

    @Test func invalidCommandsAreRejected() throws {
        let lines = try lines("invalid/dictation-commands.jsonl")
        #expect(!lines.isEmpty)
        for line in lines {
            #expect(throws: DictationMessageError.self, "accepted \(line)") { try DictationCommand.decode(line: Data(line.utf8)) }
        }
    }

    @Test func eventsReencodeToTheSameJson() throws {
        let lines = try lines("dictation-events.jsonl")
        var types: Set<String> = []
        for line in lines {
            let encoded = try DictationEvent.decode(line: Data(line.utf8)).encodedLine()
            #expect(encoded.last == 0x0A)
            #expect(try object(encoded.dropLast()) == object(Data(line.utf8)))
            types.insert(try #require(try object(Data(line.utf8))["type"] as? String))
        }
        #expect(types == ["ready", "shortcut", "paste-last", "start", "stop", "cancel", "delivered", "permissions"])
    }

    @Test func invalidEventsAreRejected() throws {
        let lines = try lines("invalid/dictation-events.jsonl")
        #expect(!lines.isEmpty)
        for line in lines {
            #expect(throws: DictationMessageError.self, "accepted \(line)") { try DictationEvent.decode(line: Data(line.utf8)) }
        }
    }

    @Test func anAppTheWireWouldRefuseIsSentAsNull() throws {
        let odd = DictationEvent.delivered(id: id, outcome: .pasted, app: "com.example app")
        #expect(try object(odd.encodedLine().dropLast())["app"] is NSNull)
        // The app at the press, which core joins two dictations by, likewise.
        let start = DictationEvent.start(id: id, app: "com.example app")
        #expect(try object(start.encodedLine().dropLast())["app"] is NSNull)
        let notes = DictationEvent.start(id: id, app: "com.apple.Notes")
        #expect(try DictationEvent.decode(line: notes.encodedLine().dropLast()) == notes)
        #expect(DictationEvent.bundleId("com.apple.Notes") == "com.apple.Notes")
    }

    @Test func theShortcutSaysTheRecollerChord() throws {
        let none = DictationEvent.shortcut([.ok], pasteLast: nil)
        #expect(try object(none.encodedLine().dropLast())["pasteLast"] is NSNull)
        let taken = DictationEvent.shortcut([.ok, .needsPermission], pasteLast: .taken)
        #expect(try DictationEvent.decode(line: taken.encodedLine().dropLast()) == taken)
        #expect(try object(DictationEvent.pasteLast.encodedLine().dropLast()) == ["type": "paste-last"])
    }

    @Test func idsAreLowercaseUuids() throws {
        let made = newDictationId()
        #expect(try DictationEvent.decode(line: DictationEvent.start(id: made, app: nil).encodedLine().dropLast()) == .start(id: made, app: nil))
    }

    @Test func aTextAsLongAsTheWireAllowsFitsOneLine() throws {
        let text = String(repeating: "é\"", count: DictationLimits.textMax / 2)
        let line = try JSONSerialization.data(withJSONObject: ["type": "deliver", "id": id, "text": text, "output": "paste"])
        #expect(line.count <= DictationLimits.lineMax)
        #expect(try DictationCommand.decode(line: line) == .deliver(id: id, text: text, output: .paste))
        let tooLong = try JSONSerialization.data(withJSONObject: ["type": "deliver", "id": id, "text": text + "x", "output": "paste"])
        #expect(throws: DictationMessageError.self) { try DictationCommand.decode(line: tooLong) }
    }
}

struct DictationGestureTests {
    @Test func aChordHeldDictatesUntilItsRelease() {
        var gesture = DictationGesture(mode: .holdOrDoubleTap, trigger: .chord)
        #expect(gesture.press(at: 10).action == .start)
        #expect(gesture.recording)
        // A repeat of the press changes nothing.
        #expect(gesture.press(at: 10.2).action == nil)
        #expect(gesture.release(at: 12) == .stop)
        #expect(!gesture.recording)
    }

    @Test func aPressUnder300MsIsNothing() {
        var gesture = DictationGesture(mode: .holdOrDoubleTap, trigger: .chord)
        #expect(gesture.press(at: 10).action == .start)
        #expect(gesture.release(at: 10.29) == .cancel(.short))
        #expect(gesture.state == .idle(lastTap: 10.29))
        // Long after the tap, a press is a new hold.
        #expect(gesture.press(at: 11).action == .start)
        #expect(gesture.release(at: 11.3) == .stop)
    }

    @Test func aDoubleTapLocksAndTheNextPressEnds() {
        var gesture = DictationGesture(mode: .holdOrDoubleTap, trigger: .chord)
        _ = gesture.press(at: 10)
        #expect(gesture.release(at: 10.1) == .cancel(.short))
        #expect(gesture.press(at: 10.35).action == .start)
        #expect(gesture.release(at: 10.4) == nil)
        #expect(gesture.recording)
        #expect(gesture.press(at: 15).action == .stop)
        #expect(gesture.release(at: 15.1) == nil)
        #expect(!gesture.recording)
    }

    @Test func aSecondPressPast300MsDoesNotLock() {
        var gesture = DictationGesture(mode: .holdOrDoubleTap, trigger: .chord)
        _ = gesture.press(at: 10)
        _ = gesture.release(at: 10.1)
        #expect(gesture.press(at: 10.41).action == .start)
        #expect(gesture.release(at: 11) == .stop)
    }

    @Test func tapStartsAndEndsOnPresses() {
        var gesture = DictationGesture(mode: .tap, trigger: .chord)
        #expect(gesture.press(at: 10).action == .start)
        #expect(gesture.release(at: 10.1) == nil)
        #expect(gesture.recording)
        #expect(gesture.press(at: 14).action == .stop)
        #expect(gesture.release(at: 14.1) == nil)
        // Ended within 300 ms of its start: nothing.
        #expect(gesture.press(at: 20).action == .start)
        _ = gesture.release(at: 20.05)
        #expect(gesture.press(at: 20.2).action == .cancel(.short))
    }

    @Test func escapeCancelsOnlyWhileRecording() {
        var gesture = DictationGesture(mode: .holdOrDoubleTap, trigger: .chord)
        #expect(gesture.escape() == nil)
        _ = gesture.press(at: 10)
        #expect(gesture.escape() == .cancel(.escape))
        // The chord's release after ⎋ is nothing.
        #expect(gesture.release(at: 11) == nil)
        var locked = DictationGesture(mode: .tap, trigger: .chord)
        _ = locked.press(at: 10)
        _ = locked.release(at: 10.1)
        #expect(locked.escape() == .cancel(.escape))
        #expect(!locked.recording)
    }

    @Test func escapeCancelsOnlyHeldItsTime() {
        var hold = EscapeHold()
        // At rest, ⎋ is the app's: nothing to wait for.
        let r1 = hold.down(at: 10, recording: false, hold: 1)
        #expect(r1 == nil)
        let r2 = hold.up()
        #expect(!r2)
        // A press to close a window, mid-dictation: let go before its time, nothing cancelled.
        let r3 = hold.down(at: 20, recording: true, hold: 1)
        #expect(r3 == 21)
        let r4 = hold.tick(at: 20.12, hold: 1)
        #expect(!r4)
        let r5 = hold.up()
        #expect(r5)
        let r6 = hold.tick(at: 21, hold: 1)
        #expect(!r6)
        // Held: its repeats change nothing, and at its time it cancels, once.
        let r7 = hold.down(at: 30, recording: true, hold: 1)
        #expect(r7 == 31)
        let r8 = hold.down(at: 30.5, recording: true, hold: 1)
        #expect(r8 == nil)
        #expect(hold.progress(at: 30.5, hold: 1) == 0.5)
        let r9 = hold.tick(at: 31, hold: 1)
        #expect(r9)
        let r10 = hold.tick(at: 31.1, hold: 1)
        #expect(!r10)
        let r11 = hold.up()
        #expect(!r11)
        // The recording ended meanwhile: the hold counts no more.
        let r12 = hold.down(at: 40, recording: true, hold: 3)
        #expect(r12 == 43)
        hold.reset()
        let r13 = hold.tick(at: 43, hold: 3)
        #expect(!r13)
        #expect(hold.progress(at: 42, hold: 3) == 0)
    }

    @Test func aHeldEscapeReachesTheAppOnce() {
        // Its press and release always go on; its repeats only when the tap cannot filter.
        #expect(EscapeEvent.down.passes(filtering: true))
        #expect(EscapeEvent.up.passes(filtering: true))
        #expect(!EscapeEvent.repeated.passes(filtering: true))
        #expect(EscapeEvent.repeated.passes(filtering: false))
    }

    /// A key event as the session would carry it: ⎋ (53) or another key, its repeat flag set or not.
    private func key(_ code: CGKeyCode, down: Bool, repeated: Bool = false) -> CGEvent {
        let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)!
        if repeated { event.setIntegerValueField(.keyboardEventAutorepeat, value: 1) }
        return event
    }

    @Test func theTapLetsAShortEscapeAndEveryOtherKeyThrough() {
        var filter = EscapeFilter(filtering: true)
        // Any other key goes on untouched, and counts for nothing.
        let other = filter.receive(.keyDown, key(0, down: true))
        #expect(other.passes && other.change == nil)
        // A short ⎋: its press and its release reach the app.
        let down = filter.receive(.keyDown, key(53, down: true))
        #expect(down.passes && down.change == .down && filter.held)
        let up = filter.receive(.keyUp, key(53, down: false))
        #expect(up.passes && up.change == .up && !filter.held)
        #expect(filter.escapes == PressMarks.Escapes(downs: 1, events: 1))
    }

    @Test func aHeldEscapeReachesTheAppOnceThroughTheTap() {
        var filter = EscapeFilter(filtering: true)
        var reached = 0
        // A 1 s hold on this Mac: the press, then a repeat at 500 ms and every 83 ms.
        let events = [(CGEventType.keyDown, key(53, down: true))]
            + (0..<7).map { _ in (CGEventType.keyDown, key(53, down: true, repeated: true)) }
            + [(CGEventType.keyUp, key(53, down: false))]
        for (type, event) in events where type == .keyDown {
            if filter.receive(type, event).passes { reached += 1 }
        }
        #expect(reached == 1)
        #expect(filter.held)
        #expect(filter.escapes == PressMarks.Escapes(downs: 1, events: 8))
        // Listen-only (no Accessibility): the repeats cannot be held back.
        var listening = EscapeFilter(filtering: false)
        let passed = events.filter { $0.0 == .keyDown }.filter { listening.receive($0.0, $0.1).passes }.count
        #expect(passed == 8)
    }

    @Test func aMissedEscapeReleaseIsNeverHeldBack() {
        var filter = EscapeFilter(filtering: true)
        _ = filter.receive(.keyDown, key(53, down: true))
        // The tap was off when ⎋ came up (a timeout, a password field): its real state says so.
        #expect(filter.reconcile(physicallyDown: true) == nil)
        #expect(filter.reconcile(physicallyDown: false) == .up)
        #expect(!filter.held)
        #expect(filter.reconcile(physicallyDown: false) == nil)
        // A new tap keeps what was counted.
        let next = filter.carried(filtering: false)
        #expect(next.escapes == filter.escapes && !next.filtering)
    }

    @Test func aShortEscapeDoesNotSpoilOneKeyAloneHeld() {
        let marks = PressMarks(keyDowns: 100, clicks: 4, posted: 0, escapes: .init(downs: 2, events: 5), dirty: false)
        // ⎋ once, whether the session counted its repeats or not.
        #expect(marks.clean(keyDowns: 101, clicks: 4, posted: 0, escapes: .init(downs: 3, events: 6)))
        #expect(marks.clean(keyDowns: 103, clicks: 4, posted: 0, escapes: .init(downs: 3, events: 8)))
        #expect(marks.clean(keyDowns: 101, clicks: 4, posted: 0, escapes: .init(downs: 3, events: 8)))
        // Another key is still another key.
        #expect(!marks.clean(keyDowns: 101, clicks: 4, posted: 0, escapes: .init(downs: 2, events: 5)))
        #expect(!marks.clean(keyDowns: 102, clicks: 4, posted: 0, escapes: .init(downs: 3, events: 6)))
    }

    @Test func oneKeyAloneStartsAfter300MsHeldAlone() {
        var gesture = DictationGesture(mode: .holdOrDoubleTap, trigger: .key)
        let (action, wake) = gesture.press(at: 10, clean: true)
        #expect(action == nil)
        #expect(wake == 10.3)
        #expect(gesture.tick(at: 10.3, clean: true) == .start)
        #expect(gesture.release(at: 13, clean: true) == .stop)
    }

    @Test func aHoldWhoseTimerIsLateStartsAtItsRelease() {
        var gesture = DictationGesture(mode: .holdOrDoubleTap, trigger: .key)
        _ = gesture.press(at: 10, clean: true)
        #expect(gesture.active)
        // Released at 450 ms, the 300 ms timer not yet fired: the controller ticks first.
        #expect(gesture.tick(at: 10.45, clean: true) == .start)
        #expect(gesture.release(at: 10.45, clean: true) == .stop)
        #expect(!gesture.active)
    }

    @Test func aTapTicksNothingAtItsRelease() {
        var gesture = DictationGesture(mode: .holdOrDoubleTap, trigger: .key)
        _ = gesture.press(at: 10, clean: true)
        #expect(gesture.tick(at: 10.15, clean: true) == nil)
        #expect(gesture.release(at: 10.15, clean: true) == nil)
        #expect(!gesture.active)
    }

    @Test func aPressThatStartedNothingIsNamedNeverTyped() {
        var gesture = DictationGesture(mode: .holdOrDoubleTap, trigger: .key)
        _ = gesture.press(at: 10, clean: true)
        #expect(PressMiss.of(state: gesture.state, clean: true, heldFor: 0.15) == .short)
        // Fn+← quicker than the threshold: typing, no miss.
        #expect(PressMiss.of(state: gesture.state, clean: false, heldFor: 0.2) == nil)
        // Held long enough, spoiled before it started.
        #expect(PressMiss.of(state: gesture.state, clean: false, heldFor: 0.6) == .spoiled)
        var spoiled = DictationGesture(mode: .holdOrDoubleTap, trigger: .key)
        _ = spoiled.press(at: 10, clean: false)
        #expect(PressMiss.of(state: spoiled.state, clean: false, heldFor: 0.8) == .spoiled)
        #expect(PressMiss.of(state: spoiled.state, clean: false, heldFor: 0.1) == nil)
        // A dictation that started is no miss.
        #expect(gesture.tick(at: 10.3, clean: true) == .start)
        #expect(PressMiss.of(state: gesture.state, clean: false, heldFor: 3) == nil)
        #expect(PressMiss.short.rawValue == "press-short" && PressMiss.spoiled.rawValue == "press-spoiled")
    }

    @Test func aCleanFnPressAnswersAtOnce() {
        #expect(EarlyAnswer.applies(to: .fn))
        var gesture = DictationGesture(mode: .holdOrDoubleTap, trigger: .key)
        var early = EarlyAnswer()
        _ = gesture.press(at: 10, clean: true)
        let first = early.press(at: 10)
        #expect(abs(first - 10.01) < 1e-9)
        let early1 = early.check(at: 10.01, clean: true).step
        #expect(early1 == nil)
        // 40 ms after Fn: the sound and the capsule, the dictation not yet sent.
        let shown = early.check(at: 10.04, clean: true)
        #expect(shown.step == .show && abs((shown.wake ?? 0) - 10.05) < 1e-9)
        // At the threshold the dictation starts, its sound already out.
        #expect(gesture.tick(at: 10.3, clean: true) == .start)
        let early2 = early.started()
        #expect(early2)
        let early3 = early.check(at: 10.31, clean: true).step
        #expect(early3 == nil)
    }

    @Test func fnArrowFadesAndKeepsNothing() {
        var gesture = DictationGesture(mode: .holdOrDoubleTap, trigger: .key)
        var early = EarlyAnswer()
        _ = gesture.press(at: 10, clean: true)
        _ = early.press(at: 10)
        let early4 = early.check(at: 10.04, clean: true).step
        #expect(early4 == .show)
        // ← typed with Fn: the next check takes it back, and checks no more.
        let back = early.check(at: 10.12, clean: false)
        #expect(back.step == .retract && back.wake == nil)
        // Nothing starts at the threshold nor at the release: nothing was sent.
        #expect(gesture.tick(at: 10.3, clean: false) == nil)
        #expect(gesture.release(at: 10.5, clean: false) == nil)
        let early5 = early.ended()
        #expect(early5 == nil)
        // Under the grace, never heard at all.
        var quick = EarlyAnswer()
        _ = quick.press(at: 20)
        let early6 = quick.check(at: 20.02, clean: false).step
        #expect(early6 == nil)
        let early7 = quick.ended()
        #expect(early7 == nil)
    }

    @Test func aShortTapFadesAndKeepsNothing() {
        var gesture = DictationGesture(mode: .holdOrDoubleTap, trigger: .key)
        var early = EarlyAnswer()
        _ = gesture.press(at: 10, clean: true)
        _ = early.press(at: 10)
        let early8 = early.check(at: 10.05, clean: true).step
        #expect(early8 == .show)
        #expect(gesture.tick(at: 10.15, clean: true) == nil)
        #expect(gesture.release(at: 10.15, clean: true) == nil)
        let early9 = early.ended()
        #expect(early9 == .retract)
    }

    @Test func aDoubleTapOfFnStillLocksWithItsSound() {
        var gesture = DictationGesture(mode: .holdOrDoubleTap, trigger: .key)
        var early = EarlyAnswer()
        _ = gesture.press(at: 10, clean: true)
        _ = early.press(at: 10)
        let early10 = early.check(at: 10.05, clean: true).step
        #expect(early10 == .show)
        #expect(gesture.release(at: 10.12, clean: true) == nil)
        let early11 = early.ended()
        #expect(early11 == .retract)
        // The second press within 300 ms starts hands-free at once: its own sound, no early answer.
        let second = gesture.press(at: 10.25, clean: true)
        #expect(second.action == .start && second.wake == nil)
        #expect(gesture.recording)
    }

    @Test func rightOptionKeepsItsThreshold() {
        #expect(!EarlyAnswer.applies(to: .rightOption))
        #expect(!EarlyAnswer.applies(to: .leftOption) && !EarlyAnswer.applies(to: .rightCommand))
        var gesture = DictationGesture(mode: .holdOrDoubleTap, trigger: .key)
        let (action, wake) = gesture.press(at: 10, clean: true)
        #expect(action == nil && wake == 10.3)
    }

    @Test func aSpoiledPressIsNotActive() {
        var gesture = DictationGesture(mode: .holdOrDoubleTap, trigger: .key)
        _ = gesture.press(at: 10, clean: false)
        #expect(!gesture.active)
    }

    @Test func aChordAndAKeyAloneShareOneDictation() throws {
        let gesture = DictationGesture(mode: .holdOrDoubleTap, trigger: .chord)
        // At rest, Fn's press takes a machine of its own kind.
        var fn = try #require(gesture.taking(.key))
        #expect(fn.trigger == .key)
        _ = fn.press(at: 10, clean: true)
        // Fn under way: the chord waits.
        #expect(fn.taking(.chord) == nil)
        #expect(fn.tick(at: 10.3, clean: true) == .start)
        #expect(fn.taking(.chord) == nil)
        #expect(fn.release(at: 12, clean: true) == .stop)
        #expect(fn.taking(.chord)?.trigger == .chord)
    }

    @Test func aChordEndsATapModeDictationFnStarted() throws {
        var fn = DictationGesture(mode: .tap, trigger: .key)
        _ = fn.press(at: 10, clean: true)
        #expect(fn.release(at: 10.1, clean: true) == .start)
        var chord = try #require(fn.taking(.chord))
        #expect(chord.trigger == .chord)
        #expect(chord.press(at: 14).action == .stop)
        // Its release belongs to it: nothing more, and the machine is at rest.
        let released = try #require(chord.taking(.chord))
        var after = released
        #expect(after.release(at: 14.1) == nil)
        #expect(!after.recording && !after.active)
    }

    @Test func fnEndsATapModeDictationAChordStarted() throws {
        var chord = DictationGesture(mode: .tap, trigger: .chord)
        #expect(chord.press(at: 10).action == .start)
        #expect(chord.release(at: 10.1) == nil)
        var fn = try #require(chord.taking(.key))
        #expect(fn.press(at: 14, clean: true).action == nil)
        // Tap mode with a key alone: it ends at Fn's clean release, the start kept.
        #expect(fn.release(at: 14.1, clean: true) == .stop)
        #expect(!fn.recording)
    }

    @Test func eitherShortcutEndsADoubleTapLock() throws {
        // Locked by a double tap on Fn: the chord ends it, its release is nothing.
        var fn = DictationGesture(mode: .doubleTap, trigger: .key)
        _ = fn.press(at: 10, clean: true)
        _ = fn.release(at: 10.1, clean: true)
        #expect(fn.press(at: 10.2, clean: true).action == .start)
        #expect(fn.release(at: 10.25, clean: true) == nil)
        var chord = try #require(fn.taking(.chord))
        #expect(chord.press(at: 14).action == .stop)
        #expect(chord.release(at: 14.1) == nil)
        // Locked by a double tap on the chord: Fn ends it.
        var locked = DictationGesture(mode: .doubleTap, trigger: .chord)
        _ = locked.press(at: 20)
        _ = locked.release(at: 20.1)
        #expect(locked.press(at: 20.2).action == .start)
        _ = locked.release(at: 20.25)
        var key = try #require(locked.taking(.key))
        #expect(key.press(at: 24, clean: true).action == .stop)
        #expect(key.release(at: 24.1, clean: true) == nil)
    }

    @Test func aChordsReleaseLetsItGoEvenWhenFnTookTheGesture() {
        var hold = ChordHold()
        // Chord A ends a hands-free dictation: its press goes to the gesture.
        let pressA = hold.press(0, taken: true)
        #expect(pressA)
        // Fn pressed before A's release: the gesture is Fn's, A's release goes nowhere…
        let releaseA = hold.release(0, taken: false)
        #expect(!releaseA)
        // …but A is let go: chord B is not blocked once Fn is up.
        #expect(hold.held == nil)
        let pressB = hold.press(1, taken: true)
        #expect(pressB)
        // Another chord's release is never the held one's.
        let releaseOther = hold.release(0, taken: true)
        #expect(!releaseOther)
        let releaseB = hold.release(1, taken: true)
        #expect(releaseB)
    }

    @Test func anyShortcutEndsAHandsFreeDictation() throws {
        var gesture = DictationGesture(mode: .holdOrDoubleTap, trigger: .chord)
        _ = gesture.press(at: 10)
        _ = gesture.release(at: 10.1)
        #expect(gesture.press(at: 10.2).action == .start)
        _ = gesture.release(at: 10.25)
        // Locked by a double tap on the chord: Fn ends it.
        var fn = try #require(gesture.taking(.key))
        #expect(fn.press(at: 14, clean: true).action == .stop)
    }

    @Test func oneKeyAloneTappedIsNothingAndNeverStarts() {
        var gesture = DictationGesture(mode: .holdOrDoubleTap, trigger: .key)
        _ = gesture.press(at: 10, clean: true)
        #expect(gesture.release(at: 10.15, clean: true) == nil)
        // The timer that was cancelled fires late: nothing.
        #expect(gesture.tick(at: 10.3, clean: true) == nil)
        #expect(!gesture.recording)
    }

    @Test func oneKeyAloneDoubleTappedLocks() {
        var gesture = DictationGesture(mode: .holdOrDoubleTap, trigger: .key)
        _ = gesture.press(at: 10, clean: true)
        _ = gesture.release(at: 10.1, clean: true)
        #expect(gesture.press(at: 10.3, clean: true) == (.start, nil))
        #expect(gesture.release(at: 10.4, clean: true) == nil)
        #expect(gesture.recording)
        #expect(gesture.press(at: 12, clean: true).action == .stop)
    }

    @Test func aDirtySecondPressNeverLocks() {
        // ⌥ tapped, then ⌥A within 300 ms: typing, not a double tap.
        var gesture = DictationGesture(mode: .holdOrDoubleTap, trigger: .key)
        _ = gesture.press(at: 10, clean: true)
        _ = gesture.release(at: 10.1, clean: true)
        #expect(gesture.press(at: 10.3, clean: false) == (nil, nil))
        #expect(!gesture.recording)
        #expect(gesture.release(at: 10.5, clean: false) == nil)
        #expect(gesture.state == .idle(lastTap: nil))
    }

    @Test func aDirtyReleaseEndsTheLock() {
        // The second press was clean, but a key or a click came before its release: a stop, never a cancel.
        var gesture = DictationGesture(mode: .holdOrDoubleTap, trigger: .key)
        _ = gesture.press(at: 10, clean: true)
        _ = gesture.release(at: 10.1, clean: true)
        #expect(gesture.press(at: 10.3, clean: true).action == .start)
        #expect(gesture.release(at: 10.6, clean: false) == .stop)
        #expect(!gesture.recording)
        #expect(gesture.state == .idle(lastTap: nil))
    }

    @Test func oneKeyWithAnotherKeyIsTypingNotDictation() {
        // ⌥ then A before 300 ms: never starts.
        var typing = DictationGesture(mode: .holdOrDoubleTap, trigger: .key)
        _ = typing.press(at: 10, clean: true)
        #expect(typing.tick(at: 10.3, clean: false) == nil)
        #expect(typing.state == .spoiled)
        #expect(typing.release(at: 10.5, clean: false) == nil)
        // A dirty tap does not prime a double tap.
        _ = typing.press(at: 20, clean: true)
        #expect(typing.release(at: 20.1, clean: false) == nil)
        #expect(typing.press(at: 20.2, clean: true).action == nil)
        // ⇧ already down at the press: never starts.
        var chord = DictationGesture(mode: .holdOrDoubleTap, trigger: .key)
        #expect(chord.press(at: 10, clean: false) == (nil, nil))
        #expect(chord.release(at: 11, clean: true) == nil)
    }

    @Test func onlyEscapeHeldCancelsADictationUnderWay() {
        // Fn held (Téo, 0.29.0): a click at 0.5 s or 5 s, a key typed, another
        // modifier: the release ends it as a clean one would, and pastes.
        for release in [10.5, 15.0] {
            var gesture = DictationGesture(mode: .holdOrDoubleTap, trigger: .key)
            _ = gesture.press(at: 10, clean: true)
            #expect(gesture.tick(at: 10.3, clean: true) == .start)
            #expect(gesture.release(at: release, clean: false) == .stop)
            #expect(gesture.state == .idle(lastTap: nil))
        }
        // ⎋ held: the one cancel.
        var escaped = DictationGesture(mode: .holdOrDoubleTap, trigger: .key)
        _ = escaped.press(at: 10, clean: true)
        #expect(escaped.tick(at: 10.3, clean: true) == .start)
        #expect(escaped.escape() == .cancel(.escape))
        #expect(escaped.release(at: 12, clean: false) == nil)
    }

    @Test func aClickDoesNotSpoilFnBeforeItsThreshold() {
        let press = PressMarks(keyDowns: 100, clicks: 40, posted: 3, dirty: false)
        // A click at 0.1 s: Fn still starts; ⌥ or ⌘, which click, do not.
        #expect(press.clean(keyDowns: 100, clicks: 41, posted: 3, clicksCount: false))
        #expect(!press.clean(keyDowns: 100, clicks: 41, posted: 3))
        // A key typed (Fn+←): neither starts.
        #expect(!press.clean(keyDowns: 101, clicks: 40, posted: 3, clicksCount: false))
        // Another modifier moved: neither.
        var spoiled = press
        spoiled.dirty = true
        #expect(!spoiled.clean(keyDowns: 100, clicks: 40, posted: 3, clicksCount: false))
        // Nothing but our paste: still clean, as before.
        #expect(press.clean(keyDowns: 102, clicks: 40, posted: 4))
        // The gesture takes what the caller says: Fn clicked at 0.1 s starts at 0.3 s.
        var gesture = DictationGesture(mode: .holdOrDoubleTap, trigger: .key)
        _ = gesture.press(at: 10, clean: true)
        #expect(gesture.tick(at: 10.3, clean: press.clean(keyDowns: 100, clicks: 41, posted: 3, clicksCount: false)) == .start)
    }

    @Test func aClickDuringFnsLockingPressStillLocks() {
        // Hands-free: Fn tapped, then held again with a click before its release.
        let press = PressMarks(keyDowns: 100, clicks: 40, posted: 3, dirty: false)
        let clicked = { (key: SoloKey) in press.clean(keyDowns: 100, clicks: 41, posted: 3, for: key) }
        var fn = DictationGesture(mode: .holdOrDoubleTap, trigger: .key)
        _ = fn.press(at: 10, clean: true)
        _ = fn.release(at: 10.1, clean: true)
        #expect(fn.press(at: 10.3, clean: true).action == .start)
        #expect(fn.release(at: 10.6, clean: clicked(.fn)) == nil)
        #expect(fn.state == .latched(since: 10.3, held: false))
        // ⌥ stays careful: a click with it is ⌥-click, and the release ends it.
        var option = DictationGesture(mode: .holdOrDoubleTap, trigger: .key)
        _ = option.press(at: 10, clean: true)
        _ = option.release(at: 10.1, clean: true)
        #expect(option.press(at: 10.3, clean: true).action == .start)
        #expect(option.release(at: 10.6, clean: clicked(.rightOption)) == .stop)
    }

    @Test func aClickDuringFnsEndingPressStillEndsInTapMode() {
        let press = PressMarks(keyDowns: 100, clicks: 40, posted: 3, dirty: false)
        let clicked = { (key: SoloKey) in press.clean(keyDowns: 100, clicks: 41, posted: 3, for: key) }
        var fn = DictationGesture(mode: .tap, trigger: .key)
        _ = fn.press(at: 10, clean: true)
        #expect(fn.release(at: 10.1, clean: true) == .start)
        _ = fn.press(at: 12, clean: true)
        #expect(fn.release(at: 12.1, clean: clicked(.fn)) == .stop)
        // ⌥-click while dictating hands-free with ⌥: typing, it goes on.
        var option = DictationGesture(mode: .tap, trigger: .key)
        _ = option.press(at: 10, clean: true)
        #expect(option.release(at: 10.1, clean: true) == .start)
        _ = option.press(at: 12, clean: true)
        #expect(option.release(at: 12.1, clean: clicked(.rightOption)) == nil)
        #expect(option.recording)
    }

    @Test func oneKeyTapActsAtACleanRelease() {
        var gesture = DictationGesture(mode: .tap, trigger: .key)
        #expect(gesture.press(at: 10, clean: true) == (nil, nil))
        #expect(gesture.release(at: 10.1, clean: true) == .start)
        #expect(gesture.recording)
        // ⌥A while dictating hands-free: not an end.
        #expect(gesture.press(at: 12, clean: true).action == nil)
        #expect(gesture.release(at: 12.2, clean: false) == nil)
        #expect(gesture.recording)
        _ = gesture.press(at: 15, clean: true)
        #expect(gesture.release(at: 15.1, clean: true) == .stop)
        // ⌥ with another key never starts.
        _ = gesture.press(at: 20, clean: true)
        #expect(gesture.release(at: 20.1, clean: false) == nil)
        #expect(!gesture.recording)
    }

    @Test func mainEndingARecordingLeavesTheReleaseIdle() {
        var gesture = DictationGesture(mode: .holdOrDoubleTap, trigger: .chord)
        _ = gesture.press(at: 10)
        gesture.end()
        #expect(!gesture.recording)
        #expect(gesture.release(at: 12) == nil)
    }

    @Test func aNewShortcutCarriesTheRecordingHandsFree() {
        var gesture = DictationGesture(mode: .holdOrDoubleTap, trigger: .chord)
        _ = gesture.press(at: 10)
        var next = gesture.carried(into: .holdOrDoubleTap, trigger: .key)
        #expect(next.recording)
        #expect(next.press(at: 20, clean: true).action == .stop)
        let idle = DictationGesture(mode: .holdOrDoubleTap, trigger: .chord).carried(into: .tap, trigger: .chord)
        #expect(idle.state == .idle(lastTap: nil))
    }

    @Test func holdNeverLocks() {
        var gesture = DictationGesture(mode: .hold, trigger: .chord)
        #expect(gesture.press(at: 10).action == .start)
        #expect(gesture.release(at: 10.1) == .cancel(.short))
        #expect(gesture.state == .idle(lastTap: nil))
        // The second press of a double tap is a new hold, ended by its release.
        #expect(gesture.press(at: 10.2).action == .start)
        #expect(gesture.release(at: 10.3) == .cancel(.short))
        #expect(gesture.press(at: 11).action == .start)
        #expect(gesture.release(at: 13) == .stop)
        #expect(!gesture.recording)
    }

    @Test func holdWithOneKeyAloneNeverLocks() {
        var gesture = DictationGesture(mode: .hold, trigger: .key)
        _ = gesture.press(at: 10, clean: true)
        #expect(gesture.release(at: 10.1, clean: true) == nil)
        #expect(gesture.state == .idle(lastTap: nil))
        let (action, wake) = gesture.press(at: 10.2, clean: true)
        #expect(action == nil)
        #expect(wake == 10.5)
        #expect(gesture.tick(at: 10.5, clean: true) == .start)
        #expect(gesture.release(at: 12, clean: true) == .stop)
    }

    @Test func doubleTapStartsHandsFreeAndATapEnds() {
        var gesture = DictationGesture(mode: .doubleTap, trigger: .chord)
        #expect(gesture.press(at: 10) == (nil, nil))
        #expect(gesture.release(at: 10.1) == nil)
        #expect(!gesture.recording)
        #expect(gesture.press(at: 10.3).action == .start)
        #expect(gesture.release(at: 10.4) == nil)
        #expect(gesture.recording)
        #expect(gesture.press(at: 15).action == .stop)
        #expect(gesture.release(at: 15.1) == nil)
        #expect(!gesture.recording)
        // ⎋ still cancels it.
        _ = gesture.press(at: 20)
        _ = gesture.release(at: 20.1)
        #expect(gesture.press(at: 20.2).action == .start)
        #expect(gesture.escape() == .cancel(.escape))
        #expect(gesture.release(at: 20.3) == nil)
        #expect(!gesture.recording)
    }

    @Test func doubleTapIgnoresASingleTapOrAHold() {
        var gesture = DictationGesture(mode: .doubleTap, trigger: .chord)
        // A single tap: nothing at all, no cancel.
        #expect(gesture.press(at: 10).action == nil)
        #expect(gesture.release(at: 10.1) == nil)
        #expect(gesture.press(at: 11).action == nil)
        #expect(gesture.release(at: 11.1) == nil)
        // A press held past 300 ms is not a tap: the next press does not start.
        #expect(gesture.press(at: 20).action == nil)
        #expect(gesture.release(at: 21) == nil)
        #expect(gesture.press(at: 21.1).action == nil)
        #expect(!gesture.recording)
        // Too slow a second tap.
        _ = gesture.release(at: 21.2)
        #expect(gesture.press(at: 21.6).action == nil)
        #expect(!gesture.recording)
    }

    @Test func doubleTapWithOneKeyAloneIsHoldOrDoubleTap() {
        var held = DictationGesture(mode: .doubleTap, trigger: .key)
        let (action, wake) = held.press(at: 10, clean: true)
        #expect(action == nil)
        #expect(wake == 10.3)
        #expect(held.tick(at: 10.3, clean: true) == .start)
        #expect(held.release(at: 12, clean: true) == .stop)
        var tapped = DictationGesture(mode: .doubleTap, trigger: .key)
        _ = tapped.press(at: 10, clean: true)
        _ = tapped.release(at: 10.1, clean: true)
        #expect(tapped.press(at: 10.3, clean: true) == (.start, nil))
        #expect(tapped.release(at: 10.4, clean: true) == nil)
        #expect(tapped.press(at: 12, clean: true).action == .stop)
    }

    @Test func everyModeCarriesARecording() {
        for mode in DictationMode.allCases {
            for trigger in [DictationGesture.Trigger.chord, .key] {
                var gesture = DictationGesture(mode: .hold, trigger: .chord)
                _ = gesture.press(at: 10)
                var next = gesture.carried(into: mode, trigger: trigger)
                #expect(next.recording)
                let ended = next.press(at: 20, clean: true).action
                if mode == .tap && trigger == .key {
                    #expect(ended == nil)
                    #expect(next.release(at: 20.1, clean: true) == .stop)
                } else {
                    #expect(ended == .stop)
                }
            }
        }
    }
}

struct SoloKeyTrackerTests {
    @Test func rightOptionAloneGoesDownAndUp() {
        var tracker = SoloKeyTracker(keys: [.rightOption])
        let down = SoloKeyTracker.rightOption | 0x8_0000 // and kCGEventFlagMaskAlternate
        #expect(tracker.handle(keyCode: 61, flags: down) == .down(alone: true))
        #expect(tracker.handle(keyCode: 61, flags: down) == nil)
        #expect(tracker.handle(keyCode: 61, flags: 0) == .up)
    }

    @Test func theOtherSideIsAnotherKey() {
        var tracker = SoloKeyTracker(keys: [.rightOption])
        #expect(tracker.handle(keyCode: 58, flags: SoloKeyTracker.leftOption) == nil)
        // Right ⌥ pressed while left ⌥ is down: not alone.
        #expect(tracker.handle(keyCode: 61, flags: SoloKeyTracker.leftOption | SoloKeyTracker.rightOption) == .down(alone: false))
        #expect(tracker.handle(keyCode: 58, flags: SoloKeyTracker.rightOption) == .other)
    }

    @Test func fnAndTheGlobeKey() {
        var tracker = SoloKeyTracker(keys: [.fn])
        #expect(tracker.handle(keyCode: 63, flags: SoloKeyTracker.fnFlag) == .down(alone: true))
        #expect(tracker.handle(keyCode: 56, flags: SoloKeyTracker.fnFlag | SoloKeyTracker.leftShift) == .other)
        #expect(tracker.handle(keyCode: 63, flags: SoloKeyTracker.leftShift) == .up)
        var globe = SoloKeyTracker(keys: [.fn])
        #expect(globe.handle(keyCode: 179, flags: SoloKeyTracker.fnFlag) == .down(alone: true))
        #expect(globe.handle(keyCode: 179, flags: 0) == .up)
    }

    @Test func capsLockLeftOnNeverSpoilsAPressButItsKeyMovingDoes() {
        var fn = SoloKeyTracker(keys: [.fn])
        // Caps Lock on: its bit stays set, and Fn is still alone.
        #expect(fn.handle(keyCode: 63, flags: SoloKeyTracker.fnFlag | SoloKeyTracker.capsLock) == .down(alone: true))
        // Caps Lock's key pressed while Fn is held: another modifier.
        #expect(fn.handle(keyCode: 57, flags: SoloKeyTracker.fnFlag) == .other)
        #expect(fn.handle(keyCode: 63, flags: 0) == .up)
        var command = SoloKeyTracker(keys: [.rightCommand])
        #expect(command.handle(keyCode: 54, flags: SoloKeyTracker.rightCommand | SoloKeyTracker.command | SoloKeyTracker.capsLock) == .down(alone: true))
        // After a gap with Caps Lock on: only unknown, not spoiled.
        let seen = command.resync(flags: SoloKeyTracker.rightCommand | SoloKeyTracker.command | SoloKeyTracker.capsLock, keyCodesDown: [54])
        #expect(seen == [.gap])
        // Caps Lock's key is not read back: what it reports may be its lock, not the key.
        #expect(!SoloKeyTracker.modifierKeyCodes.contains(57))
    }

    @Test func aReleaseMissedWhileTheTapWasOffIsSaidAfterTheGap() {
        var tracker = SoloKeyTracker(keys: [.fn])
        _ = tracker.handle(keyCode: 63, flags: SoloKeyTracker.fnFlag)
        // Fn let go while the tap was off: the gap first, so a press not yet started is not clean.
        let seen1 = tracker.resync(flags: 0, keyCodesDown: [])
        #expect(seen1 == [.gap, .up])
        let seen2 = tracker.resync(flags: 0, keyCodesDown: [])
        #expect(seen2 == [])
        #expect(tracker.handle(keyCode: 63, flags: SoloKeyTracker.fnFlag) == .down(alone: true))
        // Let go with right ⌥ still down: spoiled, then up.
        let seen3 = tracker.resync(flags: SoloKeyTracker.option, keyCodesDown: [61])
        #expect(seen3 == [.other, .up])
    }

    @Test func aPressMissedWhileTheTapWasOffIsNotAlone() {
        var tracker = SoloKeyTracker(keys: [.fn])
        let seen4 = tracker.resync(flags: SoloKeyTracker.fnFlag, keyCodesDown: [63])
        #expect(seen4 == [.down(alone: false)])
        #expect(tracker.handle(keyCode: 63, flags: 0) == .up)
    }

    @Test func aKeyStillHeldAfterAGapIsNoLongerClean() {
        var tracker = SoloKeyTracker(keys: [.fn])
        _ = tracker.handle(keyCode: 63, flags: SoloKeyTracker.fnFlag)
        // Fn still alone: what came meanwhile is unknown.
        let seen5 = tracker.resync(flags: SoloKeyTracker.fnFlag, keyCodesDown: [63])
        #expect(seen5 == [.gap])
        // Right ⌥ went down while the tap was off: another modifier.
        let both = SoloKeyTracker.fnFlag | SoloKeyTracker.rightOption | SoloKeyTracker.option
        let seen6 = tracker.resync(flags: both, keyCodesDown: [63, 61])
        #expect(seen6 == [.other])
        // Without sides, the side-blind ⌥ bit still tells.
        let seen7 = tracker.resync(flags: SoloKeyTracker.fnFlag | SoloKeyTracker.option, keyCodesDown: [63])
        #expect(seen7 == [.other])
    }

    @Test func leftOptionIsNeverTakenForTheRightOneNorHiddenBesideIt() {
        var tracker = SoloKeyTracker(keys: [.rightOption])
        // Only left ⌥ is down, told by a state without sides: no press of right ⌥ is made up.
        let seen8 = tracker.resync(flags: SoloKeyTracker.option, keyCodesDown: [58])
        #expect(seen8 == [])
        _ = tracker.handle(keyCode: 61, flags: SoloKeyTracker.rightOption | SoloKeyTracker.option)
        // Right ⌥ held, left ⌥ pressed while the tap was off, a state without sides: its key code tells.
        let seen9 = tracker.resync(flags: SoloKeyTracker.option, keyCodesDown: [61, 58])
        #expect(seen9 == [.other])
        // Right ⌥ let go while the tap was off, left ⌥ down: spoiled, and the release said.
        let seen10 = tracker.resync(flags: SoloKeyTracker.option, keyCodesDown: [58])
        #expect(seen10 == [.other, .up])
    }

    @Test func aTapLostAtAWakeIsMadeAgainAtTheNext() {
        // Its remake failed once: no tap held, and the next check makes it again.
        #expect(TapRepair.needed(exists: false, valid: false, enabled: false) == .remake)
        #expect(TapRepair.needed(exists: true, valid: false, enabled: false) == .remake)
        #expect(TapRepair.needed(exists: true, valid: true, enabled: false) == .reenable)
        #expect(TapRepair.needed(exists: true, valid: true, enabled: true) == .none)
    }

    @Test func aLostTapSaysSoOnTheKeysAloneOnly() {
        let shortcuts: [DictationShortcut] = [.key(.fn), .chord(keyCode: 49, modifiers: [.control]), .key(.rightOption)]
        let lost = TapRepair.statuses([.ok, .taken, .ok], of: shortcuts, tapRunning: false)
        #expect(lost == [.refused, .taken, .refused])
        #expect(TapRepair.statuses(lost, of: shortcuts, tapRunning: true) == [.ok, .taken, .ok])
    }

    @Test func twoChosenKeysEachStartAlone() {
        var tracker = SoloKeyTracker(keys: [.fn, .rightOption])
        #expect(tracker.handle(keyCode: 63, flags: SoloKeyTracker.fnFlag) == .down(alone: true))
        #expect(tracker.handle(keyCode: 63, flags: 0) == .up)
        #expect(tracker.handle(keyCode: 61, flags: SoloKeyTracker.rightOption | SoloKeyTracker.option) == .down(alone: true))
        #expect(tracker.held == .rightOption)
        #expect(tracker.handle(keyCode: 61, flags: 0) == .up)
    }

    @Test func theSecondChosenKeyWhileTheFirstIsHeldSpoilsThePress() {
        var tracker = SoloKeyTracker(keys: [.fn, .rightOption])
        #expect(tracker.handle(keyCode: 63, flags: SoloKeyTracker.fnFlag) == .down(alone: true))
        // Right ⌥ comes and goes while Fn is held: another modifier, as any other.
        let both = SoloKeyTracker.fnFlag | SoloKeyTracker.rightOption | SoloKeyTracker.option
        #expect(tracker.handle(keyCode: 61, flags: both) == .other)
        #expect(tracker.handle(keyCode: 61, flags: SoloKeyTracker.fnFlag) == .other)
        #expect(tracker.handle(keyCode: 63, flags: 0) == .up)
        // Right ⌥ down first, then Fn: right ⌥'s press, Fn spoils it, and Fn let go after is nothing.
        #expect(tracker.handle(keyCode: 61, flags: SoloKeyTracker.rightOption | SoloKeyTracker.option) == .down(alone: true))
        #expect(tracker.handle(keyCode: 63, flags: both) == .other)
        #expect(tracker.handle(keyCode: 61, flags: SoloKeyTracker.fnFlag) == .up)
        #expect(tracker.handle(keyCode: 63, flags: 0) == nil)
    }

}

/// The pasteboard of a test: items, and a count that moves on every write.
@MainActor
private final class FakePasteboard: DictationPasteboard {
    var stored: [PasteboardItem]
    var changeCount = 1
    var refuses = false

    init(_ items: [PasteboardItem]) {
        stored = items
    }

    func items() -> [PasteboardItem] { stored }

    func replace(with items: [PasteboardItem]) -> Bool {
        changeCount += 1
        guard !refuses else {
            stored = []
            return false
        }
        stored = items
        return true
    }

    /// Another app copies something.
    func copy(_ text: String) {
        changeCount += 1
        stored = [PasteboardItem([(DictationPaster.plainText, Data(text.utf8))])]
    }
}

@MainActor
private final class FakeEnvironment: PasteEnvironment {
    var secureInput = false
    var canPost = true
    var posts = 0
    var postFails = false
    var waiting: [(TimeInterval, @MainActor () -> Void)] = []
    /// What the pasteboard held when ⌘V went.
    var atPost: [PasteboardItem] = []
    weak var board: FakePasteboard?

    func postPaste() -> Bool {
        atPost = board?.stored ?? []
        guard !postFails else { return false }
        posts += 1
        return true
    }

    func after(_ delay: TimeInterval, _ work: @escaping @MainActor () -> Void) {
        waiting.append((delay, work))
    }

    func runWaiting() {
        let works = waiting
        waiting = []
        for (_, work) in works { work() }
    }
}

@MainActor
struct DictationPasterTests {
    private let rich = PasteboardItem([
        ("public.rtf", Data("{\\rtf1 hi}".utf8)),
        (DictationPaster.plainText, Data("hi".utf8)),
    ])
    private let image = PasteboardItem([("public.png", Data([0x89, 0x50]))])

    private func make(_ items: [PasteboardItem]) -> (FakePasteboard, FakeEnvironment, DictationPaster) {
        let board = FakePasteboard(items)
        let environment = FakeEnvironment()
        environment.board = board
        return (board, environment, DictationPaster(pasteboard: board, environment: environment))
    }

    @Test func pastesMarkedTextThenPutsTheClipboardBack() {
        let (board, environment, paster) = make([rich, image])
        #expect(paster.deliver("Bonjour", output: .paste) == .pasted)
        #expect(environment.posts == 1)
        #expect(environment.atPost == [PasteboardItem([
            (DictationPaster.plainText, Data("Bonjour".utf8)),
            (DictationPaster.transientType, Data()),
            (DictationPaster.autoGeneratedType, Data()),
        ])])
        #expect(environment.waiting.map(\.0) == [0.5])
        environment.runWaiting()
        #expect(board.stored == [rich, image])
    }

    @Test func aClipboardWrittenMeanwhileIsLeftAlone() {
        let (board, environment, paster) = make([rich])
        #expect(paster.deliver("Bonjour", output: .paste) == .pasted)
        board.copy("the user's own copy")
        environment.runWaiting()
        #expect(board.stored == [PasteboardItem([(DictationPaster.plainText, Data("the user's own copy".utf8))])])
    }

    @Test func aSecondPasteBeforeTheRestorePutsTheFirstClipboardBack() {
        // « Recoller » within the 500 ms of a dictation's paste: the user's clipboard comes
        // back, not the dictation.
        let (board, environment, paster) = make([rich, image])
        #expect(paster.deliver("Bonjour", output: .paste) == .pasted)
        #expect(paster.deliver("Bonjour", output: .paste) == .pasted)
        #expect(paster.deliver("Au revoir", output: .paste) == .pasted)
        #expect(environment.posts == 3)
        #expect(environment.waiting.count == 3)
        environment.runWaiting()
        #expect(board.stored == [rich, image])
        // Over: the next paste saves the clipboard as it is then.
        board.copy("later")
        #expect(paster.deliver("Bonjour", output: .paste) == .pasted)
        environment.runWaiting()
        #expect(board.stored == [PasteboardItem([(DictationPaster.plainText, Data("later".utf8))])])
    }

    @Test func aCopyBetweenTwoPastesIsWhatComesBack() {
        let (board, environment, paster) = make([rich])
        #expect(paster.deliver("Bonjour", output: .paste) == .pasted)
        board.copy("the user's own copy")
        #expect(paster.deliver("Au revoir", output: .paste) == .pasted)
        environment.runWaiting()
        #expect(board.stored == [PasteboardItem([(DictationPaster.plainText, Data("the user's own copy".utf8))])])
    }

    @Test func aSecondPasteThatFailsPutsTheFirstClipboardBack() {
        let (board, environment, paster) = make([rich])
        #expect(paster.deliver("Bonjour", output: .paste) == .pasted)
        environment.postFails = true
        #expect(paster.deliver("Au revoir", output: .paste) == .failed)
        #expect(board.stored == [rich])
        environment.runWaiting()
        #expect(board.stored == [rich])
    }

    @Test func anEmptyClipboardComesBackEmpty() {
        let (board, environment, paster) = make([])
        #expect(paster.deliver("Bonjour", output: .paste) == .pasted)
        environment.runWaiting()
        #expect(board.stored.isEmpty)
    }

    @Test func promisesAreNotSaved() {
        let promise = PasteboardItem([
            ("com.apple.pasteboard.promised-file-url", Data("x".utf8)),
            ("com.apple.NSFilePromiseItemMetaData", Data("y".utf8)),
        ])
        let file = PasteboardItem([
            ("com.apple.pasteboard.promised-file-content-type", Data("public.jpeg".utf8)),
            ("public.file-url", Data("file:///tmp/a".utf8)),
        ])
        let (board, environment, paster) = make([promise, file])
        _ = paster.deliver("Bonjour", output: .paste)
        environment.runWaiting()
        #expect(board.stored == [PasteboardItem([("public.file-url", Data("file:///tmp/a".utf8))])])
    }

    @Test func aPasswordFieldGetsNothing() {
        let (board, environment, paster) = make([rich])
        environment.secureInput = true
        #expect(paster.deliver("hunter2 is not my password", output: .paste) == .secureInput)
        #expect(environment.posts == 0)
        #expect(board.stored == [rich])
        #expect(board.changeCount == 1)
    }

    @Test func withoutPermissionTheTextStaysOnTheClipboard() {
        let (board, environment, paster) = make([rich])
        environment.canPost = false
        #expect(paster.deliver("Bonjour", output: .paste) == .notAllowed)
        #expect(environment.posts == 0)
        #expect(environment.waiting.isEmpty)
        // Not transient: the user pastes it by hand, and a clipboard manager may keep it.
        #expect(board.stored == [PasteboardItem([(DictationPaster.plainText, Data("Bonjour".utf8))])])
    }

    @Test func copyOnlyLeavesPlainText() {
        let (board, environment, paster) = make([rich])
        #expect(paster.deliver("Bonjour", output: .copy) == .copied)
        #expect(environment.posts == 0)
        #expect(environment.waiting.isEmpty)
        #expect(board.stored == [PasteboardItem([(DictationPaster.plainText, Data("Bonjour".utf8))])])
    }

    @Test func aFailedPostPutsTheClipboardBackAtOnce() {
        let (board, environment, paster) = make([rich])
        environment.postFails = true
        #expect(paster.deliver("Bonjour", output: .paste) == .failed)
        #expect(environment.waiting.isEmpty)
        #expect(board.stored == [rich])
    }

    @Test func aRefusingClipboardFails() {
        let (board, _, paster) = make([rich])
        board.refuses = true
        #expect(paster.deliver("Bonjour", output: .copy) == .failed)
        #expect(paster.deliver("Bonjour", output: .paste) == .failed)
    }
}

struct CapsulePlacementTests {
    private let screen = CGRect(x: 0, y: 0, width: 1512, height: 982)
    private let size = CGSize(width: 440, height: 48)

    @Test func underTheMenuBarWithoutANotch() {
        let frame = CapsulePlacement.frame(size: size, screen: screen, visibleTop: 958, notch: nil, island: nil)
        #expect(frame == CGRect(x: 536, y: 958 - 6 - 48, width: 440, height: 48))
    }

    @Test func underTheNotch() {
        let notch = CGRect(x: 662, y: 950, width: 188, height: 32)
        let frame = CapsulePlacement.frame(size: size, screen: screen, visibleTop: 950, notch: notch, island: nil)
        #expect(frame.maxY == 944)
        #expect(frame.midX == notch.midX)
    }

    @Test func underTheCallsIslandOnTheSameScreen() {
        let notch = CGRect(x: 662, y: 950, width: 188, height: 32)
        let island = CGRect(x: 556, y: 850, width: 400, height: 132)
        let frame = CapsulePlacement.frame(size: size, screen: screen, visibleTop: 950, notch: notch, island: island)
        #expect(frame.maxY == 844)
        // An island on another screen does not move it.
        let elsewhere = island.offsetBy(dx: 3000, dy: 0)
        #expect(CapsulePlacement.frame(size: size, screen: screen, visibleTop: 950, notch: notch, island: elsewhere).maxY == 944)
    }

    @Test func onASecondScreenItStaysOnIt() {
        let right = CGRect(x: 1512, y: -200, width: 2560, height: 1440)
        let frame = CapsulePlacement.frame(size: size, screen: right, visibleTop: 1215, notch: nil, island: nil)
        #expect(right.contains(frame))
        #expect(frame.midX == right.midX)
    }
}
