// Hex's tests (github.com/anomalyco/hex, MIT, commit 2bf034f), ported with their inputs and
// expected outputs: src/capture_host/drawing.rs, crates/capture/src/hosted_input.rs, and the ink
// rules of crates/capture/src/capture.rs.

import SondineAnnotate
import Testing

struct DrawingTests {
    /// Sondine's own: a press is timed by its events, not by when the main thread handled them, so
    /// a release handled 600 ms late (a busy main thread) does not draw.
    @Test func aShortPressHandledLateDoesNotDraw() {
        let press = keyEventMs(eventUptime: 100.000, handledUptime: 100.010)
        let release = keyEventMs(eventUptime: 100.080, handledUptime: 100.680)
        #expect(press == 100_000)
        #expect(release == 100_080)
        var d = Drawing()
        d.keyDown(now: press)
        #expect(!keyUp(&d, now: release))
        // Timed when handled, the same release would have read as a hold that drew.
        var late = Drawing()
        late.keyDown(now: press)
        #expect(keyUp(&late, now: 100_680))
    }

    /// An event time missing, or later than its handling (a clock it is not), gives way.
    @Test func aKeyWithoutATrustworthyTimeTakesItsHandlingTime() {
        #expect(keyEventMs(eventUptime: nil, handledUptime: 5.5) == 5_500)
        #expect(keyEventMs(eventUptime: 0, handledUptime: 5.5) == 5_500)
        #expect(keyEventMs(eventUptime: 9, handledUptime: 5.5) == 5_500)
    }

    /// drawing.rs: held past the hold, the key draws until it comes up; autorepeat keeps the press.
    @Test func theKeyHeldDrawsAfterTheHold() {
        var d = Drawing()
        d.keyDown(now: 0)
        #expect(!d.drawing(now: 249))
        d.keyDown(now: 200)
        #expect(d.drawing(now: 250))
        #expect(keyUp(&d, now: 400))
        #expect(!d.drawing(now: 500))
    }

    /// drawing.rs `capture_end_while_key_held_resets_so_next_tap_stops`: a capture ending while the
    /// key is held forgets it.
    @Test func aResetForgetsTheKey() {
        var d = Drawing()
        d.keyDown(now: 0)
        d.reset()
        #expect(!d.drawing(now: 1_000))
        #expect(!keyUp(&d, now: 1_000))
    }
}

private func step(
    _ gate: inout DrawGate, _ input: DrawGate.Input, held: Modifiers, now: UInt64, keyDownAt: UInt64?, lastKeystrokeAt: UInt64?,
    flagsCount: UInt64? = nil
) -> DrawVerdict {
    gate.step(input, held: held, now: now, keyDownAt: keyDownAt, lastKeystrokeAt: lastKeystrokeAt, flagsCount: flagsCount)
}

private func keyUp(_ drawing: inout Drawing, now: UInt64) -> Bool { drawing.keyUp(now: now) }

/// The draw key and its guards (ADR 065, amended 2026-12-16): Sondine's own.
struct DrawKeyTests {
    private let leftShift = Modifiers(shift: true, device: DeviceModifier.leftShift)
    private let rightOption = Modifiers(option: true, device: DeviceModifier.rightOption)

    @Test func theWireNamesModifiersSidesAndFn() {
        #expect(DrawKey(wire: "shift") == .standard)
        #expect(DrawKey(wire: "right-option") == DrawKey(parts: [.init(.option, .right)]))
        #expect(DrawKey(wire: "control+option")?.parts.count == 2)
        #expect(DrawKey(wire: "fn") == DrawKey(parts: [.init(.fn)]))
        for bad in ["", "a", "left-fn", "shift+right-shift", "shift+", "hyper", "shift+control+option+command+fn"] {
            #expect(DrawKey(wire: bad) == nil, "accepted \(bad)")
        }
    }

    @Test func aOneSidedKeyNeedsItsSideAndNotTheOther() {
        let key = DrawKey(parts: [.init(.option, .right)])
        #expect(key.state(rightOption) == (true, false))
        #expect(key.state(Modifiers(option: true, device: DeviceModifier.leftOption)).key == false)
        #expect(key.state(Modifiers(option: true, device: DeviceModifier.leftOption | DeviceModifier.rightOption)) == (true, true))
        // No device bits: no guess.
        #expect(key.state(Modifiers(option: true)).key == false)
        #expect(key.state(Modifiers(option: true, shift: true, device: DeviceModifier.rightOption)) == (true, true))
    }

