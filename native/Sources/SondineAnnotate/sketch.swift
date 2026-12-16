// Ported from Hex (github.com/anomalyco/hex, MIT, Copyright (c) 2026 Christopher Langton):
// crates/capture/src/sketch.rs (shapes, marks, their descriptions, ink smoothing) and
// src/rune_ui/capture_capsule/ink.rs (the fade and the start glow), at commit 2bf034f.
// See HEX-LICENSE and UPSTREAM.md beside this file.

import Foundation

public typealias InkPoint = SIMD2<Float>

/// What a stroke, or a mark of a few strokes, is.
public enum Shape: String, Codable, Sendable {
    case circle, underline, line, arrow, tap, pin, mark, flag
}

/// Strokes drawn together (within `markGapMs`, at most `maxMarkStrokes`), and what they are.
public struct Mark: Codable, Sendable, Equatable {
    public var id: String
    /// Indexes into the annotation's strokes.
    public var strokes: [Int]
    public var t0: UInt64
    public var t1: UInt64
    /// `[x0, y0, x1, y1]` in `0...1`.
    public var boxNorm: [Float]
    public var shape: Shape
    public var from: [Float]?
    public var to: [Float]?
    public var pin: UInt32?
    public var description: String
    /// The keyframe file it is drawn on, once keyframes are chosen.
    public var frame: String?
}

public func inkBounds(_ points: [InkPoint]) -> [Float] {
    guard let first = points.first else { return [0, 0, 0, 0] }
    var b = [first.x, first.y, first.x, first.y]
    for p in points {
        b[0] = min(b[0], p.x)
        b[1] = min(b[1], p.y)
        b[2] = max(b[2], p.x)
        b[3] = max(b[3], p.y)
    }
    return b
}

@inline(__always) func distance(_ a: InkPoint, _ b: InkPoint) -> Float {
    let d = a - b
    return (d.x * d.x + d.y * d.y).squareRoot()
}

extension Stroke {
    var inkPoints: [InkPoint] {
        stride(from: 0, to: pts.count - 2, by: 3).map { InkPoint(Float(pts[$0]) / Float(inkScale), Float(pts[$0 + 1]) / Float(inkScale)) }
    }
}

public func shapeOf(_ stroke: Stroke) -> Shape { inkOf(stroke).shape }

/// One stroke's shape and what a mark needs from it, in normalized coordinates.
struct Ink {
    var shape: Shape
    /// What the stroke covers: a circle's loop without its lead-in or tail, else the whole stroke.
    var region: [Float]
    /// A one-stroke arrow's shaft start and tip.
    var ends: (InkPoint, InkPoint)?
}

func inkOf(_ stroke: Stroke) -> Ink {
    let norm = stroke.inkPoints
    let region = inkBounds(norm)
    func plain(_ shape: Shape) -> Ink { Ink(shape: shape, region: region, ends: nil) }
    if stroke.pin != nil { return plain(.pin) }
    let scale = InkPoint(Float(stroke.fw), Float(stroke.fh))
    let points = norm.map { $0 * scale }
    guard let first = points.first, let last = points.last else { return plain(.tap) }
    let b = inkBounds(points)
    let (w, h) = (b[2] - b[0], b[3] - b[1])
    var len: Float = 0
    var shoelace: Float = 0
    for i in points.indices.dropLast() {
        len += distance(points[i], points[i + 1])
        shoelace += points[i].x * points[i + 1].y - points[i + 1].x * points[i].y
    }
    shoelace += last.x * first.y - first.x * last.y
    let chord = distance(first, last)
    func loopBox() -> [Float]? {
        loopIn(points).map { inkBounds(Array(norm[$0.0 ... $0.1])) }
    }
    if (w * w + h * h).squareRoot() < 14 {
        return plain(.tap)
    } else if encloses(gap: chord, maxGap: 0.35, len: len, box: b, area: 0.5 * abs(shoelace)) {
        // A short tail or lead-in can still end close enough to count; what was circled is the
        // loop inside it. A stroke that goes round more than once keeps its whole box.
        let loop = len <= 1.5 * ellipsePerimeter(b) ? loopBox() : nil
        return Ink(shape: .circle, region: loop ?? region, ends: nil)
    } else if chord > 0.88 * len {
        return plain(w > 2.5 * h ? .underline : .line)
    } else if let loop = loopBox() {
        return Ink(shape: .circle, region: loop, ends: nil)
    } else if let tip = arrowTip(points, big: max(w, h)) {
        return Ink(shape: .arrow, region: region, ends: (norm[0], norm[tip]))
    }
    return plain(.mark)
}

