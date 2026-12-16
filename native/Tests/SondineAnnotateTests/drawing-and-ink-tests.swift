// Hex's tests (github.com/anomalyco/hex, MIT, commit 2bf034f), ported with their inputs and
// expected outputs: src/capture_host/drawing.rs, crates/capture/src/hosted_input.rs, and the ink
// rules of crates/capture/src/capture.rs.

import SondineAnnotate
import Testing

struct DrawingTests {
    /// Sondine's own: a tap is timed by its events, not by when the main thread handled them, so a
    /// release handled 600 ms late (a busy main thread) still ends the annotation.
    @Test func aTapHandledLateIsStillATap() {
        let press = keyEventMs(eventUptime: 100.000, handledUptime: 100.010)
        let release = keyEventMs(eventUptime: 100.080, handledUptime: 100.680)
        #expect(press == 100_000)
        #expect(release == 100_080)
        var d = Drawing()
        d.keyDown(now: press)
        do {
            let holds = d.keyUp(now: release) == (.tap, false)
            #expect(holds)
        }
        // Timed when handled, the same release would have read as a hold that drew.
        var late = Drawing()
        late.keyDown(now: press)
        do {
            let holds = late.keyUp(now: 100_680).0 == .drew
            #expect(holds)
        }
    }

    /// An event time missing, or later than its handling (a clock it is not), gives way.
    @Test func aKeyWithoutATrustworthyTimeTakesItsHandlingTime() {
        #expect(keyEventMs(eventUptime: nil, handledUptime: 5.5) == 5_500)
        #expect(keyEventMs(eventUptime: 0, handledUptime: 5.5) == 5_500)
        #expect(keyEventMs(eventUptime: 9, handledUptime: 5.5) == 5_500)
    }

    /// drawing.rs `capture_end_while_key_held_resets_so_next_tap_stops`.
    @Test func anEndWhileTheKeyIsHeldResetsSoTheNextTapStops() {
        var d = Drawing()
        d.keyDown(now: 0)
        let held = 2 * drawHoldMs
        #expect(d.drawing(armed: true, now: held))
        #expect(d.inking(armed: true, now: held))
        d.reset()
        #expect(!d.drawing(armed: true, now: held))
        #expect(!d.inking(armed: true, now: held))
        let next = held + 1_000
        d.keyDown(now: next)
        do {
            let holds = d.keyUp(now: next + 40) == (.tap, false)
            #expect(holds)
        }
    }

    /// drawing.rs `mouse_button_during_key_hold_never_leaves_stale_pen_button`.
    @Test func aButtonDuringAKeyHoldNeverLeavesAStalePenButton() {
        var d = Drawing()
        d.keyDown(now: 0)
        let held = drawHoldMs
        #expect(d.drawing(armed: true, now: held))
        #expect(d.inking(armed: true, now: held))
        do {
            let holds = !d.penButton(down: true, armed: true, now: held)
            #expect(holds)
        }
        do {
            let holds = !d.penButton(down: false, armed: true, now: held)
            #expect(holds)
        }
        do {
            let holds = d.keyUp(now: held + 10) == (.drew, true)
            #expect(holds)
        }
        do {
            let holds = d.setPen(true, armed: true).changed
            #expect(holds)
        }
        #expect(d.drawing(armed: true, now: held))
        #expect(!d.inking(armed: true, now: held))
    }

    /// drawing.rs `pen_mode_inks_only_while_button_down_and_ends_stroke_on_release`.
    @Test func thePenInksOnlyWhileTheButtonIsDown() {
        var d = Drawing()
        do {
            let holds = d.setPen(true, armed: true).changed
            #expect(holds)
        }
        #expect(d.drawing(armed: true, now: 0))
        #expect(!d.inking(armed: true, now: 0))
        do {
            let holds = !d.penButton(down: true, armed: true, now: 0)
            #expect(holds)
        }
        #expect(d.inking(armed: true, now: 0))
        do {
            let holds = d.penButton(down: false, armed: true, now: 0)
            #expect(holds)
        }
        #expect(!d.inking(armed: true, now: 0))
        #expect(d.drawing(armed: true, now: 0))
        // Holding the key past the hold and letting go turns off the pen too.
        d.keyDown(now: 0)
        #expect(d.drawing(armed: true, now: 20))
        do {
            let holds = d.keyUp(now: drawHoldMs) == (.drew, true)
            #expect(holds)
        }
        #expect(!d.drawing(armed: true, now: drawHoldMs))
    }

    /// drawing.rs `escape_exits_drawing_and_reports_whether_anything_drew`.
    @Test func escapeExitsDrawingAndSaysWhetherAnythingDrew() {
        var d = Drawing()
        do {
            let holds = !d.exit(armed: true, now: 0)
            #expect(holds)
        }
        d.keyDown(now: 0)
        do {
            let holds = !d.exit(armed: true, now: 50)
            #expect(holds)
        }
        do {
            let holds = d.keyUp(now: drawHoldMs) == (.unpressed, false)
            #expect(holds)
        }
        d.keyDown(now: 0)
        do {
            let holds = d.exit(armed: true, now: drawHoldMs)
            #expect(holds)
        }
        #expect(!d.drawing(armed: true, now: drawHoldMs))
        _ = d.setPen(true, armed: true)
        do {
            let holds = d.exit(armed: true, now: drawHoldMs)
            #expect(holds)
        }
        #expect(!d.drawing(armed: true, now: drawHoldMs))
    }

    /// Nothing draws while no annotation is filmed.
    @Test func nothingDrawsUnarmed() {
        var d = Drawing()
        d.keyDown(now: 0)
        #expect(!d.drawing(armed: false, now: 1_000))
        #expect(!d.inking(armed: false, now: 1_000))
        do {
            let holds = !d.setPen(true, armed: false).on
            #expect(holds)
        }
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