    @Test func eitherShiftIsTheDefaultAndFnIsItsOwn() {
        #expect(DrawKey.standard.state(leftShift) == (true, false))
        #expect(DrawKey.standard.state(Modifiers(shift: true, device: DeviceModifier.rightShift)) == (true, false))
        #expect(DrawKey.standard.state(Modifiers(shift: true, function: true)) == (true, true))
        let fn = DrawKey(parts: [.init(.fn)])
        #expect(fn.state(Modifiers(function: true)) == (true, false))
        let chord = DrawKey(wire: "control+option")!
        #expect(chord.state(Modifiers(control: true, option: true)) == (true, false))
        #expect(chord.state(Modifiers(control: true)).key == false)
    }

    private func gate(_ key: DrawKey = .standard) -> DrawGate { DrawGate(key: key) }

    @Test func shiftInksOnlyOnceHeld250Ms() {
        var g = gate()
        #expect(step(&g, .move, held: leftShift, now: 1_000, keyDownAt: 1_000, lastKeystrokeAt: nil) == .idle)
        #expect(step(&g, .move, held: leftShift, now: 1_249, keyDownAt: 1_000, lastKeystrokeAt: nil) == .idle)
        #expect(step(&g, .move, held: leftShift, now: 1_250, keyDownAt: 1_000, lastKeystrokeAt: nil) == .ink)
        #expect(step(&g, .move, held: Modifiers(), now: 1_300, keyDownAt: nil, lastKeystrokeAt: nil) == .idle)
    }

    @Test func withoutTheKeysTimeTheHoldCountsFromItsFirstEvent() {
        var g = gate()
        #expect(step(&g, .move, held: leftShift, now: 5_000, keyDownAt: nil, lastKeystrokeAt: nil) == .idle)
        #expect(step(&g, .move, held: leftShift, now: 5_250, keyDownAt: nil, lastKeystrokeAt: nil) == .ink)
    }

    @Test func shiftClickIsASelectionNeverInk() {
        var g = gate()
        _ = g.step(.move, held: leftShift, now: 1_300, keyDownAt: 1_000, lastKeystrokeAt: nil)
        #expect(step(&g, .button, held: leftShift, now: 1_400, keyDownAt: 1_000, lastKeystrokeAt: nil) == .cancel)
        #expect(g.voided)
        // Moving on with ⇧ still down, after the click: still nothing.
        #expect(step(&g, .move, held: leftShift, now: 2_000, keyDownAt: 1_000, lastKeystrokeAt: nil) == .idle)
        // ⇧ up, then down again: it draws once more.
        _ = g.step(.move, held: Modifiers(), now: 2_100, keyDownAt: nil, lastKeystrokeAt: nil)
        _ = g.step(.move, held: leftShift, now: 3_000, keyDownAt: 3_000, lastKeystrokeAt: nil)
        #expect(step(&g, .move, held: leftShift, now: 3_300, keyDownAt: 3_000, lastKeystrokeAt: nil) == .ink)
    }

    @Test func shiftScrollIsASidewaysScrollNeverInk() {
        var g = gate()
        #expect(step(&g, .scroll, held: leftShift, now: 1_000, keyDownAt: 900, lastKeystrokeAt: nil) == .cancel)
        #expect(step(&g, .move, held: leftShift, now: 1_500, keyDownAt: 900, lastKeystrokeAt: nil) == .idle)
    }

    @Test func typingWithShiftIsNeverInk() {
        var g = gate()
        // A capital typed while ⇧ is down: a keystroke after the key went down.
        #expect(step(&g, .move, held: leftShift, now: 1_400, keyDownAt: 1_000, lastKeystrokeAt: 1_100) == .cancel)
        #expect(step(&g, .move, held: leftShift, now: 1_600, keyDownAt: 1_000, lastKeystrokeAt: 1_100) == .idle)
        // Typing before ⇧ went down does not count.
        var h = gate()
        #expect(step(&h, .move, held: leftShift, now: 3_300, keyDownAt: 3_000, lastKeystrokeAt: 2_900) == .ink)
    }