/// The most points `loopIn` tries as a loop's ends.
let maxLoopPoints = 512

/// Ramanujan's approximation of the perimeter of the ellipse filling box `b`.
func ellipsePerimeter(_ b: [Float]) -> Float {
    let (w, h) = (b[2] - b[0], b[3] - b[1])
    return Float.pi / 2 * (3 * (w + h) - ((3 * w + h) * (w + 3 * h)).squareRoot())
}

/// Whether a path (pixels) goes round something: it ends within `maxGap` of its long side of
/// where it began, is longer than twice its long side, fills a third of its box, and the box's
/// short side is over 0.42 of its long side. Flatter loops, to 5:1, count too when they also
/// close well within their short side and go round at most three times.
func encloses(gap: Float, maxGap: Float, len: Float, box b: [Float], area: Float) -> Bool {
    let (w, h) = (b[2] - b[0], b[3] - b[1])
    let (big, small) = (max(w, h), min(w, h))
    return gap < maxGap * big
        && len > 2 * big
        && small >= 18
        && area > 0.32 * w * h
        && (small > 0.42 * big || (small > 0.2 * big && gap < 0.6 * small && len <= 3.5 * ellipsePerimeter(b)))
}

/// The loop inside a stroke (pixels) that circles something once before or after a lead-in,
/// tail or overshoot: the stretch `i...j`, at least 0.6 of the stroke's length, whose ends meet
/// within 0.15 of its size, that `encloses` its box and goes round at most one and a half times.
/// Of several, the one whose ends meet closest. Ends are tried every `step`th point; each stretch
/// is judged by the whole path's length and area (prefix sums).
func loopIn(_ points: [InkPoint]) -> (Int, Int)? {
    let n = points.count
    guard n >= 3 else { return nil }
    var run = [Double](repeating: 0, count: n)
    var twiceArea = [Double](repeating: 0, count: n)
    for i in 1 ..< n {
        run[i] = run[i - 1] + Double(distance(points[i - 1], points[i]))
        twiceArea[i] = twiceArea[i - 1] + Double(points[i - 1].x) * Double(points[i].y) - Double(points[i].x) * Double(points[i - 1].y)
    }
    let total = run[n - 1]
    let step = (n + maxLoopPoints - 1) / maxLoopPoints
    var ends = Array(stride(from: 0, to: n, by: step))
    if ends.last != n - 1 { ends.append(n - 1) }
    var best: (closeness: Float, i: Int, j: Int)?
    for (k, i) in ends.enumerated() {
        let a = points[i]
        var b = [a.x, a.y, a.x, a.y]
        for j in ends[(k + 1)...] {
            let z = points[j]
            b = [min(b[0], z.x), min(b[1], z.y), max(b[2], z.x), max(b[3], z.y)]
            let length = run[j] - run[i]
            if length < 0.6 * total { continue }
            let gap = distance(a, z)
            let closeness = gap / max(b[2] - b[0], b[3] - b[1])
            if let best, closeness >= best.closeness { continue }
            let len = Float(length)
            let twice = twiceArea[j] - twiceArea[i] + Double(z.x) * Double(a.y) - Double(a.x) * Double(z.y)
            if len <= 1.5 * ellipsePerimeter(b), encloses(gap: gap, maxGap: 0.15, len: len, box: b, area: Float(0.5 * abs(twice))) {
                best = (closeness, i, j)
            }
        }
    }
    return best.map { ($0.i, $0.j) }
}

/// How far `p` is from the line through `a` and `b`.
func offLine(_ p: InkPoint, _ a: InkPoint, _ b: InkPoint) -> Float {
    abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / distance(a, b)
}

/// The most a one-stroke arrow's head must turn back or run out its barbs (pixels).
let headSlackPx: Float = 16

