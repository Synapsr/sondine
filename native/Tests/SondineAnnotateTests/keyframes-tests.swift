// Hex's keyframe tests (github.com/anomalyco/hex, MIT, commit 2bf034f:
// crates/capture/src/keyframes.rs, and the keyframe half of sketch.rs's
// `a_circle_with_an_underline_keeps_the_underlined_row_in_its_frame`), ported with their inputs
// and expected outputs; then Sondine's: the cue words of every language Parakeet transcribes, and
// words without times (ADR 065). Every frame is synthesized here.

import Foundation
@testable import SondineAnnotate
import Testing

private func frame(_ t: UInt64, _ gray: UInt8) -> RgbaFrame {
    RgbaFrame(tMs: t, width: 2, height: 2, rgba: [UInt8]([gray, gray, gray, 255]).repeated(4))
}

private extension Array {
    func repeated(_ times: Int) -> [Element] { [[Element]](repeating: self, count: times).flatMap { $0 } }
}

private func mark(_ id: String, _ t: UInt64) -> Mark {
    Mark(
        id: id, strokes: [0], t0: t > 100 ? t - 100 : 0, t1: t, boxNorm: [0.5, 0.5, 0.5, 0.5], shape: .tap,
        from: nil, to: nil, pin: nil, description: "tapped x 0.50, y 0.50", frame: nil
    )
}

private func click(_ t: UInt64) -> InteractionEvent {
    .click(t: t, x: 0.5, y: 0.5, button: "left")
}

private func words(_ list: [(UInt64, String)]) -> [WordTiming] {
    list.map { WordTiming(t0: $0.0, t1: $0.0 + 200, text: $0.1) }
}

private func words100(_ list: [(UInt64, String)]) -> [WordTiming] {
    list.map { WordTiming(t0: $0.0, t1: $0.0 + 100, text: $0.1) }
}

private func select(
    _ frames: [RgbaFrame],
    _ marks: inout [Mark],
    _ events: [InteractionEvent] = [],
    _ transcript: TranscriptData = TranscriptData(),
    _ budget: Int = maxKeyframes
) -> [SelectedKeyframe] {
    selectKeyframes(frames: frames, marks: &marks, events: events, transcript: transcript, maxKeyframes: budget)
}

private func select(
    _ frames: [RgbaFrame],
    _ events: [InteractionEvent] = [],
    _ transcript: TranscriptData = TranscriptData(),
    _ budget: Int = maxKeyframes
) -> [SelectedKeyframe] {
    var none: [Mark] = []
    return select(frames, &none, events, transcript, budget)
}

/// Hex's `word_count`.
private func wordCount(_ text: String) -> Int {
    max(text.split(whereSeparator: \.isWhitespace).filter { $0.contains { $0.isLetter || $0.isNumber } }.count, 1)
}

/// Hex's `transcribe::spread_words`: `text` over `start..<end`, each word's share weighted by its
/// length, a segment per sentence.
private func spreadWords(_ text: String, _ start: UInt64, _ end: UInt64) -> ([TranscriptSegment], [WordTiming]) {
    let tokens = text.split(whereSeparator: \.isWhitespace).map(String.init)
    let total = tokens.reduce(0) { $0 + max($1.unicodeScalars.count, 1) }
    var words: [WordTiming] = []
    var segments: [TranscriptSegment] = []
    var segmentStart = 0
    var weight = 0
    func at(_ weight: Int) -> UInt64 { start + (end - start) * UInt64(weight) / UInt64(total) }
    for (index, token) in tokens.enumerated() {
        let t0 = at(weight)
        weight += max(token.unicodeScalars.count, 1)
        words.append(WordTiming(t0: t0, t1: at(weight), text: token))
        let trimmed = token.trimmingCharacters(in: CharacterSet(charactersIn: "\"'”’)]"))
        if trimmed.hasSuffix(".") || trimmed.hasSuffix("!") || trimmed.hasSuffix("?") || index + 1 == tokens.count {
            let phrase = words[segmentStart...]
            segments.append(TranscriptSegment(t0: phrase.first!.t0, t1: phrase.last!.t1, text: phrase.map(\.text).joined(separator: " ")))
            segmentStart = words.count
        }
    }
    return (segments, words)
}

struct KeyframeSelectionTests {
    @Test func outputThatGrowsALineAtATimeKeepsItsFinalView() {
        // A terminal prints a line every 440 ms after Run, each too small to count as a change.
        let frames = (UInt64(0) ... 36).map { i in frame(i * 220, 40 + UInt8(min((i > 5 ? i - 5 : 0) / 2, 12)) * 4) }
        let transcript = TranscriptData(words: words([(900, "Running"), (1_100, "it."), (6_500, "The"), (6_700, "build"), (6_900, "failed.")]))
        let selected = select(frames, [click(880)], transcript, baseKeyframes)
        #expect(selected.map { $0.frame.rgba[0] } == [40, 88])
        #expect(selected.map(\.keyframe.said) == ["Running it.", "The build failed."])
        #expect(select(frames, [click(880)], transcript, 1).count == 1)
        let still = (UInt64(0) ... 36).map { frame($0 * 220, 40) }
        #expect(select(still, [click(880)], transcript, baseKeyframes).count == 1)
    }

