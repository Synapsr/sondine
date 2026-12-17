// Ported from Hex (github.com/anomalyco/hex, MIT, Copyright (c) 2026 Christopher Langton):
// crates/capture/src/autocrop.rs with autocrop/rect.rs and autocrop/changes.rs, and `CropKind`,
// `KeyframeCrop`, `AutocropInfo` of crates/router/src/model.rs, at commit 2bf034f.
// See HEX-LICENSE and UPSTREAM.md beside this file.
//
// Auto-crop: work out from the window log, the ink, clicks and the cursor where each keyframe's
// moment happened, and crop the keyframes to it. Per keyframe (the slice of the timeline halfway
// to its neighbours):
//
// 1. Collect the activity: ink, clicks, drags, scrolls, cursor dwell, and the regions that
//    changed since the previous keyframe, each with a weight. Cursor samples far from every
//    deliberate input are outliers.
// 2. Attribute the weight to the frontmost window under each point (a menu or panel counts for
//    its app's window, the menu bar for the frontmost app's).
// 3. If one to `maxWindows` windows hold `snapThreshold` of it, crop to them (plus any input
//    outside, and the menu). A window bigger than `bigWindow` of the screen is not a useful crop,
//    so the crop focuses on the activity inside it, with `context` of the window as margin. With
//    no window log, the activity box gets the same margin against the screen. A panel-sized
//    change of the keyframe's own far from the input and the resting cursor joins the crop too.
// 4. Pad, grow to the minimum size, cap the zoom, normalise the aspect, keep it on screen.
// 5. Neighbouring crops that overlap by `mergeIou` become one, and the zoom changes at most
//    `zoomStep` (by area) between neighbours. Keyframes with no activity reuse the previous crop
//    or take the frontmost window.
// 6. Crops around activity move their edges into white space found in the frame (`Content`),
//    reach across blank space to the nearest content, and trim wide blank margins.

import Dispatch
import Foundation

/// How a keyframe was cropped.
public enum CropKind: String, Codable, Sendable {
    /// One window (plus any ink outside it).
    case window
    /// Two or more windows.
    case windows
    /// Around the activity inside a window too big to crop to.
    case focus
    /// Around the activity, with no window to snap to.
    case activity
    /// No activity: the previous crop, the frontmost window or the screen.
    case fallback
    /// Not worth cropping.
    case full
}

/// One keyframe's crop, in target points, as `annotation.json` keeps it.
public struct KeyframeCrop: Codable, Sendable, Equatable {
    public var index: Int
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double
    public var kind: CropKind
    public var reason: String
    public var apps: [String]

    public init(index: Int, x: Double, y: Double, width: Double, height: Double, kind: CropKind, reason: String, apps: [String] = []) {
        self.index = index
        self.x = x
        self.y = y
        self.width = width
        self.height = height
        self.kind = kind
        self.reason = reason
        self.apps = apps
    }

    enum CodingKeys: String, CodingKey { case index, x, y, width, height, kind, reason, apps }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        index = try c.decode(Int.self, forKey: .index)
        x = try c.decode(Double.self, forKey: .x)
        y = try c.decode(Double.self, forKey: .y)
        width = try c.decode(Double.self, forKey: .width)
        height = try c.decode(Double.self, forKey: .height)
        kind = try c.decode(CropKind.self, forKey: .kind)
        reason = try c.decode(String.self, forKey: .reason)
        apps = try c.decodeIfPresent([String].self, forKey: .apps) ?? []
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(index, forKey: .index)
        try c.encode(x, forKey: .x)
        try c.encode(y, forKey: .y)
        try c.encode(width, forKey: .width)
        try c.encode(height, forKey: .height)
        try c.encode(kind, forKey: .kind)
        try c.encode(reason, forKey: .reason)
        if !apps.isEmpty { try c.encode(apps, forKey: .apps) }
    }

    /// The crop normalized to the target.
    public func rect(in frame: TargetFrame) -> Autocrop.Rect {
        let (w, h) = (max(frame.width, 1), max(frame.height, 1))
        return Autocrop.Rect(Float(x / w), Float(y / h), Float((x + width) / w), Float((y + height) / h))
    }
}

/// What the keyframes were cropped to, for `annotation.json` and the summary.
public struct AutocropInfo: Codable, Sendable, Equatable {
    /// What the keyframes were cropped to (app names, never window titles).
    public var label: String
    /// The uncropped keyframes' folder; empty: no duplicate full images are kept.
    public var fullFrames: String
    public var fullContactSheet: String
    /// One per keyframe, in keyframe order.
    public var crops: [KeyframeCrop]
    /// The regions each keyframe changed since the previous one (normalized `[x0, y0, x1, y1]`),
    /// kept because they are one of the crop's inputs.
    public var changes: [[Autocrop.Rect]]

    public init(label: String, fullFrames: String = "", fullContactSheet: String = "", crops: [KeyframeCrop], changes: [[Autocrop.Rect]] = []) {
        self.label = label
        self.fullFrames = fullFrames
        self.fullContactSheet = fullContactSheet
        self.crops = crops
        self.changes = changes
    }

    enum CodingKeys: String, CodingKey { case label, fullFrames, fullContactSheet, crops, changes }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        label = try c.decode(String.self, forKey: .label)
        fullFrames = try c.decodeIfPresent(String.self, forKey: .fullFrames) ?? ""
        fullContactSheet = try c.decodeIfPresent(String.self, forKey: .fullContactSheet) ?? ""
        crops = try c.decode([KeyframeCrop].self, forKey: .crops)
        changes = try c.decodeIfPresent([[Autocrop.Rect]].self, forKey: .changes) ?? []
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(label, forKey: .label)
        if !fullFrames.isEmpty { try c.encode(fullFrames, forKey: .fullFrames) }
        if !fullContactSheet.isEmpty { try c.encode(fullContactSheet, forKey: .fullContactSheet) }
        try c.encode(crops, forKey: .crops)
        if !changes.isEmpty { try c.encode(changes, forKey: .changes) }
    }
}

/// Auto-crop's types and functions (Hex's `autocrop` module).
public enum Autocrop {
    // MARK: Rectangles

    /// `[x0, y0, x1, y1]`, normalized to the target.
    public typealias Rect = SIMD4<Float>

    public static let full = Rect(0, 0, 1, 1)

    public static func area(_ r: Rect) -> Float { max(r[2] - r[0], 0) * max(r[3] - r[1], 0) }

