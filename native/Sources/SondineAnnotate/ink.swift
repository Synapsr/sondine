// Ported from Hex (github.com/anomalyco/hex, MIT, Copyright (c) 2026 Christopher Langton):
// crates/router/src/model.rs (`Stroke`, the interaction events) and crates/capture/src/capture.rs
// (`track_shift_ink_at`, `pointer_down`/`pointer_up`, `scroll_at`, `is_real_ink`), at commit
// 2bf034f. See HEX-LICENSE and UPSTREAM.md beside this file.

/// Coordinates in `Stroke.pts` are scaled to `0...10_000` of the target's width and height.
public let inkScale: Int32 = 10_000
/// Pause longer than this between strokes starts a new mark.
public let markGapMs: UInt64 = 1_200
/// The most strokes one mark groups.
public let maxMarkStrokes = 6
/// A press that moves less than this is a click, else a drag.
public let clickSlopPt: Float = 12
/// A stroke is ink once it spans this much.
public let minInkSpanPt: Float = 6
/// Scrolls closer than this join one.
public let scrollCoalesceMs: UInt64 = 1_500
/// A point is added once the pointer moved this far from the last one.
let minInkStepPt: Float = 1.5
/// The most points one stroke keeps.
let maxStrokePoints = 2_400

/// One ink stroke, as Hex keeps it: flat triples `[x, y, dtMs, …]`, `x` and `y` in `0...inkScale`
/// of the target, `dtMs` since `t0`; `fw` × `fh` is the target's size in points.
public struct Stroke: Codable, Sendable, Equatable {
    public var t0: UInt64
    public var t1: UInt64
    public var fw: UInt32
    public var fh: UInt32
    public var pin: UInt32?
    public var pts: [Int32]

    public init(t0: UInt64, t1: UInt64, fw: UInt32, fh: UInt32, pin: UInt32? = nil, pts: [Int32]) {
        self.t0 = t0
        self.t1 = t1
        self.fw = fw
        self.fh = fh
        self.pin = pin
        self.pts = pts
    }

    var pointCount: Int { pts.count / 3 }

    /// The points in `0...1`.
    public var normalizedPoints: [[Float]] {
        stride(from: 0, to: pts.count - 2, by: 3).map { [Float(pts[$0]) / Float(inkScale), Float(pts[$0 + 1]) / Float(inkScale)] }
    }

    /// `(x, y, absolute ms)` points.
    public var timedPoints: [(x: Float, y: Float, tMs: UInt64)] {
        stride(from: 0, to: pts.count - 2, by: 3).map {
            (Float(pts[$0]) / Float(inkScale), Float(pts[$0 + 1]) / Float(inkScale), t0 + UInt64(max(pts[$0 + 2], 0)))
        }
    }

    /// Whether it drew at least two points spanning `minInkSpanPt` before `beforeMs`.
    public func drew(before beforeMs: UInt64) -> Bool {
        guard pts.count >= 2 else { return false }
        let (x0, y0) = (pts[0], pts[1])
        var points = 0
        var span: Float = 0
        for index in stride(from: 0, to: pts.count - 2, by: 3) {
            guard t0 + UInt64(max(pts[index + 2], 0)) < beforeMs else { break }
            points += 1
            let dx = Float(pts[index] - x0) / Float(inkScale) * Float(fw)
            let dy = Float(pts[index + 1] - y0) / Float(inkScale) * Float(fh)
            span = max(span, (dx * dx + dy * dy).squareRoot())
        }
        return points >= 2 && span >= minInkSpanPt
    }

    /// Ink, not a twitch of ⇧: two points at least, spanning 6 pt.
    public var isRealInk: Bool { drew(before: .max) }
}

/// What the user did besides ink: clicks, drags and scrolls on the target, normalized. Encoded
/// as Hex encodes them: `{"kind": "click", "t": …, …}`.
public enum InteractionEvent: Codable, Sendable, Equatable {
    case click(t: UInt64, x: Float, y: Float, button: String)
    case drag(t: UInt64, t1: UInt64, x0: Float, y0: Float, x1: Float, y1: Float)
    case scroll(t: UInt64, x: Float, y: Float, dx: Float, dy: Float)

    public var tMs: UInt64 {
        switch self {
        case let .click(t, _, _, _), let .drag(t, _, _, _, _, _), let .scroll(t, _, _, _, _): t
        }
    }

