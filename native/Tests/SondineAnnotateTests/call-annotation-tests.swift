// One annotation per call (ADR 065, amended 2026-12-16): its moments, their keyframes, the sheet,
// a keyframe from under the ink, and the draw key's first press. Sondine's own; frames synthesized.

import Foundation
@testable import SondineAnnotate
import Testing

private func gray(_ t: UInt64, _ level: UInt8) -> RgbaFrame {
    RgbaFrame(tMs: t, width: 2, height: 2, rgba: [UInt8](repeating: level, count: 16).enumerated().map { $0.offset % 4 == 3 ? 255 : $0.element })
}

private func tap(_ id: String, _ t: UInt64) -> Mark {
    Mark(
        id: id, strokes: [0], t0: t > 100 ? t - 100 : 0, t1: t, boxNorm: [0.5, 0.5, 0.5, 0.5], shape: .tap,
        from: nil, to: nil, pin: nil, description: "tapped x 0.50, y 0.50", frame: nil
    )
}

struct CallAnnotationTests {
    private func record(pieces: [(startMs: UInt64, durationMs: UInt64)], endMs: UInt64) -> AnnotationRecord {
        let start: UInt64 = 1_000_000_000_000
        return AnnotationRecord(
            name: "annotation-001-r03.json", startNs: start, endNs: start + endMs * 1_000_000,
            display: FilmDisplay(id: 1, frame: FilmRect(x: 0, y: 0, width: 1_710, height: 1_107), scale: 2),
            pieces: pieces.enumerated().map { index, piece in
                FilmPiece(file: "annotation-001-m0\(index + 1).mp4", kind: .filmed, startNs: start + piece.startMs * 1_000_000,
                          durationMs: piece.durationMs, width: 2, height: 2, fps: 60)
            },
            strokes: [], events: []
        )
    }

    @Test func eachCaptureIsAMoment() {
        let moments = annotationMoments(record(pieces: [(0, 10_000), (60_000, 12_000), (300_000, 2_000)], endMs: 302_000))
        #expect(moments == [AnnotationMoment(fromMs: 0, toMs: 10_000), AnnotationMoment(fromMs: 60_000, toMs: 72_000), AnnotationMoment(fromMs: 300_000, toMs: 302_000)])
    }

    @Test func everyMomentHasItsKeyframesAndTheirNamesNeverClash() {
        let moments = [AnnotationMoment(fromMs: 0, toMs: 10_000), AnnotationMoment(fromMs: 60_000, toMs: 70_000), AnnotationMoment(fromMs: 120_000, toMs: 130_000)]
        // Moment 2 has no mark, no click and no word: its screen alone.
        let stills = stride(from: 0, to: 10_000, by: 220).map { gray(UInt64($0), 40) }
            + stride(from: 60_000, to: 70_000, by: 220).map { gray(UInt64($0), 120) }
            + stride(from: 120_000, to: 130_000, by: 220).map { gray(UInt64($0), 220) }
        var marks = [tap("m1", 4_000), tap("m2", 125_000)]
        let selected = selectMomentKeyframes(stills: stills, moments: moments, marks: &marks, strokes: [], events: [], transcript: TranscriptData(), durationMs: 130_000)
        for moment in moments {
            #expect(selected.contains { $0.keyframe.t >= moment.fromMs && $0.keyframe.t < moment.toMs }, "no keyframe in \(moment)")
        }
        #expect(selected.map(\.keyframe.index) == Array(1 ... selected.count))
        #expect(Set(selected.map(\.keyframe.file)).count == selected.count)
        // Each mark names a keyframe of its own moment.
        for mark in marks {
            let file = try? #require(mark.frame)
            let keyframe = selected.first { $0.keyframe.file == file }?.keyframe
            #expect(keyframe.map { abs(Int64($0.t) - Int64(mark.t1)) < 1_000 } == true, "\(mark.id) on \(String(describing: keyframe))")
        }
    }

    @Test func aMarksKeyframeIsFromUnderItsInkNotTheAppSwitchedTo() {
        // Underlined from 100 to 1,700 ms, then another app at 1,750 ms.
        let frames = [gray(0, 40), gray(500, 40), gray(1_200, 40), gray(1_750, 200)]
        #expect(frameUnderInk(frames, from: 100, to: 1_700) == 2)
        // Hex's nearest would have taken the other app's frame.
        // A stroke shorter than the film's first frame: the first frame while its ink is held.
        #expect(frameUnderInk([gray(400, 40), gray(2_000, 40)], from: 100, to: 300) == 0)
    }