    @Test func distinctMarkedScreensOverflowInsteadOfSmearing() {
        let frames = [frame(1_000, 0), frame(2_000, 255)]
        var marks = [mark("m1", 1_000), mark("m2", 2_000)]
        let selected = select(frames, &marks, [], TranscriptData(), 1)
        #expect(selected.count == 2, "the budget must not erase or relocate ink")
        #expect(marks[0].frame != marks[1].frame)
        for (mark, chosen) in zip(marks, selected) {
            #expect(mark.frame == chosen.keyframe.file)
            #expect(mark.t1 == chosen.frame.tMs)
        }
    }

    @Test func denseInkKeepsDistinctClickAndNavigationScreens() {
        var frames = (UInt64(0) ..< 30).map { frame($0 * 1_000, 40) }
        frames += [frame(31_000, 160), frame(32_000, 160), frame(34_000, 255), frame(35_000, 255)]
        var marks = (UInt64(1) ..< 29).map { mark("m\($0)", $0 * 1_000) }
        let three = select(frames, &marks, [click(30_750)], TranscriptData(), 3)
        #expect(marks.allSatisfy { $0.frame != nil })
        #expect(three.contains { $0.keyframe.reason == .click && $0.keyframe.t == 31_000 })
        // Two reserved slots keep both the click and the subsequent navigation transition.
        let six = select(frames, &marks, [click(30_750)], TranscriptData(), 6)
        #expect(six.contains { $0.keyframe.reason == .sceneChange && $0.keyframe.t == 34_000 })
    }

    /// Hex also checks the contact sheet fits 1600 px; the sheet is `sheet-layout.swift`'s, tested
    /// there.
    @Test func moreThanTwelveDistinctMarkedScreensKeepEveryMark() {
        let frames = (UInt64(0) ..< 15).map { frame($0 * 1_000, $0 % 2 == 0 ? 0 : 255) }
        var marks = (UInt64(0) ..< 15).map { mark("m\($0)", $0 * 1_000) }
        let selected = select(frames, &marks)
        #expect(selected.count == 15)
        #expect(marks.allSatisfy { $0.frame != nil })
    }

    @Test func lumaIsNormalizedAndResolutionIndependent() {
        #expect(lumaDiff(frame(0, 0), frame(1, 0)) == 0)
        #expect(abs(lumaDiff(frame(0, 0), frame(1, 255)) - 1) < 0.001)
        #expect(abs(lumaDiff(frame(0, 0), frame(1, 128)) - 128.0 / 255.0) < 0.001)
        let larger = RgbaFrame(tMs: 0, width: 128, height: 72, rgba: [UInt8]([128, 128, 128, 255]).repeated(128 * 72))
        #expect(lumaDiff(frame(0, 128), larger) == 0)
    }

    @Test func marksOnOneScreenShareAKeyframe() {
        let frames = [frame(0, 0), frame(1_000, 255), frame(2_000, 255), frame(2_200, 255)]
        var marks = [mark("m1", 2_000), mark("m2", 2_200), mark("m3", 2_200)]
        let selected = select(frames, &marks, [click(750)], TranscriptData(), 2)
        #expect(selected.count == 2)
        #expect(selected[0].keyframe.reason == .click)
        let grouped = selected[1].keyframe
        #expect(grouped.reason == .mark)
        #expect(grouped.t == 2_200)
        #expect(grouped.markId == "m1")
        #expect(marks.allSatisfy { $0.frame == "frames/frame-02.png" })
    }

    @Test func everyMarkGetsAKeyframeWithinTheBudget() {
        // Eight marks on eight different screens, two of them nearly alike.
        let grays: [UInt8] = [0, 40, 80, 120, 160, 164, 210, 250]
        let frames = grays.enumerated().map { frame(UInt64($0.offset) * 2_000 + 1_000, $0.element) }
        var marks = (UInt64(0) ..< 8).map { mark("m\($0 + 1)", $0 * 2_000 + 1_000) }
        let selected = select(frames, &marks, [], TranscriptData(), 7)
        #expect(selected.count == 7)
        #expect(marks.allSatisfy { $0.frame != nil })
        // The two alike screens were merged, onto the later one.
        #expect(marks[4].frame == marks[5].frame)
        #expect(selected[4].keyframe.t == 11_000)

        // On one unchanged screen, marks group until they span more than `GROUP_MS`.
        let still = (UInt64(0) ... 50).map { frame($0 * 1_000, 128) }
        var spread = [UInt64(2_000), 9_000, 20_000, 33_000, 40_000].enumerated().map { mark("m\($0.offset + 1)", $0.element) }
        let grouped = select(still, &spread)
        #expect(grouped.map(\.keyframe.t) == [20_000, 40_000])
        #expect(spread.allSatisfy { $0.frame != nil })
    }

