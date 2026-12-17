// Hex's shape and mark tests (github.com/anomalyco/hex, MIT, commit 2bf034f:
// crates/capture/src/sketch.rs), ported with their inputs, the real strokes among them, and
// their expected outputs.

import Foundation
import SondineAnnotate
import Testing

private func stroke(_ points: [[Float]], _ t: UInt64, fw: UInt32 = 1_000, fh: UInt32 = 1_000) -> Stroke {
    Stroke(t0: t, t1: t + 100, fw: fw, fh: fh, pts: points.flatMap { [Int32(($0[0] * Float(inkScale)).rounded()), Int32(($0[1] * Float(inkScale)).rounded()), 0] })
}

private func dist(_ a: [Float], _ b: [Float]) -> Float { ((a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1])).squareRoot() }

/// Corners joined by points every 4 px (on the 1000 px test frame), as a mouse samples them.
private func polyline(_ corners: [[Float]]) -> [[Float]] {
    var points: [[Float]] = []
    for i in 0 ..< corners.count - 1 {
        let (a, b) = (corners[i], corners[i + 1])
        let n = max(Int(dist(a, b) / 0.004), 1)
        for k in 0 ..< n {
            let f = Float(k) / Float(n)
            points.append([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f])
        }
    }
    points.append(corners.last!)
    return points
}

private func ellipse(_ c: [Float], _ r: [Float], _ from: Float, _ to: Float) -> [[Float]] {
    (0 ... 60).map { k in
        let a = from + (to - from) * Float(k) / 60
        return [c[0] + r[0] * cos(a), c[1] + r[1] * sin(a)]
    }
}

/// An ellipse gone round `turns` times from its right-hand end, 120 points a turn.
private func ellipseTurns(_ c: [Float], _ r: [Float], _ turns: Float) -> [[Float]] {
    let n = Int(120 * turns)
    return (0 ... n).map { k in
        let a = 2 * Float.pi * turns * Float(k) / Float(n)
        return [c[0] + r[0] * cos(a), c[1] + r[1] * sin(a)]
    }
}

/// The two ⇧ strokes of a real capture, drawn with a mouse on a 1728×1117 screen: a flat loop
/// round a table cell that ends just past where it began, and an arrow drawn in one go.
private func realStroke(_ pts: [Int32], _ t: UInt64) -> Stroke {
    Stroke(t0: t, t1: t + 100, fw: 1_728, fh: 1_117, pts: pts)
}

private let realLoop: [Int32] = [
    3617, 3170, 0, 3611, 3184, 48, 3595, 3194, 76, 3582, 3200, 96, 3560, 3210, 106, 3529, 3217,
    126, 3495, 3225, 146, 3449, 3229, 156, 3399, 3229, 175, 3363, 3229, 195, 3321, 3229, 215,
    3276, 3229, 225, 3249, 3229, 245, 3214, 3225, 263, 3192, 3218, 281, 3153, 3207, 290, 3136,
    3199, 310, 3093, 3172, 330, 3069, 3152, 350, 3051, 3132, 370, 3040, 3117, 388, 3033, 3103,
    397, 3026, 3084, 417, 3024, 3051, 437, 3024, 3030, 447, 3024, 3009, 457, 3024, 2971, 467,
    3024, 2928, 487, 3026, 2890, 505, 3041, 2841, 515, 3073, 2779, 544, 3139, 2696, 562, 3197,
    2640, 581, 3228, 2616, 591, 3330, 2563, 611, 3398, 2544, 631, 3477, 2533, 641, 3550, 2529,
    661, 3623, 2529, 681, 3702, 2539, 691, 3780, 2579, 710, 3852, 2634, 730, 3913, 2676, 747,
    3945, 2698, 757, 3983, 2729, 776, 4011, 2746, 785, 4035, 2767, 804, 4055, 2790, 823, 4078,
    2823, 834, 4088, 2848, 853, 4099, 2885, 873, 4103, 2918, 883, 4103, 2990, 920, 4081, 3027,
    938, 4045, 3067, 948, 4002, 3105, 968, 3921, 3159, 987, 3900, 3171, 997, 3849, 3192, 1017,
    3803, 3205, 1027, 3762, 3217, 1052, 3720, 3225, 1062, 3678, 3225, 1080, 3636, 3225, 1090,
    3594, 3225, 1110, 3566, 3225, 1128, 3535, 3225, 1148, 3516, 3222, 1158, 3502, 3218, 1178,
]