    @Test func aShiftLeftOverFromAChordWaitsToComeUp() {
        var g = gate()
        #expect(step(&g, .move, held: Modifiers(command: true, shift: true), now: 0, keyDownAt: 0, lastKeystrokeAt: nil) == .idle)
        #expect(step(&g, .move, held: leftShift, now: 1_000, keyDownAt: 0, lastKeystrokeAt: nil) == .idle)
        _ = g.step(.move, held: Modifiers(), now: 1_100, keyDownAt: nil, lastKeystrokeAt: nil)
        _ = g.step(.move, held: leftShift, now: 1_200, keyDownAt: 1_200, lastKeystrokeAt: nil)
        #expect(step(&g, .move, held: leftShift, now: 1_450, keyDownAt: 1_200, lastKeystrokeAt: nil) == .ink)
    }

    @Test func aDragUnderWayIsAButton() {
        let point = PointerInput.moved(x: 1, y: 1, modifiers: leftShift)
        #expect(DrawGate.Input.of(point, buttonsDown: true) == .button)
        #expect(DrawGate.Input.of(point, buttonsDown: false) == .move)
        #expect(DrawGate.Input.of(.button(down: false, right: false, x: 1, y: 1, modifiers: leftShift), buttonsDown: true) == .button)
        #expect(DrawGate.Input.of(.scroll(x: 1, y: 1, dx: 0, dy: 2), buttonsDown: false) == .scroll)
        // A drag in a design app, then ⇧ to lock its axis: nothing drawn, and so nothing filmed.
        var g = gate()
        #expect(step(&g, .of(point, buttonsDown: true), held: leftShift, now: 1_400, keyDownAt: 1_000, lastKeystrokeAt: nil) == .cancel)
        #expect(step(&g, .move, held: leftShift, now: 1_600, keyDownAt: 1_000, lastKeystrokeAt: nil) == .idle)
    }

    @Test func aNewPressMadeWithThePointerStillDrawsAgain() {
        // ⇧-click: voided at the 10th change of the modifiers.
        var g = gate()
        #expect(step(&g, .button, held: leftShift, now: 1_000, keyDownAt: 900, lastKeystrokeAt: nil, flagsCount: 10) == .cancel)
        // ⇧ up and down again with no pointer event between: two changes.
        #expect(step(&g, .move, held: leftShift, now: 3_300, keyDownAt: 3_000, lastKeystrokeAt: nil, flagsCount: 12) == .ink)
        // A ⇧ left over from ⌘⇧T: ⌘ let go is one change, ⇧ stays blocked.
        var h = gate()
        #expect(step(&h, .move, held: Modifiers(command: true, shift: true), now: 0, keyDownAt: 0, lastKeystrokeAt: nil, flagsCount: 20) == .idle)
        #expect(step(&h, .move, held: leftShift, now: 1_000, keyDownAt: 500, lastKeystrokeAt: nil, flagsCount: 21) == .idle)
        // Let go and pressed again: two more.
        #expect(step(&h, .move, held: leftShift, now: 2_000, keyDownAt: 1_500, lastKeystrokeAt: nil, flagsCount: 23) == .ink)
    }

    @Test func aRightModifierKeyHasTheSameGuards() {
        var g = gate(DrawKey(parts: [.init(.option, .right)]))
        #expect(step(&g, .move, held: rightOption, now: 1_250, keyDownAt: 1_000, lastKeystrokeAt: nil) == .ink)
        #expect(step(&g, .button, held: rightOption, now: 1_300, keyDownAt: 1_000, lastKeystrokeAt: nil) == .cancel)
        var typing = gate(DrawKey(parts: [.init(.option, .right)]))
        #expect(step(&typing, .move, held: rightOption, now: 1_300, keyDownAt: 1_000, lastKeystrokeAt: 1_200) == .cancel)
        var scrolling = gate(DrawKey(parts: [.init(.option, .right)]))
        #expect(step(&scrolling, .scroll, held: rightOption, now: 1_300, keyDownAt: 1_000, lastKeystrokeAt: nil) == .cancel)
        // ⇧ alone is not this key.
        var other = gate(DrawKey(parts: [.init(.option, .right)]))
        #expect(step(&other, .move, held: leftShift, now: 2_000, keyDownAt: 1_000, lastKeystrokeAt: nil) == .idle)
    }
}

/// Pointing phrases (ADR 065, amended 2026-12-16): an attention verb and a word that points.
struct PointingPhraseTests {
    private func words(_ texts: [String], gapMs: UInt64 = 100) -> [PointingPhrase.Word] {
        var t: UInt64 = 1_000_000
        return texts.map { text in
            defer { t += 300_000 + gapMs * 1_000 }
            return PointingPhrase.Word(startUs: t, endUs: t + 300_000, text: text)
        }
    }

