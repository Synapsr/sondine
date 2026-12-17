// Fewer repeated keyframes, each moment on its own display, a capture thrown away leaving nothing,
// and the draw key's press seen again (ADR 065, after Téo's fourth test and its review). Sondine's
// own; frames synthesized.

import Foundation
@testable import SondineAnnotate
import Testing

/// A frame of one gray, with `band` rows of white at the top when asked (another screen).
private func screen(_ t: UInt64, _ level: UInt8, band: Int = 0, bandLevel: UInt8 = 255) -> RgbaFrame {
    let (width, height) = (64, 36)
    var rgba = [UInt8](repeating: 255, count: width * height * 4)
    for y in 0 ..< height {
        for x in 0 ..< width {
            let o = (y * width + x) * 4
            let value: UInt8 = y < band ? bandLevel : level
            rgba[o] = value
            rgba[o + 1] = value
            rgba[o + 2] = value
        }
    }
    return RgbaFrame(tMs: t, width: width, height: height, rgba: rgba)
}

private func keyframe(_ index: Int, _ t: UInt64, _ reason: KeyframeReason, said: String?, event: String = "scene changed", markId: String? = nil) -> Keyframe {
    Keyframe(index: index, t: t, reason: reason, file: String(format: "frames/frame-%02d.png", index), event: event, said: said, markId: markId)
}

private func mark(_ id: String, stroke: Int, t: UInt64, frame: String) -> Mark {
    Mark(id: id, strokes: [stroke], t0: t, t1: t + 200, boxNorm: [0.4, 0.4, 0.6, 0.6], shape: .circle, from: nil, to: nil, pin: nil, description: "circled", frame: frame)
}

private func stroke(_ t: UInt64) -> Stroke { Stroke(t0: t, t1: t + 200, fw: 1_710, fh: 1_107, pts: [5_000, 5_000, 0, 5_100, 5_000, 200]) }

struct RepeatedKeyframeTests {
    @Test func aBareRepeatGoesAndItsWordsStay() {
        let selected: [SelectedKeyframe] = [
            (keyframe(1, 1_000, .sceneChange, said: "first"), screen(1_000, 100)),
            (keyframe(2, 3_000, .speech, said: "second", event: "said “ici”"), screen(3_000, 100)),
            (keyframe(3, 6_000, .sceneChange, said: "third"), screen(6_000, 100, band: 18)),
        ]
        var marks: [Mark] = []
        let kept = dropRepeatedKeyframes(selected, moments: [0, 0, 0], strokes: [], marks: &marks)
        #expect(kept.map(\.keyframe.t) == [3_000, 6_000])
        // The cue stays (the stronger reason), with the words of both, in order.
        #expect(kept[0].keyframe.said == "first second")
        #expect(kept.map(\.keyframe.index) == [1, 2])
        #expect(kept.map(\.keyframe.file) == ["frames/frame-01.png", "frames/frame-02.png"])
    }

    @Test func aClickKeepsItsEventWhenItsTwinStays() {
        let selected: [SelectedKeyframe] = [
            (keyframe(1, 1_000, .click, said: nil, event: "clicked (x 0.50, y 0.50)"), screen(1_000, 100)),
            (keyframe(2, 1_900, .click, said: "after", event: "clicked (x 0.20, y 0.20)"), screen(1_900, 100)),
        ]
        var marks: [Mark] = []
        let kept = dropRepeatedKeyframes(selected, moments: [0, 0], strokes: [], marks: &marks)
        #expect(kept.count == 1)
        #expect(kept[0].keyframe.event == "clicked (x 0.50, y 0.50); clicked (x 0.20, y 0.20)")
        #expect(kept[0].keyframe.said == "after")
    }