private let realArrow: [Int32] = [
    4057, 2996, 0, 4047, 2996, 68, 4075, 2996, 199, 4130, 3004, 209, 4236, 3044, 229, 4312,
    3073, 248, 4406, 3106, 256, 4490, 3121, 276, 4567, 3131, 296, 4606, 3131, 316, 4633, 3131,
    326, 4653, 3131, 365, 4621, 3111, 431, 4570, 3090, 451, 4507, 3062, 469, 4404, 3018, 488,
    4373, 3007, 506, 4345, 3000, 516, 4331, 3000, 534, 4322, 2997, 573, 4337, 2995, 624, 4376,
    2995, 644, 4436, 2999, 664, 4509, 3023, 674, 4549, 3039, 684, 4607, 3061, 694, 4638, 3076,
    713, 4652, 3083, 723, 4663, 3086, 733, 4674, 3092, 743, 4662, 3107, 830, 4648, 3115, 840,
    4609, 3147, 850, 4530, 3217, 880, 4512, 3233, 889, 4494, 3249, 899, 4483, 3259, 907, 4467,
    3275, 917, 4458, 3283, 934, 4481, 3284, 1308,
]

/// Underlines from real captures (2560×1440) whose end hooks back like a lone barb.
private let realHookedUnderlines: [[Int32]] = [
    [
        3589, 6331, 0, 3612, 6331, 30, 3665, 6347, 49, 3718, 6356, 68, 3787, 6365, 78, 3817,
        6365, 86, 3856, 6365, 95, 3871, 6365, 105, 3963, 6365, 115, 4001, 6365, 134, 4062,
        6365, 143, 4139, 6365, 153, 4169, 6365, 172, 4214, 6365, 182, 4244, 6377, 199, 4258,
        6377, 218, 4272, 6381, 227, 4302, 6381, 247, 4355, 6390, 266, 4392, 6405, 276, 4407,
        6405, 286, 4422, 6411, 295, 4429, 6415, 305, 4439, 6422, 314, 4445, 6431, 334, 4450,
        6442, 353, 4453, 6451, 371, 4455, 6465, 401, 4450, 6476, 411, 4442, 6491, 430, 4436,
        6500, 449, 4426, 6510, 458, 4415, 6519, 477, 4408, 6528, 487, 4394, 6544, 497, 4372,
        6560, 506, 4357, 6567, 516, 4342, 6573, 524, 4305, 6573, 538, 4274, 6573, 548, 4267,
        6573, 558, 4244, 6565, 567, 4223, 6559, 576,
    ],
    [
        7252, 494, 0, 7273, 484, 18, 7288, 477, 28, 7319, 468, 37, 7341, 468, 46, 7356, 461,
        56, 7371, 461, 64, 7409, 461, 81, 7477, 461, 91, 7508, 461, 99, 7530, 469, 109, 7545,
        476, 119, 7555, 476, 129, 7559, 485, 165, 7547, 504, 185, 7536, 524, 195, 7528, 532,
        224, 7514, 541, 234, 7460, 567, 254, 7407, 601, 264,
    ],
]

private func norm(_ x: Int32, _ y: Int32) -> [Float] { [Float(x) / Float(inkScale), Float(y) / Float(inkScale)] }

private func near(_ got: [Float], _ want: [Float], _ tolerance: Float = 0.002) -> Bool {
    zip(got, want).allSatisfy { abs($0 - $1) < tolerance }
}

struct SketchTests {
    @Test func shapesAreMeasuredInPixels() {
        #expect(shapeOf(stroke([[0.5, 0.5], [0.505, 0.505]], 0)) == .tap)
        #expect(shapeOf(stroke([[0.1, 0.5], [0.8, 0.5]], 0)) == .underline)
        #expect(shapeOf(stroke([[0.2, 0.2], [0.5, 0.6]], 0)) == .line)
        let circle = (0 ... 32).map { i -> [Float] in
            let a = 2 * Float.pi * Float(i) / 32
            return [0.5 + 0.1 * cos(a), 0.5 + 0.2 * sin(a)]
        }
        var s = stroke(circle, 0, fh: 500)
        #expect(shapeOf(s) == .circle)
        s.pin = 1
        #expect(shapeOf(s) == .pin)
    }