    public static func union(_ a: Rect, _ b: Rect) -> Rect {
        Rect(min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3]))
    }

    public static func intersect(_ a: Rect, _ b: Rect) -> Rect {
        Rect(max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3]))
    }

    public static func iou(_ a: Rect, _ b: Rect) -> Float {
        let i = area(intersect(a, b))
        let u = area(a) + area(b) - i
        return u <= 0 ? 0 : i / u
    }

    public static func contains(_ outer: Rect, _ inner: Rect) -> Bool {
        let e: Float = 1e-4
        return inner[0] >= outer[0] - e && inner[1] >= outer[1] - e && inner[2] <= outer[2] + e && inner[3] <= outer[3] + e
    }

    static func clip01(_ r: Rect) -> Rect { intersect(r, full) }

    static func unionOpt(_ a: Rect?, _ b: Rect) -> Rect { a.map { union($0, b) } ?? b }

    /// Whether `inner`'s size fits inside `outer`'s, wherever it sits.
    static func fits(_ inner: Rect, _ outer: Rect) -> Bool {
        inner[2] - inner[0] <= outer[2] - outer[0] && inner[3] - inner[1] <= outer[3] - outer[1]
    }

    // MARK: Settings

    public enum Scope: String, Codable, Sendable {
        /// One crop for the whole annotation.
        case whole
        /// A crop per keyframe.
        case keyframe
        /// A crop per keyframe, then neighbours merged and zoom changes limited.
        case grouped
    }

    public enum Fallback: String, Codable, Sendable {
        /// The previous crop, else the frontmost window.
        case previous
        /// The frontmost window, else the previous crop.
        case frontmost
        case screen
    }

    /// Hex's tuning, with its defaults.
    public struct Settings: Codable, Sendable, Equatable {
        public var scope: Scope = .grouped
        /// Widens each keyframe's slice of the timeline (slices meet halfway between keyframes).
        public var reachMs: UInt64 = 0
        public var snap = true
        /// Share of the weighted activity the top one to `maxWindows` windows must hold.
        public var snapThreshold: Float = 0.8
        public var maxWindows = 2
        /// Each extra window in a union must hold at least this share.
        public var minShare: Float = 0.1
        /// Windows covering more of the screen than this aren't a crop; focus inside them.
        public var bigWindow: Float = 0.6
        /// Margin around the activity when focusing, as a fraction of the window (or screen).
        public var context: Float = 0.15
        /// Grow the crop to keep every deliberate input (ink, clicks, drags) of the slice.
        public var keepInput = true
        /// Pull the touched part of the menu bar or Dock into the crop.
        public var chrome = true
        /// Ignore agent apps' windows that cover most of the screen (overlays).
        public var ignoreOverlays = true
        /// Points around the crop.
        public var padding: Float = 0
        public var minW: Float = 320
        public var minH: Float = 200
        /// The crop covers at least `1 / maxZoom` of the screen along its longer side.
        public var maxZoom: Float = 4
        /// `free`, `auto` (nearest common ratio), `screen`, or `W:H`.
        public var aspect = "free"
        public var wStroke: Float = 1
        public var wClick: Float = 0.6
        public var wLaser: Float = 0.4
        public var wScroll: Float = 0.3
        /// Per second of dwell.
        public var wCursor: Float = 0.15
        public var wChange: Float = 0.1
        /// When there is deliberate input, the cursor and changes together weigh at most this
        /// much of it, so resting the cursor after drawing doesn't outvote the drawing.
        public var passiveCap: Float = 0.5
        /// Cursor samples count toward the crop's box only where the cursor rested this long (s).
        public var minDwell: Float = 0.15
        /// Points this close (pt) outside a window count for it.
        public var hitSlop: Float = 24
        /// Cursor samples farther than this (fraction of the screen diagonal) from every
        /// deliberate input are outliers.
        public var outlier: Float = 0.12
        public var mergeIou: Float = 0.6
        /// Max area ratio between neighbouring crops; the smaller grows. 6 or more is off.
        public var zoomStep: Float = 6
        public var fallback: Fallback = .previous
        /// Crops covering more of the screen than this aren't worth it: keep the full frame.
        public var fullAbove: Float = 0.85
        /// Move crop edges (around activity, not windows) into nearby empty space: at most this
        /// far outward (pt)...
        public var snapOut: Float = 120
        /// ...or this fraction of the crop's size, if more: enough to finish a column of text.
        public var snapOutFrac: Float = 0.6
        /// ...or this far inward, dropping a sliver of context.
        public var snapIn: Float = 60
        /// Then blank margins wider than this (pt) are trimmed, down to the minimum size.
        public var trim: Float = 24
        /// Regions that changed within this distance (pt) of a click, drag or scroll are part of
        /// the activity: the page it scrolled, the popover it opened.
        public var causeReach: Float = 40
        /// A region that changed since the previous keyframe, covers at least this much of the
        /// screen (but less than `bigWindow`) and lies more than `causeReach` from the input and
        /// the resting cursor is part of that keyframe's activity. 0 is off.
        public var ownChange: Float = 0.1
        /// When more than half of a crop around activity is blank rows on one side of it, grow
        /// that way to the nearest content within this many points, plus `contentExtra` of it.
        public var contentReach: Float = 360
        public var contentExtra: Float = 160

        public init() {}

        enum CodingKeys: String, CodingKey {
            case scope, reachMs, snap, snapThreshold, maxWindows, minShare, bigWindow, context, keepInput, chrome
            case ignoreOverlays, padding, minW, minH, maxZoom, aspect, wStroke, wClick, wLaser, wScroll, wCursor
            case wChange, passiveCap, minDwell, hitSlop, outlier, mergeIou, zoomStep, fallback, fullAbove, snapOut
            case snapOutFrac, snapIn, trim, causeReach, ownChange, contentReach, contentExtra
        }

        private enum AliasKeys: String, CodingKey { case keepInk }

        /// Missing settings take their defaults.
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            let d = Settings()
            func v<T: Decodable>(_ key: CodingKeys, _ fallback: T) throws -> T {
                try c.decodeIfPresent(T.self, forKey: key) ?? fallback
            }
            scope = try v(.scope, d.scope)
            reachMs = try v(.reachMs, d.reachMs)
            snap = try v(.snap, d.snap)
            snapThreshold = try v(.snapThreshold, d.snapThreshold)
            maxWindows = try v(.maxWindows, d.maxWindows)
            minShare = try v(.minShare, d.minShare)
            bigWindow = try v(.bigWindow, d.bigWindow)
            context = try v(.context, d.context)
            let alias = try decoder.container(keyedBy: AliasKeys.self)
            keepInput = try c.decodeIfPresent(Bool.self, forKey: .keepInput) ?? alias.decodeIfPresent(Bool.self, forKey: .keepInk) ?? d.keepInput
            chrome = try v(.chrome, d.chrome)
            ignoreOverlays = try v(.ignoreOverlays, d.ignoreOverlays)
            padding = try v(.padding, d.padding)
            minW = try v(.minW, d.minW)
            minH = try v(.minH, d.minH)
            maxZoom = try v(.maxZoom, d.maxZoom)
            aspect = try v(.aspect, d.aspect)
            wStroke = try v(.wStroke, d.wStroke)
            wClick = try v(.wClick, d.wClick)
            wLaser = try v(.wLaser, d.wLaser)
            wScroll = try v(.wScroll, d.wScroll)
            wCursor = try v(.wCursor, d.wCursor)
            wChange = try v(.wChange, d.wChange)
            passiveCap = try v(.passiveCap, d.passiveCap)
            minDwell = try v(.minDwell, d.minDwell)
            hitSlop = try v(.hitSlop, d.hitSlop)
            outlier = try v(.outlier, d.outlier)
            mergeIou = try v(.mergeIou, d.mergeIou)
            zoomStep = try v(.zoomStep, d.zoomStep)
            fallback = try v(.fallback, d.fallback)
            fullAbove = try v(.fullAbove, d.fullAbove)
            snapOut = try v(.snapOut, d.snapOut)
            snapOutFrac = try v(.snapOutFrac, d.snapOutFrac)
            snapIn = try v(.snapIn, d.snapIn)
            trim = try v(.trim, d.trim)
            causeReach = try v(.causeReach, d.causeReach)
            ownChange = try v(.ownChange, d.ownChange)
            contentReach = try v(.contentReach, d.contentReach)
            contentExtra = try v(.contentExtra, d.contentExtra)
        }

        /// From a configuration's JSON `"autocrop"` value: absent, `null` or `true` is the
        /// defaults, `false` is off, an object overrides some settings (a bad one is the defaults).
        public static func fromConfig(_ json: Data?) -> Settings? {
            guard let json else { return Settings() }
            if let on = try? JSONDecoder().decode(Bool.self, from: json) { return on ? Settings() : nil }
            let decoded: Settings?? = try? JSONDecoder().decode(Settings?.self, from: json)
            return (decoded ?? nil) ?? Settings()
        }
    }

    // MARK: Input

    public enum Kind: String, Codable, Sendable {
        case stroke, click, drag, laser, scroll, cursor, change

        /// Input someone made on purpose, as opposed to where the cursor rested or what changed.
        public var deliberate: Bool { self != .cursor && self != .change }
    }

    /// `(x, y, t)`.
    public struct Point: Sendable, Equatable {
        public var x: Float
        public var y: Float
        public var t: UInt64

        public init(_ x: Float, _ y: Float, _ t: UInt64) {
            self.x = x
            self.y = y
            self.t = t
        }
    }

    public struct Item: Sendable, Equatable {
        public var kind: Kind
        public var t0: UInt64
        public var t1: UInt64
        public var pts: [Point]
        /// Seconds the cursor rested here.
        public var dwell: Float
        /// Change regions, and grouped ink from `pinInk`, belong to one keyframe.
        public var keyframe: Int?

        public init(kind: Kind, t0: UInt64, t1: UInt64, pts: [Point], dwell: Float = 0, keyframe: Int? = nil) {
            self.kind = kind
            self.t0 = t0
            self.t1 = t1
            self.pts = pts
            self.dwell = dwell
            self.keyframe = keyframe
        }
    }

    public struct Win: Sendable, Equatable {
        public var id: UInt32
        public var app: String
        public var rect: Rect
        public var layer: Int32
        public var regular: Bool
        public var frontmost: Bool

        public init(id: UInt32, app: String, rect: Rect, layer: Int32, regular: Bool, frontmost: Bool) {
            self.id = id
            self.app = app
            self.rect = rect
            self.layer = layer
            self.regular = regular
            self.frontmost = frontmost
        }

        /// The menu bar or the Dock.
        public var chrome: Bool { isMenuBar(owner: app, layer: layer) || (layer == 20 && app == "Dock") }

        public var label: String {
            switch (chrome, layer) {
            case (true, 24): "Menu bar"
            case (true, _): "Dock"
            default: app
            }
        }
    }

    public struct Snapshot: Sendable, Equatable {
        public var t: UInt64
        public var windows: [Win]

        public init(t: UInt64, windows: [Win]) {
            self.t = t
            self.windows = windows
        }
    }

    /// Everything the algorithm looks at, normalized to the target.
    public struct Input: Sendable {
        /// The target's size in points.
        public var screen: SIMD2<Float> = SIMD2(0, 0)
        public var duration: UInt64 = 0
        public var keyframes: [UInt64] = []
        public var items: [Item] = []
        public var snapshots: [Snapshot] = []
        /// Where each keyframe's screen has something on it, for snapping edges.
        public var content: [Content?] = []

        public init(screen: SIMD2<Float> = SIMD2(0, 0)) {
            self.screen = screen
        }

        /// `changes[i]` are the regions keyframe `i` changed since keyframe `i - 1`.
        public init(
            frame: TargetFrame,
            duration: UInt64,
            keyframes: [UInt64],
            strokes: [Stroke],
            events: [InteractionEvent],
            windows: [WindowSnapshot],
            cursor: [CursorSample],
            changes: [[Rect]]
        ) {
            let (fw, fh) = (Float(max(frame.width, 1)), Float(max(frame.height, 1)))
            let (lw, lh) = frame.logicalSize
            var items: [Item] = []
            for s in strokes {
                let pts = s.timedPoints.map { Point($0.x, $0.y, $0.tMs) }
                if pts.isEmpty { continue }
                // Sondine has no laser: every stroke is ink.
                items.append(Item(kind: .stroke, t0: s.t0, t1: s.t1, pts: subsample(pts, 48)))
            }
            for e in events {
                switch e {
                case let .click(t, x, y, _):
                    items.append(Item(kind: .click, t0: t, t1: t, pts: [Point(x, y, t)]))
                case let .drag(t, t1, x0, y0, x1, y1):
                    items.append(Item(kind: .drag, t0: t, t1: t1, pts: subsample([Point(x0, y0, t), Point(x1, y1, t1)], 16)))
                case let .scroll(t, x, y, _, _):
                    items.append(Item(kind: .scroll, t0: t, t1: t, pts: [Point(x, y, t)]))
                }
            }
            for (i, c) in cursor.enumerated() {
                let next = i + 1 < cursor.count ? cursor[i + 1].t : max(duration, c.t)
                let rested = next >= c.t ? min(next - c.t, 4_000) : 0
                items.append(Item(kind: .cursor, t0: c.t, t1: next, pts: [Point(c.x, c.y, c.t)], dwell: Float(rested) / 1_000))
            }
            for (k, regions) in changes.enumerated() where k < keyframes.count {
                let t = keyframes[k]
                for b in regions {
                    items.append(Item(
                        kind: .change,
                        t0: t,
                        t1: t,
                        pts: [Point(b[0], b[1], t), Point(b[2], b[1], t), Point(b[0], b[3], t), Point(b[2], b[3], t), Point((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, t)],
                        dwell: area(b).squareRoot(),
                        keyframe: k
                    ))
                }
            }
            snapshots = windows.map { s in
                Snapshot(t: s.t, windows: s.windows.map { w in
                    let (x, y, ww, wh) = (Float(w.bounds[0]), Float(w.bounds[1]), Float(w.bounds[2]), Float(w.bounds[3]))
                    return Win(id: w.id, app: w.app, rect: Rect(x / fw, y / fh, (x + ww) / fw, (y + wh) / fh), layer: w.layer, regular: w.regular, frontmost: w.frontmost)
                })
            }
            screen = SIMD2(Float(lw), Float(lh))
            self.duration = duration
            self.keyframes = keyframes
            self.items = items
        }

        /// Gives the ink of every mark grouped into a keyframe to that keyframe's crop alone,
        /// however long before it was drawn. `strokes` are the ones passed to `init`.
        public mutating func pinInk(keyframes: [Keyframe], strokes: [Stroke], marks: [Mark]) {
            // `init` adds an item for each stroke with points, first and in order.
            var next = 0
            let itemOf: [Int?] = strokes.map { s in
                guard s.pts.count >= 3 else { return nil }
                next += 1
                return next - 1
            }
            for (k, keyframe) in keyframes.enumerated() {
                for mark in marks where mark.frame == keyframe.file {
                    for i in mark.strokes where i >= 0 && i < itemOf.count {
                        if let item = itemOf[i], item < items.count, items[item].kind == .stroke {
                            items[item].keyframe = k
                        }
                    }
                }
            }
        }

        /// The windows of the latest snapshot at or before `t`. None before the first snapshot:
        /// the window log starts after the film, and a later layout may not match the frame.
        func windowsAt(_ t: UInt64, _ s: Settings) -> [Win] {
            var lo = 0, hi = snapshots.count
            while lo < hi {
                let mid = (lo + hi) / 2
                if snapshots[mid].t <= t { lo = mid + 1 } else { hi = mid }
            }
            guard lo > 0 else { return [] }
            return snapshots[lo - 1].windows.filter { w in
                !(s.ignoreOverlays && !w.regular && w.layer == 0 && area(clip01(w.rect)) > 0.85)
            }
        }
    }

    /// Which 3 pt cells of a frame have edges in them (text, borders, icons), as an integral image.
    public struct Content: Sendable {
        public static let cellPt: Float = 3
        public let cols: Int
        public let rows: Int
        let sum: [UInt32]

        public init(frame: RgbaFrame, screen: SIMD2<Float>) {
            let cols = max(usize((screen[0] / Self.cellPt).rounded()), 1)
            let rows = max(usize((screen[1] / Self.cellPt).rounded()), 1)
            self.cols = cols
            self.rows = rows
            let w = max(frame.width, 0)
            // Only the rows the buffer actually holds.
            let h = min(max(frame.height, 0), frame.rgba.count / max(w * 4, 1))
            var sum = [UInt32](repeating: 0, count: (cols + 1) * (rows + 1))
            guard w >= 2, h >= 2 else {
                self.sum = sum
                return
            }
            frame.rgba.withUnsafeBufferPointer { rgba in
                // Neighbour reads past the last column or row stay on it.
                func luma(_ x: Int, _ y: Int) -> Int {
                    let i = (min(y, h - 1) * w + min(x, w - 1)) * 4
                    return (Int(rgba[i]) * 3 + Int(rgba[i + 1]) * 6 + Int(rgba[i + 2])) / 10
                }
                let step = max((w / cols) / 3, 1)
                for r in 0 ..< rows {
                    let (y0, y1) = (r * h / rows, min((r + 1) * h / rows, h - 1))
                    var rowAcc: UInt32 = 0
                    for c in 0 ..< cols {
                        let (x0, x1) = (c * w / cols, min((c + 1) * w / cols, w - 1))
                        var busy = false
                        cell: for y in stride(from: y0, to: max(y1, y0 + 1), by: step) {
                            for x in stride(from: x0, to: max(x1, x0 + 1), by: step) {
                                let l = luma(x, y)
                                if abs(l - luma(x + 1, y)) >= 28 || abs(l - luma(x, y + 1)) >= 28 {
                                    busy = true
                                    break cell
                                }
                            }
                        }
                        if busy { rowAcc += 1 }
                        sum[(r + 1) * (cols + 1) + c + 1] = sum[r * (cols + 1) + c + 1] + rowAcc
                    }
                }
            }
            self.sum = sum
        }

        /// Busy cells in columns `c0..<c1` and rows `r0..<r1`.
        public func count(_ c0: Int, _ r0: Int, _ c1: Int, _ r1: Int) -> UInt32 {
            let (c1, r1) = (min(c1, cols), min(r1, rows))
            guard c0 >= 0, r0 >= 0, c0 < c1, r0 < r1 else { return 0 }
            func at(_ c: Int, _ r: Int) -> UInt32 { sum[r * (cols + 1) + c] }
            return at(c1, r1) &+ at(c0, r0) &- at(c0, r1) &- at(c1, r0)
        }
    }

    // MARK: Crops

    public struct Share: Sendable, Equatable {
        public var id: UInt32
        public var app: String
        public var share: Float
    }

    public struct Crop: Sendable, Equatable {
        public var rect: Rect
        public var kind: CropKind
        /// Why, for people (no window titles).
        public var reason: String
        /// The apps the crop is about.
        public var apps: [String]
        /// The activity (and snapped windows) before padding and shaping.
        public var core: Rect?
        /// The activity itself: deliberate input, where the cursor rested, what a click changed.
        public var need: Rect?
        /// The window a Focus crop sits in: its edges may grow up to here to finish lines of text.
        public var within: Rect?
        public var slice: SIMD2<UInt64>
        public var shares: [Share]
        /// Snapped window ids.
        public var snapped: [UInt32]
        /// Cursor samples dropped as outliers.
        public var outliers: [SIMD2<Float>]
        /// Items (by index into `Input.items`) that counted.
        public var used: [Int]
        public var merged: Int
        public var grown: Bool
    }

    static func weight(_ item: Item, _ s: Settings) -> Float {
        switch item.kind {
        case .stroke: s.wStroke
        case .click, .drag: s.wClick
        case .laser: s.wLaser
        case .scroll: s.wScroll
        case .cursor: s.wCursor * item.dwell
        case .change: s.wChange * min(max(item.dwell * 3, 0.2), 1)
        }
    }

    struct Pt {
        var x: Float
        var y: Float
        var t: UInt64
        var w: Float
        var dwell: Float
        var kind: Kind
        var item: Int
        var outlier: Bool
    }

    static func bbox<S: Sequence>(_ pts: S) -> Rect? where S.Element == SIMD2<Float> {
        pts.reduce(nil) { r, p in unionOpt(r, Rect(p.x, p.y, p.x, p.y)) }
    }

    static func wmedian(_ pts: [Pt], _ key: (Pt) -> Float) -> Float {
        let v = pts.map { (key($0), $0.w) }.sorted { $0.0 < $1.0 }
        let half = v.reduce(0) { $0 + $1.1 } / 2
        var acc: Float = 0
        for (value, w) in v {
            acc += w
            if acc >= half { return value }
        }
        return v.last?.0 ?? 0.5
    }

    struct Ctx {
        let input: Input
        let s: Settings
        let sw: Float
        let sh: Float

        init(input: Input, s: Settings, sw: Float, sh: Float) {
            self.input = input
            self.s = s
            self.sw = sw
            self.sh = sh
        }

        func slice(_ k: Int?) -> SIMD2<UInt64> {
            let kfs = input.keyframes
            guard let k else { return SIMD2(0, input.duration) }
            let t = kfs[k]
            let a = k == 0 ? 0 : (kfs[k - 1] + t) / 2
            let b = k + 1 == kfs.count ? max(input.duration, t) : (t + kfs[k + 1]) / 2
            return SIMD2(a >= s.reachMs ? a - s.reachMs : 0, b + s.reachMs)
        }

        func pad(_ r: Rect, _ pt: Float) -> Rect {
            let (px, py) = (pt / sw, pt / sh)
            return Rect(r[0] - px, r[1] - py, r[2] + px, r[3] + py)
        }

        /// `core` grown by `context` of `within`'s size (the geometric mean of its sides, in points).
        func margin(_ core: Rect, _ within: Rect) -> Rect {
            let pt = s.context * (((within[2] - within[0]) * sw) * ((within[3] - within[1]) * sh)).squareRoot()
            return pad(core, pt)
        }

        func aspect(_ w: Float, _ h: Float) -> Float? {
            switch s.aspect {
            case "free", "": return nil
            case "screen": return sw / sh
            case "auto":
                let cur = w / h
                let ratios: [Float] = [16.0 / 9.0, 1.6, 1.5, 4.0 / 3.0, 1.0, 0.75, 2.0 / 3.0, 9.0 / 16.0]
                return ratios.min { abs(log($0 / cur)) < abs(log($1 / cur)) }
            default:
                let parts = s.aspect.split(separator: ":", maxSplits: 1)
                guard parts.count == 2,
                      let a = Float(parts[0].trimmingCharacters(in: .whitespaces)),
                      let b = Float(parts[1].trimmingCharacters(in: .whitespaces))
                else { return nil }
                return a / b
            }
        }

        /// Minimum size, maximum zoom and aspect (only ever growing), then kept on screen and,
        /// when it fits, inside `within`.
        func shapeIn(_ r: Rect, _ within: Rect) -> Rect {
            let (cx, cy) = ((r[0] + r[2]) / 2, (r[1] + r[3]) / 2)
            var w = max(r[2] - r[0], 1e-4) * sw
            var h = max(r[3] - r[1], 1e-4) * sh
            w = max(w, min(s.minW, sw))
            h = max(h, min(s.minH, sh))
            let need = 1 / max(s.maxZoom, 1)
            let cover = max(w / sw, h / sh)
            if cover < need {
                w *= need / cover
                h *= need / cover
            }
            if let ratio = aspect(w, h) {
                if w / h < ratio { w = h * ratio } else { h = w / ratio }
            }
            let (nw, nh) = (min(w / sw, 1), min(h / sh, 1))
            func keep(_ c: Float, _ half: Float, _ lo: Float, _ hi: Float) -> Float {
                let (lo, hi) = hi - lo >= 2 * half ? (lo, hi) : (0, 1)
                // Not a clamp: rounding can leave the bounds a hair out of order.
                return min(max(c, lo + half), hi - half)
            }
            let x = keep(cx, nw / 2, max(within[0], 0), min(within[2], 1))
            let y = keep(cy, nh / 2, max(within[1], 0), min(within[3], 1))
            return Rect(x - nw / 2, y - nh / 2, x + nw / 2, y + nh / 2)
        }

        func shape(_ r: Rect) -> Rect { shapeIn(r, full) }

        func finishIn(_ r: Rect, _ within: Rect) -> Rect {
            let r = shapeIn(pad(r, s.padding), within)
            return area(r) >= s.fullAbove ? full : r
        }

        func finish(_ r: Rect) -> Rect { finishIn(r, full) }

        func reachContent(_ r: Rect, _ content: Content, _ keep: Rect) -> Rect? {
            guard s.contentReach > 0 else { return nil }
            let (cols, rows) = (Float(content.cols), Float(content.rows))
            let c0 = usize(max((r[0] * cols).rounded(.down), 0))
            let c1 = usize((r[2] * cols).rounded(.up))
            let r0 = usize(max((r[1] * rows).rounded(.down), 0))
            let r1 = min(usize((r[3] * rows).rounded(.up)), content.rows)
            let tol = UInt32(max(c1 - c0, 0) / 60)
            func empty(_ row: Int) -> Bool { content.count(c0, row, c1, row + 1) <= tol }
            var best = (0, 0)
            var run = 0
            if r0 < r1 {
                for row in r0 ..< r1 {
                    run = empty(row) ? run + 1 : 0
                    if run > best.1 - best.0 { best = (row + 1 - run, row + 1) }
                }
            }
            if (best.1 - best.0) * 2 < max(r1 - r0, 0) { return nil }
            let reach = usize(s.contentReach / Content.cellPt)
            let extra = s.contentExtra / Content.cellPt
            let (k0, k1) = (usize(keep[1] * rows), usize((keep[3] * rows).rounded(.up)))
            if best.1 <= k0 + 1 {
                // Blank above the activity: reach up.
                guard let found = (max(r0 - reach, 0) ..< max(r0, 0)).reversed().first(where: { !empty($0) }) else { return nil }
                let top = max(Float(found) - extra, 0) / rows
                return Rect(r[0], top, r[2], r[3])
            } else if best.0 + 1 >= k1 {
                let upper = min(r1 + reach, content.rows)
                guard r1 < upper, let found = (r1 ..< upper).first(where: { !empty($0) }) else { return nil }
                let bottom = min(Float(found) + 1 + extra, rows) / rows
                return Rect(r[0], r[1], r[2], bottom)
            }
            return nil
        }

        /// Widens `r` so its left and right edges don't cut through lines of text: each line that
        /// crosses an edge is followed to its end (a 12 pt gap), and the edge moves past the
        /// furthest end, at most as far as `snap` reaches and never out of `within`. Runs longer
        /// than that are rules, borders or wrapped-off text, not lines to finish.
        func finishLines(_ r: Rect, _ content: Content, _ within: Rect) -> Rect {
            let cell = Content.cellPt
            let (cols, rows) = (content.cols, content.rows)
            let reach = i64((max(s.snapOut, s.snapOutFrac * (r[2] - r[0]) * sw) / cell).rounded())
            let gap = i64((12 / cell).rounded())
            guard reach > 0 else { return r }
            func busy(_ c: Int, _ row: Int) -> Bool {
                (0 ..< cols).contains(c) && row >= 0 && content.count(c, row, c + 1, row + 1) > 0
            }
            var c0 = i64((r[0] * Float(cols)).rounded(.down))
            var c1 = i64((r[2] * Float(cols)).rounded(.up))
            let r0 = max(i64((r[1] * Float(rows)).rounded(.down)), 0)
            let r1 = min(i64((r[3] * Float(rows)).rounded(.up)), rows)
            let w0 = max(i64((max(within[0], 0) * Float(cols)).rounded(.down)), 0)
            let w1 = min(i64((min(within[2], 1) * Float(cols)).rounded(.up)), cols)
            // Where the line on `row` that crosses boundary `edge` ends going `dir`, if it does
            // within `limit`. `nil` when nothing crosses there; `.some(nil)` when it runs on.
            func lineEnd(_ row: Int, _ edge: Int, _ dir: Int, _ limit: Int) -> Int?? {
                // Cells just inside and just outside the boundary.
                let outside = dir > 0 ? edge : edge - 1
                let inside = outside - dir
                func near(_ from: Int, _ step: Int) -> Bool { (0 ..< gap).contains { busy(from + step * $0, row) } }
                guard near(inside, -dir), near(outside, dir) else { return nil }
                var (c, last, blank) = (outside, inside, 0)
                while blank < gap {
                    if (c - limit) * dir > 0 || !(0 ..< cols).contains(c) { return .some(nil) }
                    if busy(c, row) {
                        last = c
                        blank = 0
                    } else {
                        blank += 1
                    }
                    c += dir
                }
                // Ending right at the window's edge is a border, not the end of a line.
                return .some((limit - last) * dir >= 2 * gap ? last : nil)
            }
            var right = c1
            var left = c0
            if r0 < r1 {
                for row in r0 ..< r1 {
                    if case let .some(.some(end)) = lineEnd(row, c1, 1, min(c1 + reach, w1) - 1) {
                        right = max(right, end + 1 + gap)
                    }
                    if case let .some(.some(start)) = lineEnd(row, c0, -1, max(c0 - reach, w0)) {
                        left = min(left, start - gap)
                    }
                }
            }
            c1 = min(right, w1)
            c0 = max(left, w0)
            return clip01(Rect(Float(c0) / Float(cols), r[1], Float(c1) / Float(cols), r[3]))
        }

        /// Moves each edge of `r` to the nearest stretch of empty screen (a column gap of 12 pt,
        /// or any empty row) within `snapOut` outward or `snapIn` inward, never into `keep`.
        func snap(_ r: Rect, _ content: Content, _ keep: Rect) -> Rect {
            let (cols, rows) = (Float(content.cols), Float(content.rows))
            let cell = Content.cellPt
            func reach(_ size: Float) -> Int { i64((max(s.snapOut, s.snapOutFrac * size) / cell).rounded()) }
            let (outX, outY) = (reach((r[2] - r[0]) * sw), reach((r[3] - r[1]) * sh))
            let inn = i64((s.snapIn / cell).rounded())
            if outX <= 0, inn <= 0 { return r }
            // One edge: `pos` is the edge's cell boundary, `empty(i)` whether line `i` (the cells
            // between boundaries i and i + 1) is empty, `dir` -1 for a low edge, +1 for a high one.
            func snapEdge(_ pos: Int, _ limit: Int, _ n: Int, _ gap: Int, _ dir: Int, _ out: Int, _ empty: (Int) -> Bool) -> Int {
                func clean(_ b: Int) -> Bool {
                    // The `gap` lines just inside boundary b are empty, so nothing straddles it
                    // and the crop keeps a little white space at that edge.
                    (0 ..< max(gap, 0)).allSatisfy { k in
                        let line = dir < 0 ? b + k : b - 1 - k
                        return line < 0 || line >= n || empty(line)
                    }
                }
                if clean(pos) { return pos }
                let most = max(out, inn)
                guard most >= 1 else { return pos }
                for d in 1 ... most {
                    let o = pos + dir * d
                    if d <= out, (0 ... n).contains(o), clean(o) { return o }
                    let i = pos - dir * d
                    let insideKeep = dir < 0 ? i > limit : i < limit
                    if d <= inn, !insideKeep, (0 ... n).contains(i), clean(i) { return i }
                }
                return pos
            }
            var c0 = i64((r[0] * cols).rounded(.down))
            var c1 = i64((r[2] * cols).rounded(.up))
            var r0 = i64((r[1] * rows).rounded(.down))
            var r1 = i64((r[3] * rows).rounded(.up))
            let k = [
                i64((keep[0] * cols).rounded(.down)),
                i64((keep[1] * rows).rounded(.down)),
                i64((keep[2] * cols).rounded(.up)),
                i64((keep[3] * rows).rounded(.up)),
            ]
            // A line is empty when at most a tenth of it is busy: rules and borders that cross
            // the whole crop don't make a gutter look full.
            func tol(_ span: Int) -> UInt32 { UInt32(max(span / 10, 0)) }
            do {
                let (rr0, rr1) = (max(r0, 0), max(r1, 0))
                let colEmpty = { (c: Int) in content.count(c, rr0, c + 1, rr1) <= tol(r1 - r0) }
                let n = content.cols
                let gapCols = i64((12 / cell).rounded())
                c0 = snapEdge(c0, k[0], n, gapCols, -1, outX, colEmpty)
                c1 = snapEdge(c1, k[2], n, gapCols, 1, outX, colEmpty)
            }
            do {
                let (cc0, cc1) = (max(c0, 0), max(c1, 0))
                let rowEmpty = { (row: Int) in content.count(cc0, row, cc1, row + 1) <= tol(c1 - c0) }
                let n = content.rows
                r0 = snapEdge(r0, k[1], n, 1, -1, outY, rowEmpty)
                r1 = snapEdge(r1, k[3], n, 1, 1, outY, rowEmpty)
            }
            // Trim blank margins, a line at a time from the wider side, keeping `trim` of white.
            let margin = i64((s.trim / cell).rounded())
            if s.trim > 0 {
                let minC = i64((max(s.minW, sw / max(s.maxZoom, 1)) / cell).rounded())
                let minR = i64((s.minH / cell).rounded())
                func few(_ span: Int) -> UInt32 { UInt32(max(span / 30, 0)) }
                func blank(_ from: Int, _ step: Int, _ limit: Int, _ empty: (Int) -> Bool) -> Int {
                    var n = 0
                    while (from + step * n - limit) * step < 0, empty(from + step * n) { n += 1 }
                    return n
                }
                do {
                    let (rr0, rr1) = (max(r0, 0), max(r1, 0))
                    let colEmpty = { (c: Int) in content.count(max(c, 0), rr0, max(c, 0) + 1, rr1) <= few(r1 - r0) }
                    let left = blank(c0, 1, k[0], colEmpty)
                    let right = blank(c1 - 1, -1, k[2] - 1, colEmpty)
                    let spare = max(c1 - c0 - minC, 0)
                    let cutL = min(max(left - margin, 0), spare)
                    let cutR = min(max(right - margin, 0), max(spare - cutL, 0))
                    c0 += cutL
                    c1 -= cutR
                }
                do {
                    let (cc0, cc1) = (max(c0, 0), max(c1, 0))
                    let rowEmpty = { (row: Int) in content.count(cc0, max(row, 0), cc1, max(row, 0) + 1) <= few(c1 - c0) }
                    let top = blank(r0, 1, k[1], rowEmpty)
                    let bottom = blank(r1 - 1, -1, k[3] - 1, rowEmpty)
                    let spare = max(r1 - r0 - minR, 0)
                    let cutT = min(max(top - margin, 0), spare)
                    let cutB = min(max(bottom - margin, 0), max(spare - cutT, 0))
                    r0 += cutT
                    r1 -= cutB
                }
            }
            return clip01(Rect(Float(c0) / cols, Float(r0) / rows, Float(c1) / cols, Float(r1) / rows))
        }

        func frontmost(_ t: UInt64) -> Win? {
            let normal = input.windowsAt(t, s).filter { !$0.chrome }
            return normal.first { $0.frontmost } ?? normal.first { $0.regular }
        }

        /// The crop for keyframe `k` (or the whole annotation), before grouping. `nil` when the
        /// slice has no activity.
        func crop(_ k: Int?) -> Crop? {
            let slice = self.slice(k)
            let tKf = k.map { input.keyframes[$0] } ?? input.duration / 2
            var pts: [Pt] = []
            for (i, item) in input.items.enumerated() {
                let inSlice = item.t1 >= slice[0] && item.t0 <= slice[1]
                if item.kind == .stroke, item.keyframe != nil {
                    // A grouped mark's ink belongs to its keyframe alone, whenever it was drawn.
                    if k != nil, item.keyframe != k { continue }
                } else if item.kind == .change, item.keyframe != nil, k != nil, item.keyframe != k {
                    continue
                } else if !inSlice {
                    continue
                }
                let w = weight(item, s)
                if w <= 0 || item.pts.isEmpty { continue }
                let each = w / Float(item.pts.count)
                pts.append(contentsOf: item.pts.map { Pt(x: $0.x, y: $0.y, t: $0.t, w: each, dwell: item.dwell, kind: item.kind, item: i, outlier: false) })
            }
            let anchors = subsample(pts.filter(\.kind.deliberate), 300)
            let diag = (sw * sw + sh * sh).squareRoot()
            func dist(_ a: Pt, _ x: Float, _ y: Float) -> Float {
                let (dx, dy) = ((a.x - x) * sw, (a.y - y) * sh)
                return (dx * dx + dy * dy).squareRoot() / diag
            }
            var center: (Float, Float)?
            if anchors.isEmpty {
                let cur = pts.filter { $0.kind == .cursor }
                if !cur.isEmpty { center = (wmedian(cur, \.x), wmedian(cur, \.y)) }
            }
            for i in pts.indices where pts[i].kind == .cursor {
                let d: Float = if anchors.isEmpty {
                    center.map { dist(pts[i], $0.0, $0.1) } ?? 0
                } else {
                    anchors.reduce(Float.greatestFiniteMagnitude) { min($0, dist(pts[i], $1.x, $1.y)) }
                }
                pts[i].outlier = d > s.outlier
            }
            let outliers = pts.filter(\.outlier).map { SIMD2($0.x, $0.y) }
            let deliberate = pts.filter(\.kind.deliberate).reduce(Float(0)) { $0 + $1.w }
            let passive = pts.filter { !$0.kind.deliberate && !$0.outlier }.reduce(Float(0)) { $0 + $1.w }
            if deliberate > 0, passive > s.passiveCap * deliberate {
                let f = s.passiveCap * deliberate / passive
                for i in pts.indices where !pts[i].kind.deliberate { pts[i].w *= f }
            }
            let (slopX, slopY) = (s.hitSlop / sw, s.hitSlop / sh)

            let atKf = input.windowsAt(tKf, s)
            var shares: [UInt32: (Float, Win)] = [:]
            var chromeHits: [(win: Win, hits: [SIMD2<Float>])] = []
            var kept: [Pt] = []
            var panels: Rect?
            var total: Float = 0
            for p in pts where !p.outlier {
                let wins = input.windowsAt(p.t, s)
                func inside(_ w: Win, _ mx: Float, _ my: Float) -> Bool {
                    p.x >= w.rect[0] - mx && p.x <= w.rect[2] + mx && p.y >= w.rect[1] - my && p.y <= w.rect[3] + my
                }
                let hit = wins.first { inside($0, 0, 0) } ?? wins.first { !$0.chrome && inside($0, slopX, slopY) }
                if let hit, hit.chrome {
                    guard s.chrome, p.kind.deliberate else { continue }
                    if let i = chromeHits.firstIndex(where: { $0.win.id == hit.id }) {
                        chromeHits[i].hits.append(SIMD2(p.x, p.y))
                    } else {
                        chromeHits.append((hit, [SIMD2(p.x, p.y)]))
                    }
                    total += p.w
                    // The menu bar is the frontmost app's: it counts for that app's window.
                    if hit.layer == 24, let front = wins.first(where: { $0.frontmost && !$0.chrome }) {
                        let now = atKf.first { $0.id == front.id } ?? front
                        shares[front.id, default: (0, now)].0 += p.w
                    }
                } else if let hit {
                    total += p.w
                    kept.append(p)
                    // A menu or panel belongs to its app's window: it counts for that window,
                    // and the crop grows to show it.
                    let owner = hit.layer != 0 ? wins.first { $0.layer == 0 && $0.app == hit.app } : nil
                    let w: Win
                    if let owner {
                        if p.kind.deliberate || p.dwell >= s.minDwell { panels = unionOpt(panels, clip01(hit.rect)) }
                        w = owner
                    } else {
                        w = hit
                    }
                    let now = atKf.first { $0.id == w.id } ?? w
                    shares[w.id, default: (0, now)].0 += p.w
                } else {
                    total += p.w
                    kept.append(p)
                }
            }
            guard total > 0 else { return nil }
            let ranked = shares.values.sorted { $0.0 != $1.0 ? $0.0 > $1.0 : $0.1.id < $1.1.id }
            let shareList = ranked.map { Share(id: $0.1.id, app: $0.1.app, share: $0.0 / total) }
            var usedSet = Set(kept.map(\.item))
            for p in pts where !p.outlier && chromeHits.contains(where: { $0.hits.contains(SIMD2(p.x, p.y)) }) {
                usedSet.insert(p.item)
            }
            let used = usedSet.sorted()
            // The box: deliberate input and where the cursor rested, plus what changed near input
            // or a panel-sized change far from both; all of what changed only when there is
            // nothing else.
            let ink = bbox(kept.filter(\.kind.deliberate).map { SIMD2($0.x, $0.y) })
            var rested = bbox(kept.filter { $0.kind.deliberate || ($0.kind == .cursor && $0.dwell >= s.minDwell) }.map { SIMD2($0.x, $0.y) })
            // Changes near a click, drag or scroll are what it did: the scrolled page, a popover.
            let pokes = pts.filter { $0.kind == .click || $0.kind == .drag || $0.kind == .scroll }.map { SIMD2($0.x, $0.y) }
            let (rx, ry) = (s.causeReach / sw, s.causeReach / sh)
            let caused = input.items
                .filter { $0.kind == .change && (k == nil || $0.keyframe == k) && $0.t0 >= slice[0] && $0.t0 <= slice[1] }
                .compactMap { bbox($0.pts.map { SIMD2($0.x, $0.y) }) }
                .filter { b in s.causeReach > 0 && pokes.contains { $0.x >= b[0] - rx && $0.x <= b[2] + rx && $0.y >= b[1] - ry && $0.y <= b[3] + ry } }
                .reduce(nil as Rect?) { unionOpt($0, $1) }
            rested = switch (rested, caused) {
            case let (a?, b?): union(a, b)
            case let (a, b): a ?? b
            }
            // A panel-sized change of this keyframe well away from the input and the resting
            // cursor is what the keyframe shows. Window-sized repaints and small changes stay out.
            let own: Rect? = rested.flatMap { r in
                let near = Rect(r[0] - rx, r[1] - ry, r[2] + rx, r[3] + ry)
                return input.items
                    .filter { $0.kind == .change && k != nil && $0.keyframe == k }
                    .compactMap { bbox($0.pts.map { SIMD2($0.x, $0.y) }) }
                    .filter { b in s.ownChange > 0 && area(b) >= s.ownChange && area(b) < s.bigWindow && area(intersect(b, near)) <= 0 }
                    .reduce(nil as Rect?) { unionOpt($0, $1) }
            }
            rested = rested.map { r in own.map { union(r, $0) } ?? r }
            let activity = rested ?? bbox(kept.map { SIMD2($0.x, $0.y) })

            var snapped: [Win] = []
            var cum: Float = 0
            if s.snap {
                for (n, entry) in ranked.prefix(max(s.maxWindows, 1)).enumerated() {
                    if n > 0, entry.0 / total < s.minShare { break }
                    cum += entry.0 / total
                    if cum >= s.snapThreshold {
                        snapped = ranked[0 ... n].map { $0.1 }
                        break
                    }
                }
            }
            func apps(_ wins: [Win]) -> [String] {
                var v: [String] = []
                for w in wins where !v.contains(w.app) { v.append(w.app) }
                return v
            }
            let pct = usize((cum * 100).rounded())
            var within = full
            var rect: Rect
            var kind: CropKind
            var reason: String
            let cropApps: [String]
            if !snapped.isEmpty {
                let u = snapped.reduce(nil as Rect?) { unionOpt($0, clip01($1.rect)) } ?? full
                if area(u) <= s.bigWindow {
                    kind = snapped.count == 1 ? .window : .windows
                    reason = snapped.count == 1
                        ? "\(snapped[0].app) (\(pct)% of the activity)"
                        : "\(snapped.count) windows: \(apps(snapped).joined(separator: " + ")) (\(pct)% of the activity)"
                    rect = u
                } else {
                    // The window is most of the screen: look at the activity inside it.
                    let core = activity ?? u
                    // A margin that fits keeps its size: `shapeIn` slides it inside the window.
                    let r = margin(core, u)
                    rect = contains(u, core) && fits(r, u) ? r : intersect(r, u)
                    within = u
                    kind = .focus
                    reason = "around the activity in \(apps(snapped).joined(separator: " + "))"
                }
                cropApps = apps(snapped)
            } else {
                let core = activity ?? ink ?? full
                rect = margin(core, full)
                kind = .activity
                reason = "around the activity"
                cropApps = apps(ranked.prefix(2).map { $0.1 })
            }
            if s.keepInput, let ink, !contains(rect, ink) {
                rect = union(rect, ink)
                reason += " + input outside it"
            }
            if let panels, !contains(rect, panels) {
                rect = union(rect, panels)
                reason += " + its menu"
            }
            if let own, !contains(rect, own) {
                rect = union(rect, own)
                reason += " + what changed on screen"
            }
            if let own {
                // A Focus crop may not shrink back into its window past the panel.
                within = union(within, own)
            }
            for (win, hits) in chromeHits {
                let r = clip01(win.rect)
                guard let b = bbox(hits) else { continue }
                let horizontal = (r[2] - r[0]) * sw >= (r[3] - r[1]) * sh
                let cr = horizontal
                    ? Rect(b[0] - 40 / sw, r[1], b[2] + 40 / sw, r[3])
                    : Rect(r[0], b[1] - 40 / sh, r[2], b[3] + 40 / sh)
                rect = union(rect, cr)
                reason += " + \(win.label.lowercased())"
            }
            let core = rect
            rect = finishIn(rect, within)
            if rect == full { kind = .full }
            return Crop(
                rect: rect,
                kind: kind,
                reason: reason,
                apps: cropApps,
                core: core,
                need: activity,
                within: kind == .focus ? within : nil,
                slice: slice,
                shares: shareList,
                snapped: snapped.map(\.id),
                outliers: outliers,
                used: used,
                merged: 0,
                grown: false
            )
        }

        func fallback(_ t: UInt64, _ slice: SIMD2<UInt64>, _ previous: Crop?) -> Crop {
            func empty(_ rect: Rect, _ kind: CropKind, _ reason: String, _ apps: [String]) -> Crop {
                Crop(rect: rect, kind: kind, reason: reason, apps: apps, core: nil, need: nil, within: nil, slice: slice, shares: [], snapped: [], outliers: [], used: [], merged: 0, grown: false)
            }
            let prev = previous.map { empty($0.rect, .fallback, "talk only: the previous crop", $0.apps) }
            let front: Crop? = frontmost(t).flatMap { w in
                let r = finish(clip01(w.rect))
                guard r != full, area(clip01(w.rect)) <= s.bigWindow else { return nil }
                var c = empty(r, .fallback, "talk only: the frontmost window (\(w.app))", [w.app])
                c.snapped = [w.id]
                return c
            }
            let screen = empty(full, .full, "talk only: the whole screen", [])
            switch s.fallback {
            case .previous: return prev ?? front ?? screen
            case .frontmost: return front ?? prev ?? screen
            case .screen: return screen
            }
        }
    }

    /// The crop for every keyframe of `input`.
    public static func compute(_ input: Input, _ settings: Settings) -> [Crop] {
        let n = input.keyframes.count
        guard n > 0 else { return [] }
        let ctx = Ctx(input: input, s: settings, sw: max(input.screen[0], 1), sh: max(input.screen[1], 1))
        if settings.scope == .whole {
            let crop = ctx.crop(nil) ?? ctx.fallback(input.duration / 2, SIMD2(0, input.duration), nil)
            return Array(repeating: crop, count: n)
        }
        let raw = (0 ..< n).map { ctx.crop($0) }
        var out: [Crop] = []
        out.reserveCapacity(n)
        for (k, crop) in raw.enumerated() {
            if let crop {
                out.append(crop)
            } else {
                // The nearest earlier crop with activity, else the next one.
                let previous = raw[..<k].reversed().lazy.compactMap { $0 }.first ?? raw[(k + 1)...].lazy.compactMap { $0 }.first
                out.append(ctx.fallback(input.keyframes[k], ctx.slice(k), previous))
            }
        }
        if settings.scope == .grouped {
            var start = 0
            for k in 1 ... n {
                let u = out[start ..< k].reduce(nil as Rect?) { unionOpt($0, $1.rect) } ?? full
                if k < n, iou(u, out[k].rect) >= settings.mergeIou { continue }
                if k - start > 1 {
                    var merged = ctx.shape(u)
                    if area(merged) >= settings.fullAbove { merged = full }
                    for i in start ..< k {
                        out[i].rect = merged
                        out[i].merged = k - start
                    }
                }
                start = k
            }
            if settings.zoomStep < 6, n > 1 {
                for _ in 0 ..< 2 {
                    for k in 1 ..< n {
                        let (a, b) = (area(out[k - 1].rect), area(out[k].rect))
                        let small = a < b ? k - 1 : k
                        let ratio = max(a, b) / max(min(a, b), 1e-6)
                        if ratio <= settings.zoomStep + 1e-4 { continue }
                        let f = (ratio / settings.zoomStep).squareRoot()
                        let r = out[small].rect
                        let (cx, cy) = ((r[0] + r[2]) / 2, (r[1] + r[3]) / 2)
                        let (hw, hh) = ((r[2] - r[0]) * f / 2, (r[3] - r[1]) * f / 2)
                        let grown = ctx.shape(Rect(cx - hw, cy - hh, cx + hw, cy + hh))
                        out[small].rect = area(grown) >= settings.fullAbove ? full : grown
                        out[small].grown = true
                    }
                }
            }
        }
        for k in out.indices {
            let loose = out[k].kind == .focus || out[k].kind == .activity
            if loose, out[k].rect != full, k < input.content.count, let content = input.content[k] {
                let r = out[k].rect
                let mid = SIMD2((r[0] + r[2]) / 2, (r[1] + r[3]) / 2)
                let keep = out[k].need.map { intersect($0, r) } ?? Rect(mid.x, mid.y, mid.x, mid.y)
                var snapped = ctx.snap(r, content, keep)
                if let grown = ctx.reachContent(snapped, content, keep) {
                    snapped = ctx.snap(grown, content, keep)
                }
                snapped = ctx.finishLines(snapped, content, out[k].within ?? full)
                out[k].rect = area(snapped) >= settings.fullAbove ? full : snapped
            }
            if out[k].rect == full { out[k].kind = .full }
        }
        return out
    }

    /// The summary's name for what the annotation was cropped to (no window titles).
    public static func label(_ crops: [Crop]) -> String? {
        let cropped = crops.filter { $0.kind != .full }
        guard !cropped.isEmpty else { return nil }
        var apps: [String] = []
        for c in cropped {
            for a in c.apps where !apps.contains(a) { apps.append(a) }
        }
        let focus = cropped.allSatisfy { $0.kind == .focus || $0.kind == .activity }
        if apps.isEmpty { return "the activity" }
        return focus ? "the activity in \(apps.joined(separator: " + "))" : apps.joined(separator: " + ")
    }

    // MARK: What changed between keyframes

    /// Coarse regions that differ between two frames (of any sizes, compared by position), as
    /// normalized `[x0, y0, x1, y1]` boxes, largest first, 8 at most.
    public static func changeRegions(_ prev: RgbaFrame, _ cur: RgbaFrame) -> [Rect] {
        let cols = 64
        let samples = 8
        guard prev.width >= cols, cur.width >= cols, prev.height >= 8, cur.height >= 8 else { return [] }
        let (w, h) = (cur.width, cur.height)
        let cell = w / cols
        let rows = max(h / cell, 1)
        var changed = [Bool](repeating: false, count: cols * rows)
        prev.rgba.withUnsafeBufferPointer { prevBytes in
            cur.rgba.withUnsafeBufferPointer { curBytes in
                func luma(_ f: RgbaFrame, _ bytes: UnsafeBufferPointer<UInt8>, _ nx: Float, _ ny: Float) -> Int {
                    let x = min(usize(nx * Float(f.width)), f.width - 1)
                    let y = min(usize(ny * Float(f.height)), f.height - 1)
                    let i = (y * f.width + x) * 4
                    // A buffer shorter than its stated size reads as black past its end.
                    guard i + 3 <= bytes.count else { return 0 }
                    return (Int(bytes[i]) * 3 + Int(bytes[i + 1]) * 6 + Int(bytes[i + 2])) / 10
                }
                for row in 0 ..< rows {
                    for col in 0 ..< cols {
                        var diff = 0
                        for sy in 0 ..< samples {
                            for sx in 0 ..< samples {
                                let nx = (Float(col) + (Float(sx) + 0.5) / Float(samples)) / Float(cols)
                                let ny = (Float(row) + (Float(sy) + 0.5) / Float(samples)) / Float(rows)
                                diff += abs(luma(prev, prevBytes, nx, ny) - luma(cur, curBytes, nx, ny))
                            }
                        }
                        // Hex's keyframe badge sits in a top corner and differs on every frame.
                        let badge = row * cell < h * 6 / 100 && !(cols * 6 / 100 ..< cols * 94 / 100).contains(col)
                        changed[row * cols + col] = !badge && diff / (samples * samples) >= 10
                    }
                }
            }
        }
        // Connected changed cells (8-neighbour) become one box; lone cells are noise.
        var seen = [Bool](repeating: false, count: changed.count)
        var boxes: [(size: Int, box: Rect)] = []
        for start in changed.indices where changed[start] && !seen[start] {
            var stack = [start]
            seen[start] = true
            var (c0, r0, c1, r1, count) = (cols, rows, 0, 0, 0)
            while let i = stack.popLast() {
                let (r, c) = (i / cols, i % cols)
                (c0, r0, c1, r1) = (min(c0, c), min(r0, r), max(c1, c), max(r1, r))
                count += 1
                for dr in -1 ... 1 {
                    for dc in -1 ... 1 {
                        let (nr, nc) = (r + dr, c + dc)
                        if nr < 0 || nc < 0 || nr >= rows || nc >= cols { continue }
                        let j = nr * cols + nc
                        if changed[j], !seen[j] {
                            seen[j] = true
                            stack.append(j)
                        }
                    }
                }
            }
            if count >= 2 {
                boxes.append(((c1 - c0 + 1) * (r1 - r0 + 1), Rect(Float(c0) / Float(cols), Float(r0) / Float(rows), Float(c1 + 1) / Float(cols), Float(r1 + 1) / Float(rows))))
            }
        }
        // Stable, as Rust's `sort_by_key`.
        let sorted = boxes.enumerated().sorted { $0.element.size != $1.element.size ? $0.element.size > $1.element.size : $0.offset < $1.offset }
        return sorted.prefix(8).map(\.element.box)
    }

    // MARK: Applying a crop

    /// The pixel rect `(x, y, w, h)` of `r` in a `width` × `height` frame.
    public static func pixelRect(_ r: Rect, width: Int, height: Int) -> (x: Int, y: Int, w: Int, h: Int) {
        guard width > 0, height > 0 else { return (0, 0, 0, 0) }
        let (w, h) = (Float(width), Float(height))
        // A hair of tolerance so 0.6 × 100 = 60.000004 doesn't take an extra column.
        let e: Float = 1e-3
        func clamp(_ v: Float, _ lo: Float, _ hi: Float) -> Float { v.isNaN ? lo : min(max(v, lo), hi) }
        let x0 = usize(clamp((r[0] * w + e).rounded(.down), 0, w - 1))
        let y0 = usize(clamp((r[1] * h + e).rounded(.down), 0, h - 1))
        let x1 = usize(clamp((r[2] * w - e).rounded(.up), Float(x0) + 1, w))
        let y1 = usize(clamp((r[3] * h - e).rounded(.up), Float(y0) + 1, h))
        return (x0, y0, x1 - x0, y1 - y0)
    }

    public static func cropFrame(_ frame: RgbaFrame, _ r: Rect) -> RgbaFrame {
        let (x, y, w, h) = pixelRect(r, width: frame.width, height: frame.height)
        guard w > 0, h > 0 else { return frame }
        let len = w * 4
        var rgba = [UInt8](repeating: 0, count: len * h)
        frame.rgba.withUnsafeBufferPointer { src in
            rgba.withUnsafeMutableBufferPointer { dst in
                for row in 0 ..< h {
                    let start = ((y + row) * frame.width + x) * 4
                    // Rows a short buffer doesn't hold come out transparent.
                    guard start + len <= src.count else { break }
                    for i in 0 ..< len { dst[row * len + i] = src[start + i] }
                }
            }
        }
        return RgbaFrame(tMs: frame.tMs, width: w, height: h, rgba: rgba)
    }

    /// Strokes, marks, events and the keyframe moved into a crop's coordinates, so drawing on
    /// the cropped frame puts the same ink in the same place.
    public struct CropView: Sendable {
        public var strokes: [Stroke]
        public var marks: [Mark]
        public var events: [InteractionEvent]
        public var keyframe: Keyframe

        public init(strokes: [Stroke], marks: [Mark], events: [InteractionEvent], keyframe: Keyframe) {
            self.strokes = strokes
            self.marks = marks
            self.events = events
            self.keyframe = keyframe
        }
    }

    public static func cropView(_ r: Rect, keyframe: Keyframe, strokes: [Stroke], marks: [Mark], events: [InteractionEvent]) -> CropView {
        let (w, h) = (max(r[2] - r[0], 1e-6), max(r[3] - r[1], 1e-6))
        func fx(_ x: Float) -> Float { (x - r[0]) / w }
        func fy(_ y: Float) -> Float { (y - r[1]) / h }
        let scale = Float(inkScale)
        let strokes = strokes.map { s in
            var s = s
            for i in stride(from: 0, to: s.pts.count - 2, by: 3) {
                s.pts[i] = int32((fx(Float(s.pts[i]) / scale) * scale).rounded())
                s.pts[i + 1] = int32((fy(Float(s.pts[i + 1]) / scale) * scale).rounded())
            }
            s.fw = UInt32(clamping: usize(max((Float(s.fw) * w).rounded(), 1)))
            s.fh = UInt32(clamping: usize(max((Float(s.fh) * h).rounded(), 1)))
            return s
        }
        let marks = marks.map { m in
            var m = m
            let b = m.boxNorm
            if b.count == 4 { m.boxNorm = [fx(b[0]), fy(b[1]), fx(b[2]), fy(b[3])] }
            m.from = m.from.map { $0.count >= 2 ? [fx($0[0]), fy($0[1])] : $0 }
            m.to = m.to.map { $0.count >= 2 ? [fx($0[0]), fy($0[1])] : $0 }
            return m
        }
        let events = events.map { e -> InteractionEvent in
            switch e {
            case let .click(t, x, y, button): .click(t: t, x: fx(x), y: fy(y), button: button)
            case let .scroll(t, x, y, dx, dy): .scroll(t: t, x: fx(x), y: fy(y), dx: dx, dy: dy)
            case let .drag(t, t1, x0, y0, x1, y1): .drag(t: t, t1: t1, x0: fx(x0), y0: fy(y0), x1: fx(x1), y1: fy(y1))
            }
        }
        var keyframe = keyframe
        keyframe.cursor = keyframe.cursor.map { $0.count >= 2 ? [fx($0[0]), fy($0[1])] : $0 }
        return CropView(strokes: strokes, marks: marks, events: events, keyframe: keyframe)
    }

    /// Draws a keyframe's ink on its frame: the renderer's. It gets the frame (cropped or full)
    /// and the strokes, marks, events and keyframe in that frame's coordinates.
    public typealias Draw = @Sendable (inout RgbaFrame, CropView) -> Void

    /// Keyframes ready to write: drawn on by `draw`, and cropped when the crop is worth it. The
    /// second value records the crop geometry; no duplicate full images are kept. `settings` nil
    /// is autocrop off. Hex guards the crop with `catch_unwind`; here inputs that could not be
    /// cropped safely (non-finite numbers, an empty target) keep the full frames, as does a crop
    /// that would change nothing.
    public static func annotateAndCrop(
        _ selected: [(Keyframe, RgbaFrame)],
        baseline: RgbaFrame?,
        settings: Settings?,
        target: TargetFrame,
        durationMs: UInt64,
        strokes: [Stroke],
        marks: [Mark],
        events: [InteractionEvent],
        windows: [WindowSnapshot],
        cursor: [CursorSample],
        draw: Draw
    ) -> (frames: [(Keyframe, RgbaFrame)], info: AutocropInfo?) {
        let full = { (kf: Keyframe) in CropView(strokes: strokes, marks: marks, events: events, keyframe: kf) }
        guard let settings, !selected.isEmpty,
              case let (crops, changes)? = plan(selected, baseline, settings, target, durationMs, strokes, marks, events, windows, cursor)
        else {
            let frames = parallelMap(selected) { kf, frame in
                var frame = frame
                draw(&frame, full(kf))
                return (kf, frame)
            }
            return (frames, nil)
        }
        let (w, h) = target.logicalSize
        let results = parallelMap(Array(zip(selected, crops))) { pair, crop in
            let (kf, raw) = pair
            var out: RgbaFrame
            if crop.kind == .full {
                out = raw
                draw(&out, full(kf))
            } else {
                out = cropFrame(raw, crop.rect)
                draw(&out, cropView(crop.rect, keyframe: kf, strokes: strokes, marks: marks, events: events))
            }
            let r = SIMD4<Double>(Double(crop.rect[0]), Double(crop.rect[1]), Double(crop.rect[2]), Double(crop.rect[3]))
            let info = KeyframeCrop(
                index: kf.index,
                x: (r[0] * w).rounded(),
                y: (r[1] * h).rounded(),
                width: ((r[2] - r[0]) * w).rounded(),
                height: ((r[3] - r[1]) * h).rounded(),
                kind: crop.kind,
                reason: crop.reason,
                apps: crop.apps
            )
            return (info, (kf, out))
        }
        let info = AutocropInfo(
            label: label(crops) ?? "the activity",
            crops: results.map { $0.0 },
            changes: changes
        )
        return (results.map { $0.1 }, info)
    }

    /// The crops and the changes they came from, or nil when nothing should be cropped.
    static func plan(
        _ selected: [(Keyframe, RgbaFrame)],
        _ baseline: RgbaFrame?,
        _ settings: Settings,
        _ target: TargetFrame,
        _ durationMs: UInt64,
        _ strokes: [Stroke],
        _ marks: [Mark],
        _ events: [InteractionEvent],
        _ windows: [WindowSnapshot],
        _ cursor: [CursorSample]
    ) -> ([Crop], [[Rect]])? {
        // Hex catches a panic here; Swift cannot, so what could trap is turned away up front.
        let numbers = [target.x, target.y, target.width, target.height, target.scale]
        guard numbers.allSatisfy(\.isFinite), target.width >= 1, target.height >= 1,
              events.allSatisfy(isFinite), cursor.allSatisfy({ $0.x.isFinite && $0.y.isFinite }),
              marks.allSatisfy({ ($0.boxNorm + ($0.from ?? []) + ($0.to ?? [])).allSatisfy(\.isFinite) })
        else { return nil }
        let changes: [[Rect]] = selected.indices.map { i in
            if i == 0 {
                if let first = baseline, selected[0].0.t > first.tMs { return changeRegions(first, selected[0].1) }
                return []
            }
            return changeRegions(selected[i - 1].1, selected[i].1)
        }
        var input = Input(
            frame: target,
            duration: durationMs,
            keyframes: selected.map { $0.0.t },
            strokes: strokes,
            events: events,
            windows: windows,
            cursor: cursor,
            changes: changes
        )
        input.pinInk(keyframes: selected.map { $0.0 }, strokes: strokes, marks: marks)
        let screen = input.screen
        input.content = parallelMap(selected) { Optional(Content(frame: $0.1, screen: screen)) }
        let crops = compute(input, settings)
        guard crops.count == selected.count, crops.contains(where: { $0.kind != .full }) else { return nil }
        return (crops, changes)
    }

    private static func isFinite(_ e: InteractionEvent) -> Bool {
        switch e {
        case let .click(_, x, y, _): x.isFinite && y.isFinite
        case let .scroll(_, x, y, dx, dy): x.isFinite && y.isFinite && dx.isFinite && dy.isFinite
        case let .drag(_, _, x0, y0, x1, y1): [x0, y0, x1, y1].allSatisfy(\.isFinite)
        }
    }

    // MARK: Helpers

    /// Hex's `subsample`: at most `max` items, evenly spread, the first and last kept.
    static func subsample<T>(_ v: [T], _ max: Int) -> [T] {
        guard v.count > max, max >= 2 else { return v }
        return (0 ..< max).map { v[($0 * (v.count - 1) + (max - 1) / 2) / (max - 1)] }
    }

    /// Rust's saturating `as usize`: NaN and negatives are 0.
    @inline(__always) static func usize(_ v: Float) -> Int {
        guard v.isFinite else { return v == .infinity ? Int.max / 4 : 0 }
        return v <= 0 ? 0 : Int(min(v, 1e15))
    }

    /// Rust's saturating `as i64`, within a range that cannot overflow the arithmetic after it.
    @inline(__always) static func i64(_ v: Float) -> Int {
        guard !v.isNaN else { return 0 }
        return Int(min(max(v, -1e15), 1e15))
    }

    @inline(__always) static func int32(_ v: Float) -> Int32 {
        guard !v.isNaN else { return 0 }
        return Int32(min(max(v, -2_147_483_520), 2_147_483_520))
    }

    /// Runs `body` on each item on all cores, keeping the order.
    static func parallelMap<T, U>(_ items: [T], _ body: (T) -> U) -> [U] {
        guard items.count > 1 else { return items.map(body) }
        return [U](unsafeUninitializedCapacity: items.count) { buffer, initialized in
            guard let base = buffer.baseAddress else { return }
            DispatchQueue.concurrentPerform(iterations: items.count) { i in
                (base + i).initialize(to: body(items[i]))
            }
            initialized = items.count
        }
    }
}