    @Test func inkIsNeverDroppedAndTheBareTwinGoes() {
        // The screen is the same; only the ink differs: the inked keyframe stays.
        let selected: [SelectedKeyframe] = [
            (keyframe(1, 1_000, .click, said: "look", event: "clicked (x 0.50, y 0.50)"), screen(1_000, 100)),
            (keyframe(2, 2_000, .mark, said: "here", event: "circled", markId: "m1"), screen(2_000, 100)),
            (keyframe(3, 2_500, .mark, said: "and here", event: "circled", markId: "m2"), screen(2_500, 100)),
        ]
        var marks = [mark("m1", stroke: 0, t: 1_800, frame: "frames/frame-02.png"), mark("m2", stroke: 1, t: 2_300, frame: "frames/frame-03.png")]
        let kept = dropRepeatedKeyframes(selected, moments: [0, 0, 0], strokes: [stroke(1_800), stroke(2_300)], marks: &marks)
        #expect(kept.map(\.keyframe.t) == [2_000, 2_500])
        #expect(kept[0].keyframe.said == "look here")
        // Each mark still names its own keyframe, renumbered.
        #expect(marks.map(\.frame) == ["frames/frame-01.png", "frames/frame-02.png"])
        #expect(kept.map(\.keyframe.markId) == ["m1", "m2"])
    }

    @Test func aWindowScrolledALittleIsTheSameScreen() {
        // The same window scrolled: its top lines a little lighter (0.11 apart, over Hex's 0.08).
        let selected: [SelectedKeyframe] = [
            (keyframe(1, 1_000, .sceneChange, said: "one"), screen(1_000, 100)),
            (keyframe(2, 3_000, .sceneChange, said: "two"), screen(3_000, 100, band: 6, bandLevel: 120)),
        ]
        let window = WindowEntry(id: 7, app: "T3 Code", bounds: SIMD4(0, 0, 64, 36), frontmost: true)
        var marks: [Mark] = []
        // Another window or none known: both stay.
        #expect(dropRepeatedKeyframes(selected, moments: [0, 0], strokes: [], marks: &marks).count == 2)
        // The same front window: one goes, the later (the screen as it settled), with both words.
        let kept = dropRepeatedKeyframes(selected, moments: [0, 0], strokes: [], marks: &marks, windows: [WindowSnapshot(t: 0, windows: [window])])
        #expect(kept.map(\.keyframe.t) == [3_000])
        #expect(kept[0].keyframe.said == "one two")
    }

    @Test func aStrokeOfNoMarkCountsAsInk() {
        let selected: [SelectedKeyframe] = [
            (keyframe(1, 1_000, .sceneChange, said: nil), screen(1_000, 100)),
            (keyframe(2, 1_500, .sceneChange, said: nil), screen(1_500, 100)),
        ]
        var marks: [Mark] = []
        // A stroke drawn at 1,400 ms with no mark: keyframe 2 shows it, keyframe 1 does not.
        let kept = dropRepeatedKeyframes(selected, moments: [0, 0], strokes: [stroke(1_400)], marks: &marks)
        #expect(kept.map(\.keyframe.t) == [1_500])
    }

    @Test func eachMomentKeepsOne() {
        // Two moments on the same unchanged screen: each keeps its keyframe.
        let selected: [SelectedKeyframe] = [
            (keyframe(1, 1_000, .sceneChange, said: "a"), screen(1_000, 100)),
            (keyframe(2, 2_000, .sceneChange, said: "b"), screen(2_000, 100)),
            (keyframe(3, 60_000, .sceneChange, said: "c"), screen(60_000, 100)),
        ]
        var marks: [Mark] = []
        let kept = dropRepeatedKeyframes(selected, moments: [0, 0, 1], strokes: [], marks: &marks)
        #expect(kept.map(\.keyframe.t) == [2_000, 60_000])
        #expect(kept.map(\.keyframe.said) == ["a b", "c"])
    }

    @Test func neverAcrossMoments() {
        // The second moment's first keyframe repeats the first moment's last screen: both stay,
        // each with its own words.
        let selected: [SelectedKeyframe] = [
            (keyframe(1, 1_000, .sceneChange, said: "a"), screen(1_000, 100)),
            (keyframe(2, 60_000, .sceneChange, said: "b"), screen(60_000, 100)),
            (keyframe(3, 61_000, .sceneChange, said: "c"), screen(61_000, 100)),
        ]
        var marks: [Mark] = []
        let kept = dropRepeatedKeyframes(selected, moments: [0, 1, 1], strokes: [], marks: &marks)
        #expect(kept.map(\.keyframe.t) == [1_000, 61_000])
        #expect(kept.map(\.keyframe.said) == ["a", "b c"])
    }