    @Test func anArrowPointsTowardItsHeadInEitherDrawingDirection() {
        for shaft: [[Float]] in [[[0.2, 0.8], [0.5, 0.5]], [[0.5, 0.5], [0.2, 0.8]]] {
            let marks = marksOf([stroke(shaft, 0), stroke([[0.42, 0.5], [0.5, 0.5], [0.5, 0.58]], 200)])
            #expect(marks.count == 1)
            #expect(marks[0].shape == .arrow)
            #expect(marks[0].from == [0.2, 0.8])
            #expect(marks[0].to == [0.5, 0.5])
            #expect(describeMark(marks[0]) == "drew an arrow from x 0.20, y 0.80 pointing to x 0.50, y 0.50")
        }
    }

    @Test func realHookedUnderlinesAreNotArrows() {
        for pts in realHookedUnderlines {
            #expect(marksOf([Stroke(t0: 0, t1: 100, fw: 2_560, fh: 1_440, pts: pts)])[0].shape != .arrow)
        }
    }

    @Test func aRealFlatLoopIsACircleAndAOneStrokeArrowPointsToItsTip() {
        let marks = marksOf([realStroke(realLoop, 6_208), realStroke(realArrow, 10_283)])
        #expect(marks.count == 2)
        #expect(marks[0].shape == .circle)
        #expect(marks[0].description == "circled region x 0.30–0.41, y 0.25–0.32")
        #expect(marks[1].shape == .arrow)
        #expect(marks[1].from == norm(4057, 2996))
        #expect(marks[1].to == norm(4653, 3131))
        #expect(marks[1].description == "drew an arrow from x 0.41, y 0.30 pointing to x 0.47, y 0.31")
    }

    /// The circle and underline grouping of `a_circle_with_an_underline_keeps_the_underlined_row_in_its_frame`
    /// (its keyframe half comes with the keyframes).
    @Test func aCircleWithAnUnderlineBoxesTheUnderlineToo() {
        let strokes = [
            stroke(ellipseTurns([0.35, 0.40], [0.10, 0.06], 1), 0),
            stroke([[0.25, 0.72], [0.45, 0.72]], 400),
            stroke([[0.70, 0.22], [0.85, 0.22]], 3_000),
        ]
        let marks = marksOf(strokes)
        #expect(marks.count == 2)
        #expect(marks[0].strokes == [0, 1])
        #expect(marks[0].shape == .circle)
        #expect(marks[0].boxNorm[3] == 0.72)
        #expect(marks[0].boxNorm[1] > 0.3)
    }

    @Test func aLoopWithATailIsACircleRoundTheLoop() {
        var tailed = realStroke(realLoop, 0)
        tailed.pts += [3450, 3260, 0, 3380, 3330, 0, 3300, 3420, 0, 3220, 3500, 0]
        let marks = marksOf([tailed])
        #expect(marks[0].shape == .circle)
        #expect(marks[0].boxNorm == norm(3024, 2529) + norm(4103, 3229))

        let flat: [Float] = [0.2, 0.25, 0.4, 0.35]
        let tail = ellipse([0.3, 0.3], [0.1, 0.05], 0, 2 * .pi) + polyline([[0.4, 0.3], [0.52, 0.38]])
        let overshoot = ellipse([0.3, 0.3], [0.1, 0.05], 0, 2.6 * .pi)
        let leadIn = polyline([[0.18, 0.2], [0.3, 0.25]]) + ellipse([0.3, 0.3], [0.1, 0.05], -.pi / 2, 1.6 * .pi)
        let round = ellipse([0.3, 0.3], [0.1, 0.1], 0, 2 * .pi)
        let shortTail = round + [[0.44, 0.32]]
        let shortLeadIn = [[0.44, 0.32]] + round
        let disc: [Float] = [0.2, 0.2, 0.4, 0.4]
        for (points, want) in [(tail, flat), (overshoot, flat), (leadIn, flat), (shortTail, disc), (shortLeadIn, disc)] {
            let mark = marksOf([stroke(points, 0)])[0]
            #expect(mark.shape == .circle)
            #expect(near(mark.boxNorm, want), "\(mark.boxNorm)")
        }
    }