/// The tip of an arrow drawn in one stroke (pixels, `big` its box's long side): a straight shaft
/// from the first point to the tip, where the stroke turns back into one or two straight barbs
/// that end behind the tip, and the head reaches both sides of the shaft.
func arrowTip(_ points: [InkPoint], big: Float) -> Int? {
    func headSlack(_ shaft: Float) -> Float { min(0.15 * shaft, headSlackPx) }
    let start = points[0]
    var tip = 0
    var turned = false
    for (i, p) in points.enumerated() {
        let d = distance(start, p)
        let far = distance(start, points[tip])
        if d >= far {
            tip = i
        } else if far >= 0.5 * big, d < far - headSlack(far) {
            turned = true
            break
        }
    }
    let t = points[tip]
    let shaft = distance(start, t)
    guard turned, !points[..<tip].contains(where: { offLine($0, start, t) > 0.1 * shaft }) else { return nil }
    // The direction the shaft arrives in, over its last 30 %.
    var arc: Float = 0
    for i in 0 ..< tip { arc += distance(points[i], points[i + 1]) }
    var run: Float = 0
    var back = 0
    for i in 0 ..< tip {
        run += distance(points[i], points[i + 1])
        if run >= 0.7 * arc {
            back = i
            break
        }
    }
    let along = distance(points[back], t)
    guard along >= 1 else { return nil }
    let dir = (t - points[back]) / along
    // Barbs: runs away from the tip by at least `slack`, each from the nearest point before it.
    let slack = headSlack(shaft)
    var barbs: [(Int, Int)] = []
    var (out, near, rising) = (tip, tip, true)
    for i in (tip + 1) ..< points.count {
        let p = points[i]
        if (p.x - t.x) * dir.x + (p.y - t.y) * dir.y > slack { return nil }
        let d = distance(t, p)
        if rising {
            if d >= distance(t, points[out]) {
                out = i
            } else if d < distance(t, points[out]) - slack {
                barbs.append((near, out))
                (near, rising) = (i, false)
            }
        } else if d <= distance(t, points[near]) {
            near = i
        } else if d > distance(t, points[near]) + slack {
            (out, rising) = (i, true)
        }
    }
    if rising, distance(t, points[out]) >= slack { barbs.append((near, out)) }
    func cosine(_ degrees: Float) -> Float { cos(degrees * .pi / 180) }
    var measured: [(Float, Float)] = []
    for (from, end) in barbs {
        let (a, z) = (points[from], points[end])
        let span = distance(a, z)
        if points[from ... end].contains(where: { offLine($0, a, z) > 0.15 * span }) { return nil }
        let e = z - t
        let d = (e.x * e.x + e.y * e.y).squareRoot()
        let c = -(e.x * dir.x + e.y * dir.y) / d
        if d > 0.9 * shaft || c < cosine(75) { return nil }
        measured.append((d, c))
    }
    let head: Bool
    switch measured.count {
    case 1: head = measured[0].0 <= 0.6 * shaft && measured[0].1 <= cosine(15)
    case 2: head = max(measured[0].1, measured[1].1) <= cosine(5)
    default: head = false
    }
    // The head spreads to both sides of the shaft; an underline that hooks back doesn't.
    func side(_ p: InkPoint) -> Float { dir.x * (p.y - t.y) - dir.y * (p.x - t.x) }
    let left = points[tip...].map { side($0) }.reduce(0, max)
    let right = points[tip...].map { -side($0) }.reduce(0, max)
    return head && min(left, right) > 0.3 * max(left, right) ? tip : nil
}