    @Test func sceneChangesSelectTheSettledView() {
        let frames = [frame(0, 0), frame(1_000, 80), frame(1_250, 160), frame(1_500, 255), frame(1_750, 255)]
        let selected = select(frames)
        #expect(selected.count == 1)
        #expect(selected[0].keyframe.reason == .sceneChange)
        #expect(selected[0].keyframe.t == 1_500)
        #expect(selected[0].frame.rgba == frames[3].rgba)
    }

    @Test func nearbyCandidatesAreDeduplicatedUsingCaptureTimes() {
        let frames = (UInt64(0) ... 12).map { frame($0 * 250, 128) }
        let selected = select(frames, [click(1_000), click(1_100), click(2_300)])
        #expect(selected.count == 2)
        #expect(selected[1].keyframe.t - selected[0].keyframe.t >= frameGapMs)
        #expect(selected[0].keyframe.index == 1)
        #expect(selected[1].keyframe.file == "frames/frame-02.png")
    }

    @Test func transcriptWordsPartitionWithoutDuplicatesOrGaps() {
        let frames = [frame(1_000, 0), frame(4_000, 255)]
        var marks = [mark("m1", 1_000), mark("m2", 4_000)]
        let transcript = TranscriptData(
            text: "Make this smaller, and move that.",
            segments: [TranscriptSegment(t0: 0, t1: 7_100, text: "Make this smaller, and move that.")],
            words: words100([(0, "Make"), (1_000, "this"), (2_000, "smaller"), (2_100, ","), (3_000, "and"), (4_000, "move"), (7_000, "that.")])
        )
        let selected = select(frames, &marks, [], transcript)
        #expect(selected[0].keyframe.said == "Make this smaller,")
        #expect(selected[1].keyframe.said == "and move that.")
    }

    @Test func segmentOnlyTranscriptIsAssignedOnce() {
        let frames = [frame(1_000, 0), frame(5_000, 0)]
        let transcript = TranscriptData(segments: [
            TranscriptSegment(t0: 0, t1: 2_000, text: "First thought."),
            TranscriptSegment(t0: 4_000, t1: 6_000, text: "Second thought."),
        ])
        let selected = select(frames, [click(1_000), click(5_000)], transcript)
        #expect(selected.count == 2)
        #expect(selected[0].keyframe.said == "First thought.")
        #expect(selected[1].keyframe.said == "Second thought.")

        // Speech alone over a static screen should not cut extra keyframes.
        let staticSpeech = select(frames, [], transcript)
        #expect(staticSpeech.count == 1)
        #expect(staticSpeech[0].keyframe.reason == .initial)
        // Words spoken during a long mark span stay attached to that mark even when
        // the post-mark keyframe timestamp is near the end of the stroke.
        var first = mark("m1", 600)
        first.t0 = 500
        var second = mark("m2", 5_000)
        second.t0 = 1_800
        var longMarks = [first, second]
        let spanFrames = [frame(600, 0), frame(5_000, 255)]
        let spanTranscript = TranscriptData(words: words100([(400, "First."), (2_000, "Started"), (2_600, "drawing"), (4_800, "this.")]))
        let spanSelected = select(spanFrames, &longMarks, [], spanTranscript)
        #expect(spanSelected[0].keyframe.said == "First.")
        #expect(spanSelected[1].keyframe.said == "Started drawing this.")
    }

    @Test func spokenCuesNeverDuplicateAnUnchangedScreen() {
        let frames = (UInt64(0) ... 20).map { frame($0 * 250, 90) }
        let transcript = TranscriptData(words: words([(500, "Look"), (700, "at"), (900, "this."), (3_000, "Now"), (3_200, "it's"), (3_400, "stuck.")]))
        let selected = select(frames, [], transcript)
        #expect(selected.count == 1)
        #expect(selected[0].keyframe.reason == .speech)
        #expect(selected[0].keyframe.said == "Look at this. Now it's stuck.")

        // Even when a scene change (score < 58) settles onto a screen and a strong unsnapped
        // cue ("Look", score 58) is spoken later over that same settled screen, cue novelty
        // must be enforced order-independently so the settled screen is not duplicated.
        let changing = (UInt64(0) ... 20).map { frame($0 * 250, $0 * 250 >= 1_000 ? 90 : 40) }
        let cueAfterChange = TranscriptData(words: words([(3_500, "Look"), (3_700, "here.")]))
        let selected2 = select(changing, [], cueAfterChange)
        #expect(selected2.count == 1)
        #expect(selected2[0].keyframe.reason == .sceneChange)
    }

    @Test func shortCommaLeadInStaysWithItsClause() {
        let frames = (UInt64(0) ... 24).map { frame($0 * 250, 128) }
        let transcript = TranscriptData(words: words([
            (200, "The"), (400, "message"), (600, "was"), (800, "received."),
            (2_000, "Um,"), (2_300, "Or"), (2_500, "it"), (2_700, "should"), (2_900, "appear."),
        ]))
        let selected = select(frames, [click(500), click(2_600)], transcript)
        #expect(selected.count == 2)
        #expect(selected[0].keyframe.said == "The message was received.")
        #expect(selected[1].keyframe.said == "Um, Or it should appear.")
    }