    private enum Key: String, CodingKey {
        case kind, t, t1, x, y, x0, y0, x1, y1, dx, dy, button
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: Key.self)
        let t = try c.decode(UInt64.self, forKey: .t)
        switch try c.decode(String.self, forKey: .kind) {
        case "click":
            self = try .click(t: t, x: c.decode(Float.self, forKey: .x), y: c.decode(Float.self, forKey: .y), button: c.decodeIfPresent(String.self, forKey: .button) ?? "left")
        case "drag":
            self = try .drag(t: t, t1: c.decode(UInt64.self, forKey: .t1), x0: c.decode(Float.self, forKey: .x0), y0: c.decode(Float.self, forKey: .y0), x1: c.decode(Float.self, forKey: .x1), y1: c.decode(Float.self, forKey: .y1))
        case "scroll":
            self = try .scroll(t: t, x: c.decode(Float.self, forKey: .x), y: c.decode(Float.self, forKey: .y), dx: c.decode(Float.self, forKey: .dx), dy: c.decode(Float.self, forKey: .dy))
        case let kind:
            throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "unknown event \(kind)")
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: Key.self)
        switch self {
        case let .click(t, x, y, button):
            try c.encode("click", forKey: .kind)
            try c.encode(t, forKey: .t)
            try c.encode(x, forKey: .x)
            try c.encode(y, forKey: .y)
            try c.encode(button, forKey: .button)
        case let .drag(t, t1, x0, y0, x1, y1):
            try c.encode("drag", forKey: .kind)
            try c.encode(t, forKey: .t)
            try c.encode(t1, forKey: .t1)
            try c.encode(x0, forKey: .x0)
            try c.encode(y0, forKey: .y0)
            try c.encode(x1, forKey: .x1)
            try c.encode(y1, forKey: .y1)
        case let .scroll(t, x, y, dx, dy):
            try c.encode("scroll", forKey: .kind)
            try c.encode(t, forKey: .t)
            try c.encode(x, forKey: .x)
            try c.encode(y, forKey: .y)
            try c.encode(dx, forKey: .dx)
            try c.encode(dy, forKey: .dy)
        }
    }
}

/// The target the ink lands on: the filmed display, in global top-left points.
public struct InkTarget: Sendable, Equatable {
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double

    public init(x: Double, y: Double, width: Double, height: Double) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }

    func contains(_ px: Double, _ py: Double) -> Bool {
        width >= 16 && height >= 16 && px >= x && px <= x + width && py >= y && py <= y + height
    }

    /// `(nx, ny)` in `0...1`, and the target's size in whole points.
    func normalize(_ px: Double, _ py: Double) -> (Float, Float, UInt32, UInt32) {
        let nx = Float(min(max((px - x) / max(width, 1), 0), 1))
        let ny = Float(min(max((py - y) / max(height, 1), 0), 1))
        return (nx, ny, UInt32(max(width.rounded(), 1)), UInt32(max(height.rounded(), 1)))
    }
}

/// Records an annotation's ink and events from `InkInput`s, as Hex's telemetry does: pure ⇧
/// moves inside the target extend the live stroke; ⇧ coming up ends it, kept if it is real ink;
/// a ⇧-click is drawing, not a click; plain presses become clicks or drags.
public struct InkRecorder: Sendable {
    public var target: InkTarget
    public private(set) var strokes: [Stroke] = []
    public private(set) var events: [InteractionEvent] = []
    /// The stroke being drawn, shown live.
    public private(set) var live: Stroke?
    private var shiftHeld = false
    private var dragStart: (tMs: UInt64, x: Float, y: Float)?
    private var shiftPress = false
    /// Where the pointer last was, in global points.
    public private(set) var pointer: (x: Double, y: Double) = (0, 0)

    public init(target: InkTarget) {
        self.target = target
    }

    /// True when the input changed what the overlay shows (a stroke grew or ended).
    @discardableResult
    public mutating func handle(_ input: InkInput) -> Bool {
        switch input {
        case let .buttonDown(t, x, y, right, shiftOnly):
            if !shiftOnly {
                pointerDown(t, x, y)
            } else if !right, target.contains(x, y) {
                shiftPress = true
            }
            return false
        case let .buttonUp(t, x, y, right, shiftOnly):
            let wasShiftPress = !right && shiftPress
            shiftPress = false
            if !wasShiftPress, !shiftOnly { pointerUp(t, x, y, right: right) }
            return false
        case let .scroll(t, x, y, dx, dy):
            scroll(t, x, y, Float(dx), Float(dy))
            return false
        case let .move(t, x, y, shiftOnly):
            pointer = (x, y)
            return trackInk(t, x, y, pure: shiftOnly)
        }
    }