    @Test func aPhraseInEachLanguageIsHeard() {
        for phrase in [
            ["regarde", "ici"], ["regardez", "ça"], ["regarde", "là"], ["ici", "regarde"], ["look", "here"],
            ["look", "at", "this"], ["mira", "aquí"], ["schau", "mal", "hier"], ["guarda", "qui"], ["kijk", "daar"],
            ["смотри", "сюда", "здесь"],
        ] {
            #expect(PointingPhrase.ends(in: words(phrase)).count == 1, "missed \(phrase)")
        }
    }

    /// Téo's calls over a month: these came back 2 to 15 times an hour, as filler.
    @Test func fillerPairsAreNot() {
        for phrase in [
            ["c'est", "ça", "voilà"], ["voilà", "là"], ["là", "maintenant"], ["tu", "vois", "ça"], ["tu", "vois", "là"],
            ["now", "that"], ["here's", "that"], ["here", "this"], ["voilà", "voilà"], ["maintenant", "ici"],
        ] {
            #expect(PointingPhrase.ends(in: words(phrase)).isEmpty, "heard \(phrase)")
        }
    }

    @Test func aVerbAloneIsNot() {
        for phrase in [["regarde"], ["je", "regarde", "demain"], ["look", "we", "can", "go"], ["regarde", "regardez"]] {
            #expect(PointingPhrase.ends(in: words(phrase)).isEmpty, "heard \(phrase)")
        }
    }

    @Test func cuesTooFarApartAreNot() {
        #expect(PointingPhrase.ends(in: words(["regarde", "ici"], gapMs: 2_500)).isEmpty)
        #expect(PointingPhrase.ends(in: words(["regarde", "bien", "le", "truc", "ici"])).isEmpty)
    }

    @Test func thePhraseEndsAtItsSecondCue() {
        let heard = words(["alors", "regarde", "ici"])
        #expect(PointingPhrase.ends(in: heard) == [heard[2].endUs])
    }
}

private let shift = Modifiers(shift: true)
private let optionShift = Modifiers(option: true, shift: true)
private let commandControlOptionShift = Modifiers(command: true, control: true, option: true, shift: true)

private func moved(_ input: inout PointerTranslator, _ modifiers: Modifiers) -> Bool {
    guard case let .move(_, _, _, shiftOnly)? = input.translate(tMs: 1, .moved(x: 0, y: 0, modifiers: modifiers)) else {
        Issue.record("not a move")
        return false
    }
    return shiftOnly
}

struct PointerTranslatorTests {
    /// hosted_input.rs `shift_alone_inks_but_shift_left_from_a_chord_does_not`.
    @Test func shiftAloneInksButShiftLeftFromAChordDoesNot() {
        var input = PointerTranslator()
        #expect(moved(&input, shift))
        #expect(!moved(&input, Modifiers()))
        #expect(!moved(&input, optionShift))
        #expect(!moved(&input, shift))
        #expect(!moved(&input, Modifiers()))
        #expect(moved(&input, shift))
    }

    /// Sondine's key is ⌃⌥⌘A: with ⇧ added to it, the same rule holds.
    @Test func shiftHeldWithTheAnnotationKeyWaitsToComeUp() {
        var input = PointerTranslator()
        #expect(!moved(&input, commandControlOptionShift))
        #expect(!moved(&input, shift))
        #expect(!moved(&input, Modifiers()))
        #expect(moved(&input, shift))
    }

    /// hosted_input.rs `a_capture_started_by_its_shortcut_waits_for_shift_to_come_up`.
    @Test func anAnnotationStartedWithShiftHeldWaitsForItToComeUp() {
        var input = PointerTranslator(shiftHeld: true)
        #expect(!moved(&input, shift))
        #expect(!moved(&input, Modifiers()))
        #expect(moved(&input, shift))
    }

    /// hosted_input.rs `a_capture_started_without_shift_held_inks_from_the_first_stroke`.
    @Test func anAnnotationStartedWithoutShiftInksFromTheFirstStroke() {
        var input = PointerTranslator(shiftHeld: false)
        #expect(moved(&input, shift))
    }