    @Test func aSpokenCueFindsTheChangeItPointsAt() {
        // The screen changes 0.6 s after "now"; the cue picks the settled view, and its clause
        // starts that keyframe's text.
        let frames = (UInt64(0) ... 24).map { frame($0 * 250, $0 * 250 >= 3_250 ? 220 : 40) }
        let transcript = TranscriptData(words: words([(200, "Here's"), (400, "the"), (600, "list."), (2_400, "Watch"), (2_600, "it"), (2_800, "now.")]))
        let selected = select(frames, [click(500)], transcript)
        #expect(selected.count == 2, "\(selected.map(\.keyframe))")
        #expect(selected[1].keyframe.t == 3_250)
        #expect(selected[1].keyframe.reason == .speech)
        #expect(selected[0].keyframe.said == "Here's the list.")
        #expect(selected[1].keyframe.said == "Watch it now.")
    }

    @Test func aSpokenCueStillFindsAChangeWhenSamplingIsCoarse() {
        // A long capture thins to one frame every 3.52 s, so a quick change right after "now"
        // only settles 3.5 s after it starts. It is still one step, so the cue snaps to it.
        let frames = (UInt64(0) ... 6).map { frame($0 * 3_520, $0 < 2 ? 40 : 220) }
        let transcript = TranscriptData(words: words([(200, "Here's"), (400, "the"), (600, "list."), (2_800, "Watch"), (3_000, "it"), (3_200, "now.")]))
        let selected = select(frames, [click(500)], transcript)
        #expect(selected.count == 2, "\(selected.map(\.keyframe))")
        #expect(selected[1].keyframe.t == 7_040)
        #expect(selected[1].keyframe.reason == .speech)
        #expect(selected[1].keyframe.event.hasSuffix("as the screen changed"))
        #expect(selected[1].keyframe.said == "Watch it now.")
    }

    @Test func aSpokenCueDoesNotFollowALongScrollAwayFromWhatItMeant() {
        // "Look" is said over the first view; a 3.5 s scroll starts just after and settles
        // on a different view, which belongs to the next sentence instead.
        let frames = (UInt64(0) ... 33).map { i -> RgbaFrame in
            let gray: UInt8 = switch i {
            case 0 ... 9: 40
            case 10 ... 24 where i % 2 == 0: 200
            case 10 ... 24: 90
            default: 150
            }
            return frame(i * 220, gray)
        }
        let transcript = TranscriptData(words: words([
            (1_100, "Look"), (1_300, "at"), (1_500, "the"), (1_700, "failed"), (1_900, "build."),
            (5_900, "The"), (6_100, "rest"), (6_300, "passed."),
        ]))
        let selected = select(frames, [], transcript, baseKeyframes)
        #expect(selected.map { $0.frame.rgba[0] } == [40, 150])
        #expect(selected.map(\.keyframe.said) == ["Look at the failed build.", "The rest passed."])
    }

    @Test func spokenCuesCountInOtherLanguages() {
        #expect(spokenCue("¡Mira!") == SpokenCue("mira", 58, true))
        #expect(spokenCue("esto") == SpokenCue("esto", 44, false))
        #expect(spokenCue("Aquí,") == SpokenCue("aquí", 56, true))
        #expect(spokenCue("¿Ves?") == SpokenCue("ves", 44, false))
        #expect(spokenCue("Regarde") == SpokenCue("regarde", 58, true))
        #expect(spokenCue("lista") == nil)
    }

    @Test func turkishSpokenCuesMatchWithADottedCapitalI() {
        #expect(spokenCue("İşte") == SpokenCue("işte", 58, true))
        #expect(spokenCue("Şimdi,") == SpokenCue("şimdi", 58, true))
        #expect(spokenCue("burası…") == SpokenCue("burası", 56, true))
        #expect(spokenCue("şunu") == SpokenCue("şunu", 42, false))
        #expect(spokenCue("bakış") == nil)
    }

    @Test func aSpanishCueFindsTheChangeItPointsAt() {
        let frames = (UInt64(0) ... 24).map { frame($0 * 250, $0 * 250 >= 3_250 ? 220 : 40) }
        let transcript = TranscriptData(words: words([(200, "La"), (400, "lista"), (600, "actual."), (2_400, "¡Mira"), (2_600, "esto"), (2_800, "ahora!")]))
        let selected = select(frames, [click(500)], transcript)
        #expect(selected.count == 2, "\(selected.map(\.keyframe))")
        #expect(selected[1].keyframe.t == 3_250)
        #expect(selected[1].keyframe.reason == .speech)
        #expect(selected[1].keyframe.said == "¡Mira esto ahora!")
    }

    @Test func estimatedWordTimesDoNotCutKeyframes() {
        var frames = (UInt64(0) ... 8).map { frame($0 * 250, 40) }
        frames.append(frame(2_500, 220))
        let transcript = TranscriptData(words: words([(1_000, "now")]), estimated: true)
        let selected = select(frames, [], transcript)
        #expect(selected.allSatisfy { $0.keyframe.reason != .speech })
    }