    @Test func theSelectionOfAStillScreenGivesOneKeyframePerMoment() {
        let moments = [AnnotationMoment(fromMs: 0, toMs: 10_000), AnnotationMoment(fromMs: 60_000, toMs: 70_000)]
        let stills = stride(from: 0, to: 10_000, by: 220).map { screen(UInt64($0), 90) }
            + stride(from: 60_000, to: 70_000, by: 220).map { screen(UInt64($0), 90) }
        var marks: [Mark] = []
        let selected = selectMomentKeyframes(stills: stills, moments: moments, marks: &marks, strokes: [], events: [], transcript: TranscriptData(), durationMs: 70_000)
        #expect(selected.count == 2)
        #expect(selected.map { momentIndex(of: $0.keyframe.t, in: moments) } == [0, 1])
    }

    @Test func aTimeBelongsToTheMomentItLeadsInto() {
        let moments = [AnnotationMoment(fromMs: 0, toMs: 10_000), AnnotationMoment(fromMs: 60_000, toMs: 70_000), AnnotationMoment(fromMs: 90_000, toMs: 95_000)]
        #expect(momentIndex(of: 5_000, in: moments) == 0)
        // The stroke that started moment 2 came before its film.
        #expect(momentIndex(of: 59_800, in: moments) == 1)
        #expect(momentIndex(of: 200_000, in: moments) == 2)
    }
}

struct MomentDisplayTests {
    @Test func eachPieceKeepsTheDisplayItFilmed() throws {
        let first = FilmDisplay(id: 1, frame: FilmRect(x: 0, y: 0, width: 1_710, height: 1_107), scale: 2)
        let second = FilmDisplay(id: 2, frame: FilmRect(x: 1_710, y: 0, width: 2_560, height: 1_440), scale: 1)
        let start: UInt64 = 1_000_000_000_000
        let record = AnnotationRecord(
            name: "annotation-001-r02.json", startNs: start, endNs: start + 80_000_000_000, display: first,
            pieces: [
                FilmPiece(file: "annotation-001-m01.mp4", kind: .filmed, startNs: start, durationMs: 10_000, width: 2, height: 2, fps: 60, display: first),
                FilmPiece(file: "annotation-001-m03.mp4", kind: .filmed, startNs: start + 60_000_000_000, durationMs: 10_000, width: 2, height: 2, fps: 60, display: second),
            ],
            strokes: [], events: []
        )
        let data = try JSONEncoder().encode(record)
        let read = try JSONDecoder().decode(AnnotationRecord.self, from: data)
        #expect(annotationMoments(read).map(\.display) == [first, second])
        // A piece written before has no display: its record's.
        let old = Data(#"{"file":"a.mp4","kind":"filmed","startNs":1,"durationMs":2,"width":2,"height":2,"fps":60}"#.utf8)
        #expect(try JSONDecoder().decode(FilmPiece.self, from: old).display == nil)
    }

    @Test func theMomentsCropsAreOne() {
        let a = AutocropInfo(label: "Discord", crops: [KeyframeCrop(index: 1, x: 0, y: 0, width: 10, height: 10, kind: .full, reason: "a")])
        let b = AutocropInfo(label: "Ardia", crops: [KeyframeCrop(index: 2, x: 0, y: 0, width: 10, height: 10, kind: .full, reason: "b")])
        let merged = mergedAutocrop([a, b, a])
        #expect(merged?.label == "Discord; Ardia")
        #expect(merged?.crops.map(\.index) == [1, 1, 2])
        let whole = AutocropInfo(label: wholeScreenLabel, crops: [KeyframeCrop(index: 3, x: 0, y: 0, width: 10, height: 10, kind: .full, reason: "no ink")])
        #expect(mergedAutocrop([a, whole])?.label == "Discord")
        #expect(mergedAutocrop([whole, whole])?.label == wholeScreenLabel)
        #expect(mergedAutocrop([]) == nil)
    }
}

struct ThrownAwayCaptureTests {
    @Test func theInkAndEventsOfACaptureThrownAwayGo() {
        var recorder = InkRecorder(target: InkTarget(x: 0, y: 0, width: 1_000, height: 800))
        recorder.handle(.move(tMs: 100, x: 100, y: 100, shiftOnly: true))
        recorder.handle(.move(tMs: 200, x: 300, y: 300, shiftOnly: true))
        recorder.handle(.move(tMs: 300, x: 300, y: 300, shiftOnly: false))
        recorder.handle(.buttonDown(tMs: 5_000, x: 10, y: 10, right: false, shiftOnly: false))
        recorder.handle(.buttonUp(tMs: 5_010, x: 10, y: 10, right: false, shiftOnly: false))
        #expect(recorder.strokes.count == 1)
        #expect(recorder.events.count == 1)
        recorder.drop(from: 4_000)
        #expect(recorder.strokes.count == 1)
        #expect(recorder.events.isEmpty)
        recorder.drop(from: 0)
        #expect(recorder.strokes.isEmpty)
    }