    @Test func theSheetStaysReadableWithManyMoments() {
        let frames = (1 ... 30).map { index in
            (Keyframe(index: index, t: UInt64(index) * 1_000, reason: .sceneChange, file: String(format: "frames/frame-%02d.png", index), event: ""), AnnotatedFrame(frame: gray(UInt64(index) * 1_000, 40)))
        }
        var marked = tap("m", 3_000)
        marked.frame = "frames/frame-03.png"
        let shown = sheetFrames(frames, marks: [marked])
        #expect(shown.count == sheetMaxFrames)
        #expect(shown.contains { $0.0.index == 3 }, "a marked keyframe stays")
        #expect(shown.contains { $0.0.index == 30 }, "the latest stay")
        #expect(shown.map(\.0.index) == shown.map(\.0.index).sorted())
    }
}

/// The draw key's first press, and what its guards decide (ADR 065, Téo's third test).
struct DrawGateNoteTests {
    private let leftShift = Modifiers(shift: true, device: DeviceModifier.leftShift)

    private func step(_ gate: inout DrawGate, _ input: DrawGate.Input = .move, held: Modifiers, now: UInt64, keyDownAt: UInt64?, lastKeystrokeAt: UInt64?, flagsCount: UInt64? = nil) -> (DrawVerdict, DrawGateNote?) {
        let verdict = gate.step(input, held: held, now: now, keyDownAt: keyDownAt, lastKeystrokeAt: lastKeystrokeAt, flagsCount: flagsCount)
        return (verdict, gate.note)
    }

    /// Right after the helper starts: the first ⇧ alone draws, even when macOS counted its press as
    /// a key-down at the same instant (seen on this Mac: 3 modifier changes of 11).
    @Test func theFirstPressDraws() {
        var g = DrawGate(key: .shiftAlone)
        #expect(step(&g, held: leftShift, now: 10_000, keyDownAt: 10_000, lastKeystrokeAt: 10_000, flagsCount: 100) == (.idle, .pressSeen))
        #expect(step(&g, held: leftShift, now: 10_150, keyDownAt: 10_000, lastKeystrokeAt: 10_002, flagsCount: 100) == (.idle, nil))
        #expect(step(&g, held: leftShift, now: 10_260, keyDownAt: 10_000, lastKeystrokeAt: 10_002, flagsCount: 100) == (.ink, .inkStarted))
        #expect(step(&g, held: leftShift, now: 10_300, keyDownAt: 10_000, lastKeystrokeAt: 10_002, flagsCount: 100) == (.ink, nil))
    }

    @Test func eachRefusalSaysWhy() {
        var click = DrawGate(key: .shiftAlone)
        _ = step(&click, held: leftShift, now: 0, keyDownAt: 0, lastKeystrokeAt: nil)
        #expect(step(&click, .button, held: leftShift, now: 100, keyDownAt: 0, lastKeystrokeAt: nil).1 == .refusedClick)
        var drag = DrawGate(key: .shiftAlone)
        #expect(step(&drag, .drag, held: leftShift, now: 100, keyDownAt: 0, lastKeystrokeAt: nil).1 == .refusedDrag)
        var scroll = DrawGate(key: .shiftAlone)
        #expect(step(&scroll, .scroll, held: leftShift, now: 100, keyDownAt: 0, lastKeystrokeAt: nil).1 == .refusedScroll)
        var typing = DrawGate(key: .shiftAlone)
        #expect(step(&typing, held: leftShift, now: 300, keyDownAt: 0, lastKeystrokeAt: 120).1 == .refusedTyping)
        var chord = DrawGate(key: .shiftAlone)
        #expect(step(&chord, held: Modifiers(command: true, shift: true), now: 0, keyDownAt: 0, lastKeystrokeAt: nil).1 == .refusedChord)
        var short = DrawGate(key: .shiftAlone)
        _ = step(&short, held: leftShift, now: 0, keyDownAt: 0, lastKeystrokeAt: nil)
        #expect(step(&short, held: Modifiers(), now: 120, keyDownAt: nil, lastKeystrokeAt: nil).1 == .tooShort)
    }

    @Test func aCapitalTypedStillCountsAsTyping() {
        var g = DrawGate(key: .shiftAlone)
        _ = step(&g, held: leftShift, now: 0, keyDownAt: 0, lastKeystrokeAt: nil)
        // A letter 31 ms after ⇧: typing, past the margin.
        #expect(step(&g, held: leftShift, now: 300, keyDownAt: 0, lastKeystrokeAt: DrawGate.keystrokeMarginMs + 1) == (.cancel, .refusedTyping))
    }
}