    @Test func anActionMidSentenceTakesTheSentenceFromItsStart() {
        let frames = (UInt64(0) ... 24).map { frame($0 * 250, 128) }
        let transcript = TranscriptData(words: words([
            (100, "First"), (300, "the"), (500, "header."),
            (2_000, "When"), (2_200, "I"), (2_400, "tap"), (2_600, "it,"), (2_800, "nothing."),
        ]))
        let selected = select(frames, [click(400), click(2_450)], transcript)
        #expect(selected.count == 2)
        #expect(selected[0].keyframe.said == "First the header.")
        #expect(selected[1].keyframe.said == "When I tap it, nothing.")
    }

    @Test func flagsArePriorityKeyframes() {
        let frames = (UInt64(0) ... 8).map { frame($0 * 250, 128) }
        var flag = mark("f1", 1_500)
        flag.strokes = []
        flag.t0 = 1_500
        flag.shape = .flag
        var marks = [flag]
        let selected = select(frames, &marks, [click(1_600)], TranscriptData(), 1)
        #expect(selected[0].keyframe.markId == "f1")
        #expect(selected[0].keyframe.t == 1_500)
    }

    @Test func longTalkOverAChangingScreenGetsMoreThanOneFrame() {
        // Two minutes of steady talk. Small changes at 0:30 and 1:00, then bigger ones at the end
        // that outrank them: ranked alone, the first keyframe would own a minute and a half.
        func gray(_ t: UInt64) -> UInt8 {
            switch t {
            case ..<30_000: 20
            case 30_000 ..< 60_000: 50
            case 60_000 ..< 90_000: 80
            case 90_000 ..< 100_000: 180
            case 100_000 ..< 110_000: 250
            case 110_000 ..< 115_000: 140
            default: 220
            }
        }
        let frames = (UInt64(0) ... 240).map { frame($0 * 500, gray($0 * 500)) }
        let transcript = TranscriptData(words: words((UInt64(0) ..< 240).map { ($0 * 500, "word") }))
        let selected = select(frames, [], transcript, 4)
        let at = selected.map(\.keyframe.t)
        #expect(at.count == 4, "\(at)")
        #expect(at.count == 4 && at[0] <= 30_000 && at[1] <= 60_000, "\(at)")
        // The first keyframe owns the lead-in too: a minute here, not a minute and a half.
        let most = selected.map { wordCount($0.keyframe.said ?? "") }.max() ?? 0
        #expect(most <= 120, "\(most)")

        // The same talk over an unchanged screen stays one frame.
        let still = (UInt64(0) ... 240).map { frame($0 * 500, 90) }
        #expect(select(still, [], transcript).count == 1)
    }

    @Test func aLongLeadInIsSplitNearItsMiddle() {
        // One strong late change ranks first; of the small earlier ones, coverage takes the one
        // nearest the middle of the lead-in, not the one beside the late frame.
        func gray(_ t: UInt64) -> UInt8 {
            switch t {
            case ..<30_000: 20
            case 30_000 ..< 70_000: 50
            case 70_000 ..< 130_000: 80
            case 130_000 ..< 138_000: 110
            default: 210
            }
        }
        let frames = (UInt64(0) ... 300).map { frame($0 * 500, gray($0 * 500)) }
        let selected = select(frames, [], TranscriptData(), 2)
        #expect(selected.map(\.keyframe.t) == [70_000, 138_000])
    }

    @Test func groupsCloseAtAClickOrTooMuchInk() {
        let frames = (UInt64(0) ... 40).map { frame($0 * 250, 128) }
        var marks = [mark("m1", 2_000), mark("m2", 4_000)]
        _ = select(frames, &marks, [click(3_000)])
        #expect(marks[0].frame != marks[1].frame)

        func heavy(_ id: String, _ t: UInt64) -> Mark {
            var m = mark(id, t)
            m.strokes = Array(0 ..< 5)
            return m
        }
        var heavyMarks = [heavy("m1", 2_000), heavy("m2", 4_000), heavy("m3", 6_000)]
        _ = select(frames, &heavyMarks)
        #expect(heavyMarks[0].frame == heavyMarks[1].frame)
        #expect(heavyMarks[1].frame != heavyMarks[2].frame)
    }

    @Test func sameScreenMergesStayBalanced() {
        // Six marks on one screen, kept apart by clicks, merged to fit three ink slots plus two
        // navigation slots.
        let frames = (UInt64(0) ... 60).map { frame($0 * 250, 128) }
        var marks = (UInt64(0) ..< 6).map { mark("m\($0 + 1)", 1_000 + $0 * 2_000) }
        let clicks = (UInt64(0) ..< 5).map { click(2_000 + $0 * 2_000) }
        _ = select(frames, &marks, clicks, TranscriptData(), 5)
        let framesOf = marks.map(\.frame)
        #expect(framesOf.allSatisfy { $0 != nil })
        #expect(framesOf[0] == framesOf[1])
        #expect(framesOf[2] == framesOf[3])
        #expect(framesOf[4] == framesOf[5])
        #expect(framesOf[1] != framesOf[2])
        #expect(framesOf[3] != framesOf[4])
    }