/// Strokes drawn together, and what they are: a circle (boxing everything drawn with it), an
/// arrow (one stroke, or a line with one or two small strokes at an end), a line, an underline,
/// a tap, a pin, or a mark.
public func marksOf(_ strokes: [Stroke]) -> [Mark] {
    var groups: [[Int]] = []
    for (i, stroke) in strokes.enumerated() {
        if var group = groups.last {
            let previous = strokes[group.last!]
            if previous.pin == nil, stroke.pin == nil,
               stroke.t0 >= previous.t1 ? stroke.t0 - previous.t1 <= markGapMs : true,
               group.count < maxMarkStrokes {
                group.append(i)
                groups[groups.count - 1] = group
                continue
            }
        }
        groups.append([i])
    }
    return groups.enumerated().map { index, group in
        let first = strokes[group[0]]
        let all = group.flatMap { strokes[$0].inkPoints }
        var mark = Mark(
            id: "m\(index + 1)", strokes: group, t0: first.t0,
            t1: group.map { strokes[$0].t1 }.max() ?? first.t1,
            boxNorm: inkBounds(all), shape: .mark, from: nil, to: nil, pin: first.pin, description: "", frame: nil
        )
        if first.pin != nil {
            let p = first.inkPoints.first ?? .zero
            mark.boxNorm = [p.x, p.y, p.x, p.y]
            mark.shape = .pin
        } else {
            struct Sized {
                let stroke: Stroke
                let ink: Ink
                let box: [Float]
                let points: [InkPoint]
                let size: Float
            }
            var sized = group.map { j -> Sized in
                let s = strokes[j]
                let points = s.inkPoints
                let b = inkBounds(points)
                return Sized(stroke: s, ink: inkOf(s), box: b, points: points, size: (b[2] - b[0]) * Float(s.fw) + (b[3] - b[1]) * Float(s.fh))
            }
            // Largest first; equal sizes keep drawing order, as Rust's stable sort does.
            sized = sized.enumerated().sorted { $0.element.size > $1.element.size || ($0.element.size == $1.element.size && $0.offset < $1.offset) }.map(\.element)
            let main = sized[0]
            let shape = main.ink.shape
            let rest = sized.dropFirst()
            let a = main.points.first ?? .zero
            let z = main.points.last ?? a
            if shape == .line || shape == .underline, (1 ... 2).contains(rest.count) {
                let scale = InkPoint(Float(main.stroke.fw), Float(main.stroke.fh))
                let len = distance(a * scale, z * scale)
                func near(_ p: InkPoint) -> Bool {
                    rest.allSatisfy { r in
                        distance(InkPoint((r.box[0] + r.box[2]) / 2, (r.box[1] + r.box[3]) / 2) * scale, p * scale) < 0.35 * len
                    }
                }
                if near(z) || near(a) {
                    mark.shape = .arrow
                    mark.from = near(z) ? [a.x, a.y] : [z.x, z.y]
                    mark.to = near(z) ? [z.x, z.y] : [a.x, a.y]
                }
            }
            if mark.shape != .arrow, rest.allSatisfy({ $0.ink.shape == shape }) || shape == .circle {
                switch shape {
                case .circle:
                    // What was marked: each circle's loop without its lead-in or tail, plus every
                    // other stroke drawn with it.
                    mark.shape = .circle
                    let corners = sized.flatMap { [InkPoint($0.ink.region[0], $0.ink.region[1]), InkPoint($0.ink.region[2], $0.ink.region[3])] }
                    mark.boxNorm = inkBounds(corners)
                case .line where rest.isEmpty:
                    mark.shape = .line
                    mark.from = [a.x, a.y]
                    mark.to = [z.x, z.y]
                case .arrow where rest.isEmpty:
                    mark.shape = .arrow
                    mark.from = main.ink.ends.map { [$0.0.x, $0.0.y] }
                    mark.to = main.ink.ends.map { [$0.1.x, $0.1.y] }
                case .tap, .underline:
                    mark.shape = shape
                default:
                    break
                }
            }
        }
        mark.description = describeMark(mark)
        return mark
    }
}

private func two(_ value: Float) -> String { String(format: "%.2f", value) }

private func at(_ p: [Float]) -> String { "x \(two(p[0])), y \(two(p[1]))" }