    /// Ends the annotation: the live stroke is kept if it is ink; returns everything.
    public mutating func finish() -> (strokes: [Stroke], events: [InteractionEvent]) {
        if let live, live.isRealInk { strokes.append(live) }
        live = nil
        dragStart = nil
        shiftPress = false
        shiftHeld = false
        defer {
            strokes = []
            events = []
        }
        return (strokes, events)
    }

    /// The strokes and events so far, the stroke under way left out: a revision of a call's
    /// annotation, which goes on growing.
    public func snapshot() -> (strokes: [Stroke], events: [InteractionEvent]) {
        (strokes, events)
    }

    /// Forgets the strokes begun and the events made from `tMs` on (a capture thrown away, ADR
    /// 065), the stroke under way with them.
    public mutating func drop(from tMs: UInt64) {
        strokes.removeAll { $0.t0 >= tMs }
        events.removeAll { $0.tMs >= tMs }
        live = nil
        shiftHeld = false
        dragStart = nil
        shiftPress = false
    }

    /// Drops the stroke under way, kept nowhere: the draw key met a click, a scroll or a keystroke.
    public mutating func discardLive() {
        live = nil
        shiftHeld = false
    }

    /// Ends the stroke under way where the pointer is, as letting go of ⇧ does.
    @discardableResult
    public mutating func endStroke(atMs t: UInt64) -> Bool {
        trackInk(t, pointer.x, pointer.y, pure: false)
    }

    private mutating func trackInk(_ t: UInt64, _ x: Double, _ y: Double, pure: Bool) -> Bool {
        let previous = shiftHeld || live != nil
        if pure, target.contains(x, y) {
            shiftHeld = true
            let (nx, ny, fw, fh) = target.normalize(x, y)
            let sx = Int32((nx * Float(inkScale)).rounded())
            let sy = Int32((ny * Float(inkScale)).rounded())
            var stroke = live ?? Stroke(t0: t, t1: t, fw: fw, fh: fh, pts: [])
            let dt = Int32(clamping: t >= stroke.t0 ? t - stroke.t0 : 0)
            let push: Bool
            if stroke.pts.count >= 3 {
                let px = stroke.pts[stroke.pts.count - 3]
                let py = stroke.pts[stroke.pts.count - 2]
                let dx = Float(sx - px) / Float(inkScale) * Float(fw)
                let dy = Float(sy - py) / Float(inkScale) * Float(fh)
                push = (dx * dx + dy * dy).squareRoot() >= minInkStepPt
            } else {
                push = true
            }
            var grew = live == nil
            if push, stroke.pointCount < maxStrokePoints {
                stroke.pts += [sx, sy, dt]
                stroke.t1 = t
                grew = true
            }
            live = stroke
            return grew
        } else if !pure, previous {
            shiftHeld = false
            let ended = live
            live = nil
            if let ended, ended.isRealInk { strokes.append(ended) }
            return ended != nil
        }
        return false
    }

    private mutating func pointerDown(_ t: UInt64, _ x: Double, _ y: Double) {
        guard target.contains(x, y) else { return }
        let (nx, ny, _, _) = target.normalize(x, y)
        dragStart = (t, nx, ny)
    }

    private mutating func pointerUp(_ t: UInt64, _ x: Double, _ y: Double, right: Bool) {
        guard let start = dragStart else { return }
        dragStart = nil
        let (nx, ny, fw, fh) = target.normalize(x, y)
        let dx = (nx - start.x) * Float(fw)
        let dy = (ny - start.y) * Float(fh)
        if (dx * dx + dy * dy).squareRoot() < clickSlopPt {
            events.append(.click(t: start.tMs, x: start.x, y: start.y, button: right ? "right" : "left"))
        } else {
            events.append(.drag(t: start.tMs, t1: t, x0: start.x, y0: start.y, x1: nx, y1: ny))
        }
    }

    private mutating func scroll(_ t: UInt64, _ x: Double, _ y: Double, _ dx: Float, _ dy: Float) {
        guard dx != 0 || dy != 0, target.contains(x, y) else { return }
        let (nx, ny, _, _) = target.normalize(x, y)
        if case let .scroll(last, _, _, pdx, pdy)? = events.last, t >= last, t - last < scrollCoalesceMs {
            events[events.count - 1] = .scroll(t: t, x: nx, y: ny, dx: pdx + dx, dy: pdy + dy)
            return
        }
        events.append(.scroll(t: t, x: nx, y: ny, dx: dx, dy: dy))
    }
}