    /// Hex points with the laser between the marks; Sondine has no laser, so a scroll, which is no
    /// action either, stands between them.
    @Test func nothingCutsIntoADrawingSession() {
        let frames = (UInt64(0) ... 40).map { frame($0 * 250, 128) }
        var marks = [mark("m1", 2_000), mark("m2", 6_000)]
        let scroll = InteractionEvent.scroll(t: 4_000, x: 0.5, y: 0.5, dx: 0, dy: 3)
        let selected = select(frames, &marks, [scroll])
        #expect(selected.count == 1)
        #expect(selected[0].keyframe.reason == .mark)
    }

    @Test func theBudgetGrowsWithDuration() {
        let budget = [UInt64(8_000), 39_999, 40_000, 67_600, 140_000, 268_000].map { keyframeBudget(durationMs: $0) }
        #expect(budget == [6, 6, 7, 8, 12, 12])
    }

    @Test func fallbackAndEmptyInputs() {
        let frames = [frame(0, 0), frame(1_000, 0), frame(2_000, 0)]
        let selected = select(frames)
        #expect(selected.count == 1)
        #expect(selected[0].keyframe.reason == .initial)
        #expect(selected[0].keyframe.t == 1_000)
        #expect(select(frames, [], TranscriptData(), 0).isEmpty)
        #expect(select([]).isEmpty)
    }

    @Test func aPunctuationTokenAtAKeyframesStartEndsTheOneBefore() {
        let transcript = TranscriptData(words: words100([(0, "Lots"), (500, "of"), (900, "glitches"), (5_000, "."), (5_200, "Yeah")]))
        #expect(saidPerKeyframe(times: [1_000, 5_000], anchors: [], transcript: transcript) == ["Lots of glitches.", "Yeah"])
    }

    /// Hex also checks `transcribe::segments_from_words`, which is not this module's.
    @Test func fullWidthSentenceMarksEndTheCaptionTheyFollow() {
        // A full stop timed on its own at a keyframe joins the caption it ends.
        let own = TranscriptData(words: words([(0, "完了"), (800, "。"), (1_000, "次へ")]))
        #expect(saidPerKeyframe(times: [0, 800], anchors: [], transcript: own) == ["完了。", "次へ"])
        // A full stop inside a word ends its clause, so the next sentence stays whole.
        let inside = TranscriptData(words: words([(0, "完了。"), (400, "Next"), (900, "screen")]))
        #expect(saidPerKeyframe(times: [0, 900], anchors: [], transcript: inside) == ["完了。", "Next screen"])
    }

    @Test func aWordStartingWithAMarkStaysWithItsOwnCaption() {
        for name in ["'Save'", ".env", ":hover"] {
            let text = "Cancel works. \(name) fails."
            let (segments, spread) = spreadWords(text, 0, 4_000)
            let transcript = TranscriptData(text: text, segments: segments, words: spread)
            #expect(saidPerKeyframe(times: [500, 3_250], anchors: [250, 3_000], transcript: transcript) == ["Cancel works.", "\(name) fails."])
        }
        // A split contraction still joins the word before it.
        let transcript = TranscriptData(words: words([(0, "It"), (200, "'s"), (400, "done.")]))
        #expect(saidPerKeyframe(times: [0, 200], anchors: [], transcript: transcript) == ["It's", "done."])
    }

    /// sketch.rs `a_circle_with_an_underline_keeps_the_underlined_row_in_its_frame`, its keyframe
    /// half: the row the circle's underline marks shows on the circle's own keyframe.
    @Test func aCircleWithAnUnderlineKeepsTheUnderlinedRowInItsFrame() {
        func stroke(_ points: [[Float]], _ t: UInt64) -> Stroke {
            Stroke(t0: t, t1: t + 100, fw: 1_000, fh: 1_000, pts: points.flatMap { [Int32(($0[0] * Float(inkScale)).rounded()), Int32(($0[1] * Float(inkScale)).rounded()), 0] })
        }
        let n = 120
        let circle = (0 ... n).map { k -> [Float] in
            let a = 2 * Float.pi * Float(k) / Float(n)
            return [0.35 + 0.10 * cos(a), 0.40 + 0.06 * sin(a)]
        }
        let strokes = [
            stroke(circle, 0),
            stroke([[0.25, 0.72], [0.45, 0.72]], 400),
            stroke([[0.70, 0.22], [0.85, 0.22]], 3_000),
        ]
        var marks = marksOf(strokes)
        #expect(marks.count == 2)
        var before = [UInt8]([40, 40, 40, 255]).repeated(100 * 100)
        for y in 60 ..< 72 {
            for i in (100 * y + 25) * 4 ..< (100 * y + 45) * 4 {
                before[i] = 255
            }
        }
        let frames = [
            RgbaFrame(tMs: 500, width: 100, height: 100, rgba: before),
            RgbaFrame(tMs: 3_100, width: 100, height: 100, rgba: [UInt8]([40, 40, 40, 255]).repeated(100 * 100)),
        ]
        _ = select(frames, &marks)
        #expect(marks[0].frame != marks[1].frame)
    }
}