    @Test func aLongImportedStrokeIsStillMeasured() {
        var points = (0 ..< 3_000).map { k -> [Float] in
            let a = 2 * Float.pi * Float(k) / 2_500
            return [0.3 + 0.1 * cos(a), 0.3 + 0.05 * sin(a)]
        }
        points += polyline([[0.4, 0.3], [0.52, 0.38]])
        let mark = marksOf([stroke(points, 0, fw: 10_000, fh: 10_000)])[0]
        #expect(mark.shape == .circle)
        #expect(near(mark.boxNorm, [0.2, 0.25, 0.4, 0.35]), "\(mark.boxNorm)")

        let scribble = (0 ..< 120_000).map { i -> [Float] in
            let i = Float(i)
            return [0.3 + 0.1 * sin(0.9 * i), 0.3 + 0.022 * sin(0.37 * i)]
        }
        let started = Date()
        let long = marksOf([stroke(scribble, 0)])[0]
        // Hex asks for a second in release; a debug build gets more.
        #expect(Date().timeIntervalSince(started) < 5)
        #expect(long.shape == .mark)
    }

    @Test func everyLoopTheOldRuleCalledACircleStillIs() {
        let cases = [
            ellipse([0.3, 0.3], [0.1, 0.1], 0, 2 * .pi),
            ellipse([0.3, 0.3], [0.1, 0.05], 0, 2 * .pi),
            ellipse([0.3, 0.3], [0.115, 0.05], .pi / 2, .pi / 2 + 2 * .pi - 0.55),
            ellipse([0.3, 0.3], [0.1, 0.1], 0.3, 2 * .pi - 0.3),
            ellipse([0.3, 0.3], [0.05, 0.1], 0.2, 2 * .pi - 0.2),
            ellipseTurns([0.3, 0.3], [0.1, 0.08], 2),
            ellipseTurns([0.3, 0.3], [0.1, 0.1], 3),
            ellipseTurns([0.3, 0.3], [0.1, 0.1], 5),
        ]
        for (i, points) in cases.enumerated() {
            #expect(shapeOf(stroke(points, 0)) == .circle, "case \(i)")
        }
    }

    @Test func flatLoopsCountUpToThreeTurns() {
        for turns: Float in [1, 3] {
            #expect(shapeOf(stroke(ellipseTurns([0.3, 0.3], [0.12, 0.03], turns), 0)) == .circle, "\(turns)")
        }
        #expect(shapeOf(stroke(ellipseTurns([0.3, 0.3], [0.12, 0.03], 4), 0)) == .mark)
    }

    @Test func samplingALongStrokeHidesNeitherZigzagsNorTurns() {
        var zigzag: [[Float]] = []
        for i in 0 ..< 400 {
            let a = 2 * Float.pi * Float(i) / 400
            let p: [Float] = [0.3 + 0.12 * cos(a), 0.3 + 0.03 * sin(a)]
            zigzag += [p, [p[0] + 0.004, p[1] + 0.008], [p[0] - 0.004, p[1] - 0.008]]
        }
        zigzag.append(zigzag[0])
        let turns = (0 ... 12_000).map { k -> [Float] in
            let a = 1_002 * Float.pi * Float(k) / 12_000
            return [0.3 + 0.12 * cos(a), 0.3 + 0.03 * sin(a)]
        }
        for (name, points) in [("zigzag", zigzag), ("501 turns", turns)] {
            #expect(shapeOf(stroke(points, 0)) == .mark, "\(name)")
        }
    }

    @Test func oneStrokeArrowsWithOneOrTwoBarbs() {
        for head: [[Float]] in [[[0.262, 0.236], [0.272, 0.275]], [[0.26, 0.23], [0.3, 0.25], [0.27, 0.27]]] {
            let corners: [[Float]] = [[0.1, 0.3], [0.3, 0.25]] + head
            let mark = marksOf([stroke(polyline(corners), 0)])[0]
            #expect(mark.shape == .arrow, "\(corners)")
            #expect(mark.from == [0.1, 0.3])
            let to = mark.to ?? [0, 0]
            #expect(abs(to[0] - 0.3) < 0.001 && abs(to[1] - 0.25) < 0.001)
        }
    }

    @Test func aLongShaftKeepsItsSmallArrowhead() {
        for x: Float in [0.3, 0.5, 0.8] {
            let tip: [Float] = [x, 0.5]
            let mark = marksOf([stroke(polyline([[0.2, 0.5], tip, [x - 0.02, 0.488], tip, [x - 0.02, 0.512]]), 0)])[0]
            #expect(mark.shape == .arrow, "tip at \(x)")
            let to = mark.to ?? [0, 0]
            #expect(abs(to[0] - x) < 0.001 && abs(to[1] - 0.5) < 0.001)
        }
    }