    @Test func theWindowsOfACaptureThrownAwayGo() {
        var log = WindowLog()
        let frame = TargetFrame(x: 0, y: 0, width: 1_000, height: 800, scale: 2)
        log.recordCursor(at: 100, xPt: 10, yPt: 10, frame: frame)
        log.recordCursor(at: 5_000, xPt: 500, yPt: 500, frame: frame)
        log.record(at: 5_000, windows: [], frontPid: 1, cursor: SIMD2(500, 500), costMs: 1)
        log.drop(from: 4_000)
        #expect(log.cursor.map(\.t) == [100])
        #expect(log.windows.allSatisfy { $0.t < 4_000 })
        // The next snapshot is due at once.
        #expect(log.isDue(at: 6_000))
    }
}

struct DrawGatePressTests {
    private let leftShift = Modifiers(shift: true, device: DeviceModifier.leftShift)

    /// ⇧ held, let go and pressed again with no pointer event between: the gate never saw the
    /// release. The new press is not the old one: its hold starts again, a key typed between the
    /// two presses is not counted against it.
    @Test func aPressSeenAgainAfterAnUnseenReleaseIsNew() {
        var g = DrawGate(key: .shiftAlone)
        #expect(g.step(.move, held: leftShift, now: 1_000, keyDownAt: 1_000, lastKeystrokeAt: nil, flagsCount: 10) == .idle)
        #expect(g.step(.move, held: leftShift, now: 1_300, keyDownAt: 1_000, lastKeystrokeAt: nil, flagsCount: 10) == .ink)
        // Released at 1,400 and pressed again at 5,000 (flags +2), a key typed at 3,000 in between.
        #expect(g.step(.move, held: leftShift, now: 5_050, keyDownAt: 5_000, lastKeystrokeAt: 3_000, flagsCount: 12) == .idle)
        #expect(g.note == .pressSeen)
        // Its own 250 ms hold.
        #expect(g.step(.move, held: leftShift, now: 5_150, keyDownAt: 5_000, lastKeystrokeAt: 3_000, flagsCount: 12) == .idle)
        #expect(g.step(.move, held: leftShift, now: 5_260, keyDownAt: 5_000, lastKeystrokeAt: 3_000, flagsCount: 12) == .ink)
    }

    @Test func aNewPressIsSeenByItsTimeAloneToo() {
        var g = DrawGate(key: .shiftAlone)
        _ = g.step(.move, held: leftShift, now: 1_000, keyDownAt: 1_000, lastKeystrokeAt: nil)
        #expect(g.step(.move, held: leftShift, now: 1_300, keyDownAt: 1_000, lastKeystrokeAt: nil) == .ink)
        #expect(g.step(.move, held: leftShift, now: 4_010, keyDownAt: 4_000, lastKeystrokeAt: 2_000) == .idle)
        #expect(g.note == .pressSeen)
    }

    private let leftControl = Modifiers(control: true, device: DeviceModifier.leftControl)

    @Test func controlAloneIsTheDefault() {
        #expect(DrawKey.standard == DrawKey(wire: "control"))
        #expect(DrawKey.standard.heldAlone == leftControl)
        var g = DrawGate()
        _ = g.step(.move, held: leftControl, now: 1_000, keyDownAt: 1_000, lastKeystrokeAt: nil)
        #expect(g.step(.move, held: leftControl, now: 1_300, keyDownAt: 1_000, lastKeystrokeAt: nil) == .ink)
    }