    /// hosted_input.rs `a_click_with_the_chords_shift_still_held_is_no_pin`.
    @Test func aClickWithTheChordsShiftStillHeldIsNotInk() {
        var input = PointerTranslator(shiftHeld: true)
        func click(_ down: Bool, _ modifiers: Modifiers) -> Bool {
            switch input.translate(tMs: 1, .button(down: down, right: false, x: 0, y: 0, modifiers: modifiers)) {
            case let .buttonDown(_, _, _, _, shiftOnly)?, let .buttonUp(_, _, _, _, shiftOnly)?: return shiftOnly
            default:
                Issue.record("not a button")
                return false
            }
        }
        #expect(!click(true, shift))
        #expect(!click(false, shift))
        #expect(!click(true, Modifiers()))
        #expect(click(true, shift))
    }

    /// hosted_input.rs `modifier_changes_move_the_ink_like_pointer_moves`.
    @Test func modifierChangesMoveTheInkLikePointerMoves() {
        var input = PointerTranslator()
        do {
            let holds = input.translate(tMs: 7, .modifiersChanged(x: 3, y: 4, modifiers: shift)) == .move(tMs: 7, x: 3, y: 4, shiftOnly: true)
            #expect(holds)
        }
    }

    /// hosted_input.rs `buttons_carry_whether_shift_was_held_alone`.
    @Test func buttonsCarryWhetherShiftWasHeldAlone() {
        var input = PointerTranslator()
        do {
            let holds = input.translate(tMs: 5, .button(down: true, right: false, x: 1, y: 2, modifiers: shift)) == .buttonDown(tMs: 5, x: 1, y: 2, right: false, shiftOnly: true)
            #expect(holds)
        }
        do {
            let holds = input.translate(tMs: 6, .button(down: false, right: true, x: 1, y: 2, modifiers: optionShift)) == .buttonUp(tMs: 6, x: 1, y: 2, right: true, shiftOnly: false)
            #expect(holds)
        }
    }

    /// hosted_input.rs `empty_scrolls_are_dropped`.
    @Test func emptyScrollsAreDropped() {
        var input = PointerTranslator()
        do {
            let holds = input.translate(tMs: 1, .scroll(x: 0, y: 0, dx: 0, dy: 0)) == nil
            #expect(holds)
        }
        do {
            let holds = input.translate(tMs: 1, .scroll(x: 0, y: 0, dx: 0, dy: -3)) != nil
            #expect(holds)
        }
    }
}

private let target = InkTarget(x: 100, y: 50, width: 1_000, height: 500)

struct InkRecorderTests {
    @Test func pureShiftMovesDrawAStrokeKeptWhenItIsInk() {
        var recorder = InkRecorder(target: target)
        do {
            let holds = recorder.handle(.move(tMs: 10, x: 200, y: 100, shiftOnly: true))
            #expect(holds)
        }
        do {
            let holds = recorder.handle(.move(tMs: 20, x: 210, y: 100, shiftOnly: true))
            #expect(holds)
        }
        // Under 1.5 pt from the last point: not kept.
        do {
            let holds = !recorder.handle(.move(tMs: 25, x: 211, y: 100, shiftOnly: true))
            #expect(holds)
        }
        #expect(recorder.live?.pts == [1_000, 1_000, 0, 1_100, 1_000, 10])
        do {
            let holds = recorder.handle(.move(tMs: 30, x: 220, y: 100, shiftOnly: false))
            #expect(holds)
        }
        #expect(recorder.live == nil)
        #expect(recorder.strokes.count == 1)
        #expect(recorder.strokes[0].t0 == 10)
        #expect(recorder.strokes[0].fw == 1_000)
    }

    /// capture.rs `is_real_ink`: two points spanning 6 pt at least.
    @Test func aTwitchOfShiftIsNotInk() {
        var recorder = InkRecorder(target: target)
        recorder.handle(.move(tMs: 10, x: 200, y: 100, shiftOnly: true))
        recorder.handle(.move(tMs: 20, x: 204, y: 100, shiftOnly: true))
        recorder.handle(.move(tMs: 30, x: 204, y: 100, shiftOnly: false))
        #expect(recorder.strokes.isEmpty)
    }

    @Test func outsideTheFilmedDisplayNothingDraws() {
        var recorder = InkRecorder(target: target)
        do {
            let holds = !recorder.handle(.move(tMs: 10, x: 50, y: 20, shiftOnly: true))
            #expect(holds)
        }
        #expect(recorder.live == nil)
    }