/// What a language's speaker says, as a transcriber writes it, and the cue it must find.
struct CueCase: Sendable, CustomStringConvertible {
    var language: String
    var heard: [(String, SpokenCue)]
    /// A deliberate cue, as said at the start of a sentence.
    var strong: String

    var description: String { language }
}

private let addedLanguages: [CueCase] = [
    CueCase(language: "nl", heard: [("Kijk!", .init("kijk", 58, true)), ("Nu,", .init("nu", 44, false)), ("daar", .init("daar", 44, false)), ("Deze", .init("deze", 44, false))], strong: "Kijk"),
    CueCase(language: "da", heard: [("Kig", .init("kig", 58, true)), ("her", .init("her", 44, false)), ("Dette", .init("dette", 44, false))], strong: "Kig"),
    CueCase(language: "sv", heard: [("Titta!", .init("titta", 58, true)), ("Här", .init("här", 56, true)), ("nu", .init("nu", 44, false)), ("Detta", .init("detta", 44, false))], strong: "Titta"),
    CueCase(language: "fi", heard: [("Katso", .init("katso", 58, true)), ("Nyt,", .init("nyt", 58, true)), ("Tässä", .init("tässä", 56, true)), ("tämä", .init("tämä", 44, false))], strong: "Katso"),
    CueCase(language: "et", heard: [("Vaata!", .init("vaata", 58, true)), ("Nüüd", .init("nüüd", 58, true)), ("Siin", .init("siin", 56, true)), ("seda", .init("seda", 44, false))], strong: "Vaata"),
    CueCase(language: "hu", heard: [("Nézd!", .init("nézd", 58, true)), ("Itt", .init("itt", 56, true)), ("most", .init("most", 44, false)), ("ezt", .init("ezt", 44, false))], strong: "Nézd"),
    CueCase(language: "pl", heard: [("Patrz!", .init("patrz", 58, true)), ("Teraz", .init("teraz", 58, true)), ("Tutaj,", .init("tutaj", 56, true)), ("tego", .init("tego", 44, false))], strong: "Spójrz"),
    CueCase(language: "cs", heard: [("Podívej", .init("podívej", 58, true)), ("Teď", .init("teď", 58, true)), ("Tady", .init("tady", 56, true)), ("tohle", .init("tohle", 44, false))], strong: "Podívej"),
    CueCase(language: "sk", heard: [("Pozri!", .init("pozri", 58, true)), ("teraz", .init("teraz", 58, true)), ("tieto", .init("tieto", 44, false))], strong: "Pozri"),
    CueCase(language: "sl", heard: [("Poglej", .init("poglej", 58, true)), ("Zdaj", .init("zdaj", 58, true)), ("Tukaj", .init("tukaj", 56, true)), ("tole", .init("tole", 44, false))], strong: "Poglej"),
    CueCase(language: "hr", heard: [("Gledaj!", .init("gledaj", 58, true)), ("Sada", .init("sada", 58, true)), ("Ovdje", .init("ovdje", 56, true)), ("ovo", .init("ovo", 44, false))], strong: "Pogledaj"),
    CueCase(language: "ro", heard: [("Uite!", .init("uite", 58, true)), ("Acum", .init("acum", 58, true)), ("Aici", .init("aici", 56, true)), ("Uitaţi", .init("uitaţi", 58, true)), ("asta", .init("asta", 44, false))], strong: "Uite"),
    CueCase(language: "lv", heard: [("Skaties", .init("skaties", 58, true)), ("Tagad", .init("tagad", 58, true)), ("Šeit", .init("šeit", 56, true)), ("šis", .init("šis", 44, false))], strong: "Skaties"),
    CueCase(language: "lt", heard: [("Žiūrėk!", .init("žiūrėk", 58, true)), ("Dabar", .init("dabar", 58, true)), ("Čia", .init("čia", 56, true)), ("šitas", .init("šitas", 44, false))], strong: "Žiūrėk"),
    CueCase(language: "mt", heard: [("Ħares!", .init("ħares", 58, true)), ("Issa", .init("issa", 58, true)), ("Hawn", .init("hawn", 56, true)), ("dawn", .init("dawn", 44, false))], strong: "Ħares"),
    CueCase(language: "el", heard: [("Κοίτα!", .init("κοίτα", 58, true)), ("ΤΩΡΑ", .init("τωρα", 58, true)), ("Εδώ", .init("εδώ", 56, true)), ("ΑΥΤΟΣ", .init("αυτος", 44, false)), ("αυτό", .init("αυτό", 44, false))], strong: "Κοίτα"),
    CueCase(language: "bg", heard: [("Виж!", .init("виж", 58, true)), ("Сега", .init("сега", 58, true)), ("Тук", .init("тук", 56, true)), ("това", .init("това", 44, false))], strong: "Виж"),
    CueCase(language: "ru", heard: [("Смотри!", .init("смотри", 58, true)), ("Сейчас", .init("сейчас", 58, true)), ("Здесь", .init("здесь", 56, true)), ("это", .init("это", 44, false))], strong: "Смотри"),
    CueCase(language: "uk", heard: [("Дивись!", .init("дивись", 58, true)), ("Зараз", .init("зараз", 58, true)), ("Тут", .init("тут", 56, true)), ("це", .init("це", 44, false))], strong: "Дивись"),
]