/// A sentence for a mark, as Hex writes it for agents: « circled region x 0.30–0.41, y … ».
public func describeMark(_ mark: Mark) -> String {
    let b = mark.boxNorm
    let region = "x \(two(b[0]))–\(two(b[2])), y \(two(b[1]))–\(two(b[3]))"
    let many = mark.strokes.count > 1 ? " (\(mark.strokes.count) strokes)" : ""
    switch mark.shape {
    case .circle: return "circled region \(region)\(many)"
    case .underline: return "underlined x \(two(b[0]))–\(two(b[2])) at y \(two((b[1] + b[3]) / 2))\(many)"
    case .line: return "drew a line from \(at(mark.from ?? [b[0], b[1]])) to \(at(mark.to ?? [b[2], b[3]]))"
    case .arrow: return "drew an arrow from \(at(mark.from ?? [b[0], b[1]])) pointing to \(at(mark.to ?? [b[2], b[3]]))"
    case .pin: return "pin \(mark.pin ?? 1) at \(at([b[0], b[1]]))"
    case .tap: return "tapped \(at([(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]))\(many)"
    case .mark: return "marked region \(region)\(many)"
    case .flag: return "flagged this moment"
    }
}

// MARK: Ink on screen

/// Lifted ink stays this long, then fades over as long again.
public let inkHoldMs: UInt64 = 650
public let inkFadeMs: UInt64 = 650

/// A lifted stroke's opacity `ageMs` after it lifted: whole for 650 ms, then (1 − t)².
public func inkAlpha(ageMs: UInt64) -> Float {
    if ageMs <= inkHoldMs { return 1 }
    let t = min(max(Float(ageMs - inkHoldMs) / Float(inkFadeMs), 0), 1)
    return (1 - t) * (1 - t)
}

/// The red edge's strength `ms` into an annotation of a whole display: rises over 0.12 s, gone by
/// 1.1 s.
public func startGlow(ms: Float) -> Float {
    func smooth(_ a: Float, _ b: Float, _ x: Float) -> Float {
        let t = min(max((x - a) / (b - a), 0), 1)
        return t * t * (3 - 2 * t)
    }
    return smooth(0, 120, ms) * (1 - smooth(350, 1_100, ms))
}

/// Ink's width at a smoothed point: 4.5 pt times its pressure, clamped to 0.55–1.15.
public func inkWidth(pressure: Float) -> Float { 4.5 * min(max(pressure, 0.55), 1.15) }

/// A stroke's points (in points on screen), streamlined and curved, each with a pressure from
/// its speed, as Hex draws live ink.
public func smoothInkPoints(_ points: [InkPoint]) -> [(InkPoint, Float)] {
    guard let first = points.first else { return [] }
    if points.count == 1 { return [(first, 0.85)] }
    let streamline: Float = 0.45
    var filtered: [(InkPoint, Float)] = [(first, 0.85)]
    var pressure: Float = 0.85
    for p in points.dropFirst() {
        let previous = filtered.last!.0
        let next = previous + (p - previous) * streamline
        let d = distance(previous, next)
        if d >= 0.5 {
            let speed = min(max(d / 14, 0), 1)
            let target = 1.08 - 0.36 * speed
            pressure += (target - pressure) * 0.32
            filtered.append((next, min(max(pressure, 0.65), 1.12)))
        }
    }
    if let last = points.last {
        if distance(filtered.last!.0, last) >= 0.5 {
            filtered.append((last, pressure))
        } else {
            filtered[filtered.count - 1].0 = last
        }
    }
    guard filtered.count > 2 else { return filtered }
    var curve: [(InkPoint, Float)] = [filtered[0]]
    for i in 1 ..< filtered.count - 1 {
        let (previous, control, next) = (filtered[i - 1], filtered[i], filtered[i + 1])
        let a = (previous.0 + (control.0 - previous.0) * 0.5, (previous.1 + control.1) * 0.5)
        let b = i + 1 == filtered.count - 1 ? next : (control.0 + (next.0 - control.0) * 0.5, (control.1 + next.1) * 0.5)
        let steps = Int(min(max(((distance(a.0, control.0) + distance(control.0, b.0)) / 3).rounded(.up), 2), 8))
        for s in 0 ..< steps {
            let u = Float(s) / Float(steps)
            let inv = 1 - u
            let point = inv * inv * a.0 + 2 * inv * u * control.0 + u * u * b.0
            let width = inv * inv * a.1 + 2 * inv * u * control.1 + u * u * b.1
            curve.append((point, width))
        }
    }
    curve.append(filtered.last!)
    return curve
}