    /// capture.rs `pointer_up`: under 12 pt a click, else a drag; a ⇧-click is drawing.
    @Test func pressesBecomeClicksOrDragsAndAShiftClickIsDrawing() {
        var recorder = InkRecorder(target: target)
        recorder.handle(.buttonDown(tMs: 1, x: 600, y: 300, right: false, shiftOnly: false))
        recorder.handle(.buttonUp(tMs: 2, x: 605, y: 300, right: false, shiftOnly: false))
        recorder.handle(.buttonDown(tMs: 3, x: 600, y: 300, right: false, shiftOnly: false))
        recorder.handle(.buttonUp(tMs: 9, x: 700, y: 300, right: false, shiftOnly: false))
        recorder.handle(.buttonDown(tMs: 10, x: 600, y: 300, right: false, shiftOnly: true))
        recorder.handle(.buttonUp(tMs: 11, x: 600, y: 300, right: false, shiftOnly: true))
        let (_, events) = recorder.finish()
        #expect(events == [
            .click(t: 1, x: 0.5, y: 0.5, button: "left"),
            .drag(t: 3, t1: 9, x0: 0.5, y0: 0.5, x1: 0.6, y1: 0.5),
        ])
    }

    /// capture.rs `scroll_at`: scrolls within 1.5 s join.
    @Test func scrollsCloseTogetherJoin() {
        var recorder = InkRecorder(target: target)
        recorder.handle(.scroll(tMs: 0, x: 600, y: 300, dx: 0, dy: -3))
        recorder.handle(.scroll(tMs: 1_000, x: 600, y: 300, dx: 0, dy: -2))
        recorder.handle(.scroll(tMs: 3_000, x: 600, y: 300, dx: 1, dy: 0))
        let (_, events) = recorder.finish()
        #expect(events == [.scroll(t: 1_000, x: 0.5, y: 0.5, dx: 0, dy: -5), .scroll(t: 3_000, x: 0.5, y: 0.5, dx: 1, dy: 0)])
    }

    /// Ending the annotation keeps the stroke under way when it is ink; `endStroke` lifts it.
    @Test func theLiveStrokeIsKeptAtTheEnd() {
        var recorder = InkRecorder(target: target)
        recorder.handle(.move(tMs: 10, x: 200, y: 100, shiftOnly: true))
        recorder.handle(.move(tMs: 20, x: 300, y: 100, shiftOnly: true))
        do {
            let holds = recorder.finish().strokes.count == 1
            #expect(holds)
        }
        recorder.handle(.move(tMs: 30, x: 200, y: 100, shiftOnly: true))
        recorder.handle(.move(tMs: 40, x: 300, y: 100, shiftOnly: true))
        do {
            let holds = recorder.endStroke(atMs: 50)
            #expect(holds)
        }
        #expect(recorder.strokes.count == 1)
    }

    /// A stroke keeps 2,400 points at most.
    @Test func aStrokeKeepsAtMost2400Points() {
        var recorder = InkRecorder(target: InkTarget(x: 0, y: 0, width: 10_000, height: 10_000))
        for i in 0 ..< 3_000 {
            recorder.handle(.move(tMs: UInt64(i), x: Double(i * 2 % 9_000), y: Double(i / 4_500 * 10 + 10), shiftOnly: true))
        }
        #expect(recorder.live?.pts.count == 2_400 * 3)
    }
}

/// The captures of a call (ADR 065, amended 2026-12-16): a stroke is taken by one capture, once.
struct CaptureLedgerTests {
    final class Item {
        let name: String
        init(_ name: String) { self.name = name }
    }

    @Test func aCaptureTakesThePreparedStrokeOnce() {
        var ledger = CaptureLedger<Item>()
        let stroke = Item("stroke")
        ledger.prepare(stroke)
        // A phrase heard in the middle of the stroke: the capture begins with it.
        #expect(ledger.begin { Item("new") } === stroke)
        #expect(ledger.prepared == nil)
        ledger.end()
        // The next capture never finds the ended one's stroke.
        let next = ledger.begin { Item("next") }
        #expect(next.name == "next")
        #expect(ledger.closing.map(\.name) == ["stroke"])
    }

    @Test func endedCapturesWaitUntilSettled() {
        var ledger = CaptureLedger<Item>()
        let first = ledger.begin { Item("a") }
        ledger.end()
        let second = ledger.begin { Item("b") }
        #expect(ledger.item { $0 === first } === first)
        #expect(ledger.item { $0 === second } === second)
        ledger.settle { $0 === first }
        #expect(ledger.closing.isEmpty)
        #expect(ledger.end() === second)
        #expect(ledger.end() == nil)
    }
}