struct SpokenCueLanguageTests {
    @Test(arguments: addedLanguages)
    func aLanguagesCueWordsAreRecognized(_ language: CueCase) {
        for (heard, cue) in language.heard {
            #expect(spokenCue(heard) == cue, "\(language.language): \(heard)")
        }
    }

    @Test(arguments: addedLanguages)
    func aLanguagesCueFindsTheChangeItPointsAt(_ language: CueCase) {
        let frames = (UInt64(0) ... 24).map { frame($0 * 250, $0 * 250 >= 3_250 ? 220 : 40) }
        let transcript = TranscriptData(words: words([(200, "Ok."), (2_400, "\(language.strong)!")]))
        let selected = select(frames, [click(500)], transcript)
        #expect(selected.count == 2, "\(selected.map(\.keyframe))")
        #expect(selected.last?.keyframe.t == 3_250)
        #expect(selected.last?.keyframe.reason == .speech)
        #expect(selected.last?.keyframe.said == "\(language.strong)!")
    }

    @Test func frenchIsComplete() {
        let french: [(String, SpokenCue)] = [
            ("Regarde", .init("regarde", 58, true)), ("Regardez", .init("regardez", 58, true)),
            ("Regardons", .init("regardons", 58, true)), ("ici", .init("ici", 56, true)),
            ("là", .init("là", 44, false)), ("Voilà", .init("voilà", 58, true)), ("Voici", .init("voici", 56, true)),
            ("Maintenant,", .init("maintenant", 58, true)), ("ÇA", .init("ça", 42, false)),
            ("ceci", .init("ceci", 44, false)), ("cela", .init("cela", 42, false)), ("ce", .init("ce", 44, false)),
            ("cette", .init("cette", 44, false)), ("ces", .init("ces", 44, false)),
            ("Celui-ci", .init("celui-ci", 44, false)), ("celle-là.", .init("celle-là", 42, false)),
            ("là-bas", .init("là-bas", 44, false)), ("vois", .init("vois", 44, false)), ("voyez", .init("voyez", 44, false)),
        ]
        for (heard, cue) in french {
            #expect(spokenCue(heard) == cue, "\(heard)")
        }
    }

    @Test func everyCueIsListedOnceAndAlreadyNormalized() {
        #expect(Set(spokenCues.map(\.word)).count == spokenCues.count)
        for cue in spokenCues {
            #expect(spokenCue(cue.word) == cue, "\(cue.word)")
            #expect(cue.strong == (cue.score >= 56), "\(cue.word)")
        }
    }
}

/// ADR 065, « Words without times »: a cue word in a segment snaps to the scene change nearest
/// that segment's start, within its span.
struct WordsWithoutTimesTests {
    private let frames = (UInt64(0) ... 24).map { frame($0 * 250, $0 * 250 >= 3_250 ? 220 : 40) }

    @Test func aCueInASegmentSnapsToTheChangeInItsSpan() {
        let transcript = TranscriptData(segments: [
            TranscriptSegment(t0: 0, t1: 1_000, text: "La liste."),
            TranscriptSegment(t0: 2_000, t1: 4_000, text: "Regarde ça maintenant."),
        ])
        let selected = select(frames, [click(500)], transcript)
        #expect(selected.count == 2, "\(selected.map(\.keyframe))")
        #expect(selected[1].keyframe.t == 3_250)
        #expect(selected[1].keyframe.reason == .speech)
        #expect(selected[1].keyframe.event == "said “regarde” as the screen changed")
        #expect(selected[0].keyframe.said == "La liste.")
        #expect(selected[1].keyframe.said == "Regarde ça maintenant.")
    }

    @Test func estimatedWordsTakeTheirSegment() {
        let text = "Regarde ça maintenant."
        let (segments, spread) = spreadWords(text, 2_000, 4_000)
        let transcript = TranscriptData(segments: [TranscriptSegment(t0: 0, t1: 1_000, text: "La liste.")] + segments, words: words([(0, "La"), (500, "liste.")]) + spread, estimated: true)
        let selected = select(frames, [click(500)], transcript)
        #expect(selected.count == 2, "\(selected.map(\.keyframe))")
        #expect(selected[1].keyframe.reason == .speech)
        #expect(selected[1].keyframe.t == 3_250)
    }

    @Test func aCueWithNoChangeInItsSegmentCutsNothing() {
        let late = (UInt64(0) ... 24).map { frame($0 * 250, $0 * 250 >= 5_250 ? 220 : 40) }
        let transcript = TranscriptData(segments: [TranscriptSegment(t0: 2_000, t1: 4_000, text: "Regarde maintenant.")])
        let selected = select(late, [], transcript)
        #expect(selected.allSatisfy { $0.keyframe.reason != .speech })
    }
}