    /// ⌃ + click (a right click), ⌃ + scroll (macOS's zoom), ⌃ + an arrow (another Space):
    /// each voids the press.
    @Test func controlsOwnUsesNeverDraw() {
        var click = DrawGate()
        _ = click.step(.move, held: leftControl, now: 0, keyDownAt: 0, lastKeystrokeAt: nil)
        #expect(click.step(.button, held: leftControl, now: 400, keyDownAt: 0, lastKeystrokeAt: nil) == .cancel)
        #expect(click.note == .refusedClick)
        var scroll = DrawGate()
        _ = scroll.step(.move, held: leftControl, now: 0, keyDownAt: 0, lastKeystrokeAt: nil)
        #expect(scroll.step(.scroll, held: leftControl, now: 400, keyDownAt: 0, lastKeystrokeAt: nil) == .cancel)
        #expect(scroll.note == .refusedScroll)
        var arrow = DrawGate()
        _ = arrow.step(.move, held: leftControl, now: 0, keyDownAt: 0, lastKeystrokeAt: nil)
        // ← pressed 120 ms after ⌃, on the keyboard.
        #expect(arrow.step(.move, held: leftControl, now: 300, keyDownAt: 0, lastKeystrokeAt: 120) == .cancel)
        #expect(arrow.note == .refusedTyping)
        #expect(arrow.keystrokeGapMs == 120)
        // Nothing more until ⌃ comes up.
        #expect(arrow.step(.move, held: leftControl, now: 900, keyDownAt: 0, lastKeystrokeAt: 120) == .idle)
    }

    /// ⌃ still held after ⌃⌥⌘A: left over from the chord, it does not draw until a new press. Letting
    /// go of ⌘ then ⌥ is two changes of the modifiers (10 → 12) with ⌃ still held: no new press.
    @Test func controlLeftFromTheCaptureKeyWaits() {
        var g = DrawGate()
        let chord = Modifiers(command: true, control: true, option: true, device: DeviceModifier.leftControl | DeviceModifier.leftCommand | DeviceModifier.leftOption)
        #expect(g.step(.move, held: chord, now: 0, keyDownAt: 0, lastKeystrokeAt: nil, flagsCount: 10) == .idle)
        #expect(g.note == .refusedChord)
        #expect(g.step(.move, held: leftControl, now: 500, keyDownAt: 400, lastKeystrokeAt: nil, flagsCount: 12) == .idle)
        #expect(g.step(.move, held: leftControl, now: 2_000, keyDownAt: 400, lastKeystrokeAt: nil, flagsCount: 12) == .idle)
        // ⌃ let go (the poll sees it), then pressed again: a new press draws.
        g.observe(Modifiers())
        #expect(g.step(.move, held: leftControl, now: 3_000, keyDownAt: 2_900, lastKeystrokeAt: nil, flagsCount: 14) == .idle)
        #expect(g.step(.move, held: leftControl, now: 3_300, keyDownAt: 2_900, lastKeystrokeAt: nil, flagsCount: 14) == .ink)
    }

    /// No pointer event during the chord at all: the annotation key's press (or the poll seeing ⌃
    /// held with ⌘ and ⌥) is enough. ⌃ alone after it waits for its release.
    @Test func controlFromAChordUnseenByThePointerWaits() {
        var g = DrawGate()
        g.waitForRelease()
        #expect(g.step(.move, held: leftControl, now: 1_000, keyDownAt: 900, lastKeystrokeAt: nil, flagsCount: 22) == .idle)
        #expect(g.step(.move, held: leftControl, now: 1_400, keyDownAt: 900, lastKeystrokeAt: nil, flagsCount: 22) == .idle)
        var polled = DrawGate()
        polled.observe(Modifiers(command: true, control: true, option: true, device: DeviceModifier.leftControl))
        #expect(polled.step(.move, held: leftControl, now: 1_400, keyDownAt: 900, lastKeystrokeAt: nil, flagsCount: 24) == .idle)
        polled.observe(Modifiers())
        _ = polled.step(.move, held: leftControl, now: 2_000, keyDownAt: 1_950, lastKeystrokeAt: nil, flagsCount: 26)
        #expect(polled.step(.move, held: leftControl, now: 2_300, keyDownAt: 1_950, lastKeystrokeAt: nil, flagsCount: 26) == .ink)
    }