    @Test func ticksZigzagsScribblesHooksAndArcsAreNotArrowsOrCircles() {
        func scribble(_ n: Int) -> [[Float]] {
            (0 ..< n).map { i in
                let i = Float(i)
                return [0.2 + 0.1 * sin(0.9 * i), 0.2 + 0.022 * sin(0.37 * i)]
            }
        }
        let cases: [(String, [[Float]])] = [
            ("check mark", polyline([[0.1, 0.2], [0.13, 0.24], [0.22, 0.12]])),
            ("V", polyline([[0.1, 0.1], [0.15, 0.25], [0.2, 0.1]])),
            ("narrow V", polyline([[0.1, 0.1], [0.13, 0.25], [0.16, 0.1]])),
            ("zigzag", polyline([[0.1, 0.2], [0.13, 0.16], [0.16, 0.2], [0.19, 0.16], [0.22, 0.2]])),
            ("back and forth", polyline([[0.1, 0.2], [0.3, 0.21], [0.11, 0.225], [0.3, 0.24], [0.11, 0.255]])),
            ("scribble", scribble(60)),
            ("long scribble", scribble(600)),
            ("hooked underline", polyline([[0.1, 0.3], [0.4, 0.3], [0.405, 0.27]])),
            ("curled underline", polyline([[0.1, 0.3], [0.4, 0.3], [0.415, 0.29], [0.415, 0.275], [0.4, 0.265]])),
            ("one-sided barb", polyline([[0.1, 0.3], [0.3, 0.25], [0.26, 0.24]])),
            ("line", polyline([[0.1, 0.3], [0.4, 0.3]])),
            ("C", ellipse([0.3, 0.3], [0.1, 0.1], .pi / 4, 1.75 * .pi)),
            ("flat C", ellipse([0.3, 0.3], [0.1, 0.025], 0.8, 2 * .pi - 0.8)),
        ]
        for (name, points) in cases {
            let shape = shapeOf(stroke(points, 0))
            #expect(shape != .arrow && shape != .circle, "\(name) became \(shape)")
        }
    }

    /// `pins_lasers_and_group_limits`, without the laser (Annotate in Sondine has none).
    @Test func pinsAndGroupLimits() {
        var strokes = (0 ..< 8).filter { $0 != 1 }.map { stroke([[0.5, 0.5]], UInt64($0) * 200) }
        var pin = stroke([[0.25, 0.4]], 1_600)
        pin.pin = 1
        strokes.append(pin)
        strokes.append(stroke([[0.5, 0.5]], 1_700))
        strokes.append(stroke([[0.5, 0.5]], 4_000))
        let marks = marksOf(strokes)
        #expect(marks.map(\.strokes.count) == [6, 1, 1, 1, 1])
        #expect(marks[0].strokes == [0, 1, 2, 3, 4, 5])
        #expect(marks[2].shape == .pin)
        #expect(marks[2].id == "m3")
        #expect(describeMark(marks[2]) == "pin 1 at x 0.25, y 0.40")
    }

    /// `descriptions_include_group_count_and_label`, without the label (Sondine reads no
    /// accessibility).
    @Test func descriptionsIncludeTheGroupCount() {
        let strokes = [stroke([[0.1, 0.5], [0.8, 0.5]], 0), stroke([[0.2, 0.5], [0.7, 0.5]], 200)]
        #expect(marksOf(strokes)[0].description == "underlined x 0.10–0.80 at y 0.50 (2 strokes)")
    }

    /// `smooth_laser_and_ink_handle_stationary_duplicate_points`, for ink.
    @Test func smoothingHandlesStationaryDuplicatePoints() {
        #expect(smoothInkPoints([InkPoint(120, 240), InkPoint(120, 240), InkPoint(120, 240)]).count == 1)
        #expect(smoothInkPoints([]).isEmpty)
    }

    /// The fade and the glow (ink.rs): whole for 650 ms, gone at 1.3 s; the glow rises and goes.
    @Test func liftedInkFadesAndTheGlowGoes() {
        #expect(inkAlpha(ageMs: 0) == 1)
        #expect(inkAlpha(ageMs: 650) == 1)
        #expect(abs(inkAlpha(ageMs: 975) - 0.25) < 0.001)
        #expect(inkAlpha(ageMs: 1_300) == 0)
        #expect(startGlow(ms: 0) == 0)
        #expect(startGlow(ms: 200) == 1)
        #expect(startGlow(ms: 1_100) == 0)
        #expect(abs(inkWidth(pressure: 2) - 5.175) < 0.0001)
    }
}