    /// A key-down an app posted (Discord, a paste, a utility) is no typing: the press goes on, it
    /// is only said, with how long after the press it came. One typed on the keyboard voids it.
    @Test func aKeystrokeAnAppPostedIsNoTyping() {
        var g = DrawGate()
        _ = g.step(.move, held: leftControl, now: 1_000, keyDownAt: 1_000, lastKeystrokeAt: 500, postedKeystrokeAt: 500)
        #expect(g.step(.move, held: leftControl, now: 1_100, keyDownAt: 1_000, lastKeystrokeAt: 500, postedKeystrokeAt: 1_060) == .idle)
        #expect(g.note == .postedKeystroke)
        #expect(g.keystrokeGapMs == 60)
        // Said once per press.
        #expect(g.step(.move, held: leftControl, now: 1_200, keyDownAt: 1_000, lastKeystrokeAt: 500, postedKeystrokeAt: 1_060) == .idle)
        #expect(g.note == nil)
        #expect(g.step(.move, held: leftControl, now: 1_300, keyDownAt: 1_000, lastKeystrokeAt: 500, postedKeystrokeAt: 1_060) == .ink)
    }

    /// A modifier an app posted (Universal Control…): the keyboard does not hold it. The press is the
    /// session's, its hold counts from it, and the session's keystrokes are typing.
    @Test func aPostedModifierKeepsItsHoldAndItsTypingGuard() {
        let posted = drawPressTimes(keyboardHolds: false, hidKeyDown: 100, sessionKeyDown: 5_000, hidKeystroke: 90, sessionKeystroke: 5_120)
        #expect(posted.keyDownAt == 5_000)
        #expect(posted.lastKeystrokeAt == 5_120)
        #expect(posted.postedKeystrokeAt == nil)
        var g = DrawGate()
        _ = g.step(.move, held: leftControl, now: 5_010, keyDownAt: posted.keyDownAt, lastKeystrokeAt: nil)
        #expect(g.step(.move, held: leftControl, now: 5_100, keyDownAt: posted.keyDownAt, lastKeystrokeAt: nil) == .idle)
        #expect(g.step(.move, held: leftControl, now: 5_200, keyDownAt: posted.keyDownAt, lastKeystrokeAt: posted.lastKeystrokeAt) == .cancel)
        #expect(g.note == .refusedTyping)
    }

    /// The keyboard holds the key: its own time, never the session's. A modifier change another app
    /// posts meanwhile (a KVM, a utility) does not restart the press, and a key-down an app posted
    /// (Discord) is never typing.
    @Test func aKeyboardPressIsTheKeyboardsWhateverAppsPost() {
        let real = drawPressTimes(keyboardHolds: true, hidKeyDown: 5_000, sessionKeyDown: 7_000, hidKeystroke: 90, sessionKeystroke: 7_060)
        #expect(real.keyDownAt == 5_000)
        #expect(real.lastKeystrokeAt == 90)
        #expect(real.postedKeystrokeAt == 7_060)
        var g = DrawGate()
        _ = g.step(.move, held: leftControl, now: 5_010, keyDownAt: real.keyDownAt, lastKeystrokeAt: real.lastKeystrokeAt, flagsCount: 3)
        #expect(g.step(.move, held: leftControl, now: 5_300, keyDownAt: real.keyDownAt, lastKeystrokeAt: real.lastKeystrokeAt, flagsCount: 3) == .ink)
        #expect(g.step(.move, held: leftControl, now: 7_100, keyDownAt: real.keyDownAt, lastKeystrokeAt: real.lastKeystrokeAt, flagsCount: 3, postedKeystrokeAt: real.postedKeystrokeAt) == .ink)
    }

    @Test func aReadingsJitterIsTheSamePress() {
        var g = DrawGate(key: .shiftAlone)
        _ = g.step(.move, held: leftShift, now: 1_000, keyDownAt: 1_000, lastKeystrokeAt: nil, flagsCount: 10)
        // The key's time read again a millisecond later: the same press, still inking at 250 ms.
        #expect(g.step(.move, held: leftShift, now: 1_260, keyDownAt: 1_001, lastKeystrokeAt: nil, flagsCount: 10) == .ink)
    }
}

extension DrawKey {
    /// ⇧ alone, either side: Hex's draw key, chosen by hand since ⌃ is the default.
    static let shiftAlone = DrawKey(wire: "shift")!
}
