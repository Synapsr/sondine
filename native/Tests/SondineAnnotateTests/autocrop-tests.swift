// Hex's tests (github.com/anomalyco/hex, MIT, commit 2bf034f), ported with their inputs and
// expected outputs: crates/capture/src/autocrop.rs (all 14) and the pure tests of
// crates/capture/src/window_log.rs. Frames are synthesized here; nothing is read from a screen.

import Foundation
@testable import SondineAnnotate
import Testing

private let frame1728 = TargetFrame(x: 0, y: 0, width: 1728, height: 1117, scale: 2)

private func solid(_ w: Int, _ h: Int, _ v: UInt8) -> RgbaFrame {
    var rgba = [UInt8](repeating: v, count: w * h * 4)
    rgba.withUnsafeMutableBufferPointer { bytes in
        for i in stride(from: 3, to: bytes.count, by: 4) { bytes[i] = 255 }
    }
    return RgbaFrame(tMs: 0, width: w, height: h, rgba: rgba)
}

private func keyframe(_ index: Int, _ t: UInt64) -> Keyframe {
    Keyframe(index: index, t: t, reason: .click, file: String(format: "frames/frame-%02d.png", index), event: "", cursor: [0.5, 0.5])
}

private func window(_ id: UInt32, _ app: String, _ bounds: SIMD4<Int32>, _ frontmost: Bool) -> WindowEntry {
    WindowEntry(id: id, app: app, regular: true, bounds: bounds, layer: 0, frontmost: frontmost)
}

private func click(_ t: UInt64, _ x: Float, _ y: Float) -> InteractionEvent { .click(t: t, x: x, y: y, button: "left") }

private func ctx(_ s: Autocrop.Settings) -> Autocrop.Ctx {
    Autocrop.Ctx(input: Autocrop.Input(screen: SIMD2(1728, 1117)), s: s, sw: 1728, sh: 1117)
}

private let noInk: Autocrop.Draw = { _, _ in }

struct AutocropTests {
    typealias Rect = Autocrop.Rect

    @Test func groupedInkBelongsToItsKeyframeAlone() {
        func stroke(_ t0: UInt64, _ x: Int32) -> Stroke {
            Stroke(t0: t0, t1: t0 + 100, fw: 1_000, fh: 800, pts: [x, 5_000, 0, x + 500, 5_000, 100])
        }
        let strokes = [stroke(1_000, 1_000), stroke(9_000, 8_000)]
        func mark(_ id: String, _ stroke: Int) -> Mark {
            Mark(id: id, strokes: [stroke], t0: strokes[stroke].t0, t1: strokes[stroke].t1, boxNorm: [0, 0, 1, 1], shape: .line, from: nil, to: nil, pin: nil, description: "", frame: "frames/frame-02.png")
        }
        let keyframes = [keyframe(1, 500), keyframe(2, 9_100)]
        var input = Autocrop.Input(frame: frame1728, duration: 10_000, keyframes: [500, 9_100], strokes: strokes, events: [], windows: [], cursor: [], changes: [])
        let before = input.items.count
        input.pinInk(keyframes: keyframes, strokes: strokes, marks: [mark("m1", 0), mark("m2", 1)])
        #expect(input.items.count == before)
        let ink = input.items.filter { $0.kind == .stroke }.map(\.keyframe)
        #expect(ink == [1, 1])
    }

    @Test func aFrameBeforeTheFirstWindowSnapshotSeesNoWindows() {
        let windows = [WindowSnapshot(t: 1_000, windows: [window(1, "Later", [100, 100, 600, 400], true)])]
        func crop(_ t: UInt64) -> Autocrop.Crop {
            let input = Autocrop.Input(frame: frame1728, duration: 2_000, keyframes: [t], strokes: [], events: [], windows: windows, cursor: [], changes: [])
            return Autocrop.compute(input, Autocrop.Settings())[0]
        }
        #expect(crop(1_000).snapped == [1])
        #expect(crop(1_500).snapped == [1])
        let early = crop(500)
        #expect(early.rect == Autocrop.full)
        #expect(early.snapped.isEmpty)
    }

    @Test func cropViewMovesInkAndClicksIntoTheCrop() {
        let r = Rect(0.25, 0.5, 0.75, 1.0)
        let stroke = Stroke(t0: 0, t1: 10, fw: 1_000, fh: 800, pts: [5_000, 7_500, 0])
        let view = Autocrop.cropView(r, keyframe: keyframe(1, 0), strokes: [stroke], marks: [], events: [click(0, 0.25, 1.0)])
        let p = view.strokes[0].timedPoints[0]
        #expect(abs(p.x - 0.5) < 1e-3 && abs(p.y - 0.5) < 1e-3)
        #expect(view.strokes[0].fw == 500 && view.strokes[0].fh == 400)
        #expect(view.events[0] == click(0, 0, 1))
        #expect(view.keyframe.cursor == [0.5, 0])
    }

    @Test func cropFrameTakesThePixelsInsideTheRect() {
        var rgba = solid(100, 50, 0).rgba
        for y in 10 ..< 20 {
            for x in 40 ..< 60 { rgba[(y * 100 + x) * 4] = 255 }
        }
        let out = Autocrop.cropFrame(RgbaFrame(tMs: 0, width: 100, height: 50, rgba: rgba), Rect(0.4, 0.2, 0.6, 0.4))
        #expect(out.width == 20 && out.height == 10)
        #expect(stride(from: 0, to: out.rgba.count, by: 4).allSatisfy { out.rgba[$0] == 255 })
    }

    @Test func changeRegionsCompareFramesOfDifferentSizesByPosition() {
        let small = solid(640, 414, 30)
        var rgba = solid(2560, 1654, 30).rgba
        for y in 400 ..< 800 {
            for x in 1280 ..< 1920 {
                let i = (y * 2560 + x) * 4
                rgba[i] = 230
                rgba[i + 1] = 230
                rgba[i + 2] = 230
            }
        }
        let big = RgbaFrame(tMs: 0, width: 2560, height: 1654, rgba: rgba)
        let regions = Autocrop.changeRegions(small, big)
        #expect(regions.count == 1)
        let r = regions[0]
        #expect(r[0] <= 0.5 && r[2] >= 0.75 && r[1] <= 0.25 && r[3] >= 0.48)
        #expect(r[0] >= 0.45 && r[2] <= 0.8)
        #expect(Autocrop.changeRegions(small, solid(1280, 828, 30)).isEmpty)
    }

    @Test func contentSnappingMovesAnEdgeOutOfALineOfText() {
        // A text block from x 0.30 to 0.70 of the screen; a crop whose right edge cuts through it
        // moves out to the white space after it.
        var rgba = solid(1728, 1117, 255).rgba
        for y in stride(from: 300, to: 600, by: 12) {
            for x in 518 ..< 1210 where x % 7 < 4 {
                for dy in 0 ..< 4 {
                    let i = ((y + dy) * 1728 + x) * 4
                    rgba[i] = 20
                    rgba[i + 1] = 20
                    rgba[i + 2] = 20
                }
            }
        }
        let content = Autocrop.Content(frame: RgbaFrame(tMs: 0, width: 1728, height: 1117, rgba: rgba), screen: SIMD2(1728, 1117))
        let r = ctx(Autocrop.Settings()).snap(Rect(0.28, 0.25, 0.6, 0.55), content, Rect(0.4, 0.3, 0.5, 0.4))
        #expect(r[2] >= 0.70 && r[2] < 0.76, "right edge \(r)")
        #expect(r[0] <= 0.30 && r[0] > 0.26, "left edge \(r)")
    }

    /// Hex #945: a keyframe no wider than the cell grid (one pixel per cell) read past the last
    /// column and row.
    @Test func contentReadsStayInsideFramesAsSmallAsTheGrid() {
        for (w, h) in [(640, 360), (320, 180), (1920, 1080)] {
            var rgba = solid(w, h, 255).rgba
            let last = rgba.count - 4
            rgba[last] = 0
            rgba[last + 1] = 0
            rgba[last + 2] = 0
            let content = Autocrop.Content(frame: RgbaFrame(tMs: 0, width: w, height: h, rgba: rgba), screen: SIMD2(1920, 1080))
            #expect(content.cols == 640 && content.rows == 360)
        }
        let short = RgbaFrame(tMs: 0, width: 640, height: 360, rgba: Array(solid(640, 360, 255).rgba.prefix(640 * 100 * 4)))
        _ = Autocrop.Content(frame: short, screen: SIMD2(1920, 1080))
    }

    /// Hex #945: keyframes of any size, short or padded buffers included, never trap.
    @Test func autocropNeverTrapsOnOddFrameAndKeyframeSizes() {
        func raw(_ w: Int, _ h: Int, _ len: Int) -> RgbaFrame {
            RgbaFrame(tMs: 0, width: w, height: h, rgba: (0 ..< len).map { UInt8($0 * 37 % 251) })
        }
        func px(_ w: Int, _ h: Int) -> Int { w * h * 4 }
        var frames: [RgbaFrame] = []
        for (w, h) in [(640, 360), (641, 359), (853, 480), (2560, 1440), (1, 1), (2, 3), (0, 0)] {
            frames.append(raw(w, h, px(w, h)))
            // A padded stride, and a buffer cut short.
            frames.append(raw(w, h, px(w + 7, h)))
            frames.append(raw(w, h, px(w, h) / 2 + 1))
        }
        let screens: [SIMD2<Float>] = [SIMD2(1920, 1080), SIMD2(1536, 864), SIMD2(2560, 1440), SIMD2(1, 1)]
        for frame in frames {
            for screen in screens { _ = Autocrop.Content(frame: frame, screen: screen) }
            for other in frames { _ = Autocrop.changeRegions(frame, other) }
            for r in [Autocrop.full, Rect(0.25, 0.25, 0.75, 0.75), Rect(0.9, 0.9, 1.0, 1.0)] where frame.width > 0 && frame.height > 0 {
                let out = Autocrop.cropFrame(frame, r)
                #expect(out.rgba.count == px(out.width, out.height))
            }
        }
        for (width, height) in [(1920.0, 1080.0), (1537.0, 865.0)] {
            let target = TargetFrame(x: 0, y: 0, width: width, height: height, scale: 1)
            let events = [click(1_000, 0.25, 0.3), click(1_300, 0.3, 0.35)]
            let selected = frames
                .filter { $0.width > 0 && $0.height > 0 && $0.rgba.count >= px($0.width, $0.height) }
                .enumerated()
                .map { (keyframe($0.offset, 1_000 + UInt64($0.offset) * 100), $0.element) }
            let (out, _) = Autocrop.annotateAndCrop(selected, baseline: nil, settings: Autocrop.Settings(), target: target, durationMs: 10_000, strokes: [], marks: [], events: events, windows: [], cursor: [], draw: noInk)
            #expect(out.count == selected.count)
        }
    }

    /// A real capture: a tall Focus crop whose right edge ran through a ragged paragraph, cutting
    /// "…instead of 5 GB, a" mid-line, because each column there is only a few percent text.
    @Test func cropEdgesFinishTheLinesTheyCross() {
        var rgba = [UInt8](repeating: 30, count: 1728 * 1117 * 4)
        func fill(_ x0: Int, _ x1: Int, _ y0: Int, _ h: Int) {
            for y in y0 ..< y0 + h {
                // Letters with a 4 px space between words.
                for x in x0 ..< x1 where x % 48 < 44 {
                    let i = (y * 1728 + x) * 4
                    rgba[i] = 220
                    rgba[i + 1] = 220
                    rgba[i + 2] = 220
                }
            }
        }
        // Paragraph lines from x 646 to between 1180 and 1300, every 26 pt.
        for (i, end) in [1_300, 1_250, 1_290, 1_180, 1_300, 1_270, 1_240, 1_300].enumerated() {
            fill(646, end, 120 + i * 26, 12)
        }
        // A rule across the whole window.
        fill(310, 1_700, 400, 2)
        let content = Autocrop.Content(frame: RgbaFrame(tMs: 0, width: 1728, height: 1117, rgba: rgba), screen: SIMD2(1728, 1117))
        let c = ctx(Autocrop.Settings())
        let crop = Rect(621.0 / 1728.0, 27.0 / 1117.0, 1248.0 / 1728.0, 832.0 / 1117.0)
        let window = Rect(310.0 / 1728.0, 38.0 / 1117.0, 1990.0 / 1728.0, 1)
        let r = c.finishLines(crop, content, window)
        let right = r[2] * 1728
        #expect((1300 ..< 1330).contains(right), "right edge \(right)")
        #expect(r[0] == crop[0], "nothing crosses the left edge")
        #expect(r[1] == crop[1] && r[3] == crop[3])
        // Never past the window; lines that run to (or nearly to) its edge are left alone, like
        // the rule.
        let narrow = Rect(310.0 / 1728.0, 0, 1270.0 / 1728.0, 1)
        let narrowRight = c.finishLines(crop, content, narrow)[2] * 1728
        #expect((1245 ... 1270).contains(narrowRight), "\(narrowRight)")
    }

    @Test func configTurnsItOffOrOverridesSettings() {
        #expect(Autocrop.Settings.fromConfig(nil) == Autocrop.Settings())
        #expect(Autocrop.Settings.fromConfig(Data("true".utf8)) == Autocrop.Settings())
        #expect(Autocrop.Settings.fromConfig(Data("false".utf8)) == nil)
        let s = Autocrop.Settings.fromConfig(Data(#"{ "padding": 32, "scope": "whole" }"#.utf8))
        #expect(s?.padding == 32 && s?.scope == .whole)
        #expect(s?.minW == Autocrop.Settings().minW)
    }

    /// Crops for a click and resting cursor at (0.1, 0.8) in keyframe 0 and keyframe 1's
    /// `change`, with one window at `bounds`.
    private func cropsWithChange(_ bounds: SIMD4<Int32>, _ change: Rect) -> [Autocrop.Crop] {
        let windows = [WindowSnapshot(t: 0, windows: [window(1, "Explorer", bounds, true)])]
        let clock = Rect(0.95, 0.95, 0.99, 0.99)
        let input = Autocrop.Input(
            frame: frame1728,
            duration: 10_000,
            keyframes: [1_000, 6_000],
            strokes: [],
            events: [click(1_000, 0.1, 0.8)],
            windows: windows,
            cursor: [CursorSample(1_000, 0.1, 0.8)],
            changes: [[clock], [change]]
        )
        let crops = Autocrop.compute(input, Autocrop.Settings())
        let r = crops[0].rect
        #expect(Autocrop.contains(r, Rect(0.1, 0.8, 0.1, 0.8)) && !Autocrop.contains(r, clock), "\(r)")
        return crops
    }

    @Test func aClickByTheEdgeOfABigWindowKeepsItsMargin() {
        let frame = TargetFrame(x: 0, y: 0, width: 1920, height: 1080, scale: 1)
        let windows = [WindowSnapshot(t: 0, windows: [window(1, "Editor", [0, 40, 1920, 1040], true)])]
        func crop(_ y: Float) -> Rect {
            let input = Autocrop.Input(frame: frame, duration: 2_000, keyframes: [1_000], strokes: [], events: [click(1_000, 0.5, y)], windows: windows, cursor: [], changes: [])
            let c = Autocrop.compute(input, Autocrop.Settings())[0]
            #expect(c.kind == .focus, "\(c)")
            #expect(Autocrop.contains(c.rect, Rect(0.5, y, 0.5, y)), "\(c)")
            #expect(c.within.map { Autocrop.contains($0, c.rect) } == true, "\(c)")
            return c.rect
        }
        let (edge, middle) = (crop(0.05), crop(0.5))
        func height(_ r: Rect) -> Float { r[3] - r[1] }
        #expect(abs(height(edge) - height(middle)) * 1080 < 0.5, "edge \(edge), middle \(middle)")
    }

    private let explorer: SIMD4<Int32> = [0, 670, 540, 370]

    @Test func aPanelThatOpensAwayFromThePointerJoinsItsKeyframe() {
        let panel = Rect(0.70, 0.39, 0.98, 0.97)
        let c = cropsWithChange(explorer, panel)[1]
        #expect(Autocrop.contains(c.rect, Rect(0.1, 0.8, 0.1, 0.8)) && Autocrop.contains(c.rect, panel), "\(c)")
        #expect(c.kind != .full)

        // Focused inside a big window that the panel is outside of, the panel still survives.
        let focused = cropsWithChange([0, 0, 1200, 1117], panel)[1]
        #expect(focused.kind == .focus, "\(focused)")
        #expect(Autocrop.contains(focused.rect, Rect(0.1, 0.8, 0.1, 0.8)) && Autocrop.contains(focused.rect, panel), "\(focused)")
    }

    @Test func repaintsAndSmallChangesAwayFromThePointerStayOutOfTheCrop() {
        let windowRect = Rect(0.0, 0.59, 0.32, 0.94)
        for change in [Autocrop.full, Rect(0.35, 0.0, 1.0, 1.0), Rect(0.8, 0.1, 0.9, 0.2), Rect(0.0, 0.1, 0.5, 0.78)] {
            let c = cropsWithChange(explorer, change)[1]
            #expect(c.kind == .window, "\(change): \(c)")
            #expect(Autocrop.contains(windowRect, c.rect), "\(change): \(c)")
        }
    }

    @Test func screenCapturesCropWithoutDuplicateFullImages() throws {
        let windows = [WindowSnapshot(t: 0, windows: [
            window(1, "Finder", [100, 100, 600, 400], true),
            window(2, "Safari", [900, 100, 700, 900], false),
        ])]
        let events = [click(1_000, 0.25, 0.3), click(1_300, 0.3, 0.35)]
        let selected = [(keyframe(1, 1_000), solid(1728, 1117, 40))]
        let (frames, cropped) = Autocrop.annotateAndCrop(selected, baseline: nil, settings: Autocrop.Settings(), target: frame1728, durationMs: 2_000, strokes: [], marks: [], events: events, windows: windows, cursor: [], draw: noInk)
        let info = try #require(cropped)
        #expect(frames[0].1.width == 600 && frames[0].1.height == 400)
        #expect(info.fullFrames.isEmpty && info.fullContactSheet.isEmpty)
        let json = try JSONEncoder().encode(info)
        let object = try #require(try JSONSerialization.jsonObject(with: json) as? [String: Any])
        #expect(object["fullFrames"] == nil && object["fullContactSheet"] == nil)
        #expect(try JSONDecoder().decode(AutocropInfo.self, from: json) == info)
        var legacyObject = object
        legacyObject["fullFrames"] = "frames-full"
        legacyObject["fullContactSheet"] = "contact-sheet-full.png"
        let legacy = try JSONDecoder().decode(AutocropInfo.self, from: JSONSerialization.data(withJSONObject: legacyObject))
        #expect(legacy.fullFrames == "frames-full")
        #expect(legacy.fullContactSheet == "contact-sheet-full.png")
        let c = info.crops[0]
        #expect(c.x == 100 && c.y == 100 && c.width == 600 && c.height == 400)
        #expect(c.kind == .window && info.label == "Finder")

        // Auto-crop off leaves the frames alone. (Hex's other capture modes: Sondine films a
        // display only.)
        let (full, none) = Autocrop.annotateAndCrop(selected, baseline: nil, settings: nil, target: frame1728, durationMs: 2_000, strokes: [], marks: [], events: events, windows: windows, cursor: [], draw: noInk)
        #expect(none == nil)
        #expect(full[0].1.width == 1728)
    }
}

struct WindowLogTests {
    private let frame = TargetFrame(x: 0, y: 0, width: 1000, height: 500, scale: 2)

    private func entry(_ id: UInt32, _ x: Int32) -> WindowEntry {
        WindowEntry(id: id, app: "App \(id)", regular: true, bounds: [x, 0, 400, 300], layer: 0, frontmost: id == 1)
    }

    private func raw(_ id: UInt32, _ pid: Int32, _ owner: String, _ bounds: SIMD4<Double>, _ layer: Int32) -> RawWindow {
        RawWindow(id: id, pid: pid, owner: owner, bounds: bounds, layer: layer, alpha: 1)
    }

    @Test func clicksOnOwnWindowsAreFoundThroughTheInkOverlay() {
        let own: Int32 = 7
        let ours = { (w: RawWindow) in w.pid == own }
        let windows = [
            raw(1, own, "", [0, 0, 1728, 1117], 0), // the ink overlay, click-through
            raw(2, own, "", [700, 6, 320, 44], 0), // the recording control
            raw(3, 99, "", [100, 30, 1200, 900], 0), // an app
        ]
        #expect(ownedWindowAt(windows, x: 800, y: 20, passthrough: [1], ours: ours), "the stop button")
        #expect(!ownedWindowAt(windows, x: 400, y: 500, passthrough: [1], ours: ours), "the app under the overlay")
        #expect(!ownedWindowAt(windows, x: 1500, y: 1000, passthrough: [1], ours: ours), "the desktop")
        #expect(ownedWindowAt(windows, x: 400, y: 500, passthrough: [], ours: ours), "an overlay that takes clicks")
    }

    @Test func windowSnapshotsAreStoredOnlyWhenTheListChanges() {
        var log = WindowLog()
        func record(_ t: UInt64, _ windows: [WindowEntry]) -> Bool { log.record(at: t, windows: windows) }
        #expect(record(0, [entry(1, 0), entry(2, 100)]))
        #expect(!record(500, [entry(1, 0), entry(2, 100)]))
        // A moved window, a reorder, and a focus change are all new snapshots.
        #expect(record(1_000, [entry(1, 10), entry(2, 100)]))
        #expect(record(1_500, [entry(2, 100), entry(1, 10)]))
        var unfocused = [entry(2, 100), entry(1, 10)]
        unfocused[1].frontmost = false
        #expect(record(2_000, unfocused))
        #expect(!record(2_500, unfocused))
        #expect(log.windows.map(\.t) == [0, 1_000, 1_500, 2_000])
        #expect(log.snapshotCalls == 6)
    }

    /// Sondine's: the sampling rules of Hex's worker (`run`), which the session follows.
    @Test func snapshotsAreDueAtTheStartOnARequestAFrontChangeAMoveOrIdle() {
        var log = WindowLog()
        #expect(log.isDue(at: 0))
        log.record(at: 0, windows: [], frontPid: 13, cursor: SIMD2(10, 10))
        #expect(!log.isDue(at: 66, frontPid: 13, cursor: SIMD2(10, 10)))
        #expect(log.isDue(at: 66, requested: true, frontPid: 13, cursor: SIMD2(10, 10)))
        #expect(log.isDue(at: 66, frontPid: 14, cursor: SIMD2(10, 10)))
        #expect(!log.isDue(at: 400, frontPid: 13, cursor: SIMD2(50, 10)), "moving, under 500 ms")
        #expect(log.isDue(at: 500, frontPid: 13, cursor: SIMD2(50, 10)), "moving, 500 ms")
        #expect(!log.isDue(at: 1_999, frontPid: 13, cursor: SIMD2(10, 10)))
        #expect(log.isDue(at: 2_000, frontPid: 13, cursor: SIMD2(10, 10)), "idle, 2 s")
    }

    @Test func cursorSamplesSkipTinyMovesAndPointsOutsideTheCapture() throws {
        var log = WindowLog()
        func push(_ t: UInt64, _ x: Double, _ y: Double) -> Bool { log.recordCursor(at: t, xPt: x, yPt: y, frame: frame) }
        #expect(push(0, 500, 250))
        #expect(!push(66, 501, 250.5))
        #expect(push(132, 520, 250))
        #expect(!push(198, -5, 250))
        #expect(!push(264, 500, 900))
        #expect(log.cursor == [CursorSample(0, 0.5, 0.5), CursorSample(132, 0.52, 0.5)])
        #expect(try String(decoding: JSONEncoder().encode(log.cursor[1]), as: UTF8.self) == "[132,0.52,0.5]")
    }

    @Test func filteringKeepsOverlappingWindowsMenuBarAndDockInCapturePoints() {
        let capture = TargetFrame(x: 1000, y: 0, width: 1000, height: 500, scale: 2)
        let windows = [
            raw(1, 9, "Sondine", [1000, 0, 300, 300], 25),
            raw(2, 10, "Window Server", [1000, 0, 1000, 24], 24),
            raw(3, 11, "Dock", [1000, 0, 1000, 500], 20),
            raw(4, 12, "Control Center", [1800, 0, 40, 24], 25),
            raw(5, 13, "Safari", [1100.5, 50, 600, 400], 0),
            raw(6, 14, "Ghostty", [1200, 80, 600, 400], 0),
            raw(7, 13, "Safari", [1150, 60, 600, 400], 0),
            raw(8, 15, "Notes", [0, 0, 600, 400], 0),
            raw(9, 16, "Tiny", [1300, 300, 10, 10], 0),
            raw(10, 13, "Safari", [1200, 30, 200, 120], 101),
            raw(11, 14, "Ghostty", [1200, 30, 200, 120], 101),
        ]
        var lookups: [Int32] = []
        let dock: SIMD4<Double> = [1000, 440, 1000, 60]
        let out = filterWindows(windows, frame: capture, ownPid: 9, excluded: [], frontmostPid: 13, dock: dock) { pid in
            lookups.append(pid)
            return AppMeta(bundleId: "pid.\(pid)", regular: pid != 12 && pid != 14)
        }
        #expect(out.map(\.id) == [2, 3, 5, 6, 7, 10], "Safari's pop-up menu counts, not an agent app's high-layer window")
        let safari = out[2]
        #expect(safari.bounds == [101, 50, 600, 400])
        #expect(safari.bundleId == "pid.13")
        #expect(safari.frontmost)
        #expect(!out[4].frontmost, "only the first window of the frontmost app")
        #expect(!out[0].frontmost && !out[1].frontmost)
        #expect(out[1].bounds == [0, 440, 1000, 60], "the Dock's strip, not its window")
        #expect(!out[3].regular)
        #expect(lookups == [10, 11, 12, 13, 14, 13, 13, 14])
        // A hidden Dock has no strip, so its full-screen window is dropped.
        let hidden = filterWindows(windows, frame: capture, ownPid: 9, excluded: [], frontmostPid: 13, dock: nil) { _ in
            AppMeta(bundleId: nil, regular: true)
        }
        #expect(hidden.allSatisfy { $0.id != 3 })
    }

    /// Deadbolt is an accessory app (no regular window), so its floating card never becomes the
    /// frontmost regular app's window: it still counts, while system chrome doesn't.
    @Test func anAgentAppsFloatingCardCountsWithoutBeingFrontmost() {
        let windows = [
            raw(1, 13, "OpenCode", [0, 0, 1000, 500], 0),
            raw(2, 30, "Deadbolt", [520, 120, 450, 340], 26),
            raw(3, 31, "Control Center", [900, 0, 100, 40], 25),
            raw(4, 32, "Notification Center", [700, 300, 300, 120], 25),
            raw(5, 13, "OpenCode", [100, 100, 200, 120], 101),
            raw(6, 30, "Deadbolt", [100, 100, 200, 120], 101),
            raw(7, 30, "Deadbolt", [100, 100, 100, 60], 26),
        ]
        let out = filterWindows(windows, frame: frame, ownPid: 9, excluded: [], frontmostPid: 13, dock: nil) { pid in
            AppMeta(bundleId: "pid.\(pid)", regular: pid == 13)
        }
        #expect(out.map(\.id) == [1, 2, 5], "the agent app's card counts; system chrome, its menu and tiny panel don't")
        #expect(out[1].bundleId == "pid.30")
        #expect(!out[1].regular)
        #expect(isSubstantivePanel(windows[1]))
        #expect(!isSubstantivePanel(windows[3]), "too small")
        #expect(!isSubstantivePanel(windows[4]), "system chrome")
        #expect(!isSubstantivePanel(windows[5]), "a pop-up menu")
    }

    /// The host's normal windows count, and its chrome (the windows it named, its overlays and
    /// panels) does not.
    @Test func theHostsNormalWindowsCountAndItsChromeDoesNot() {
        func host(_ id: UInt32, _ layer: Int32) -> RawWindow { raw(id, 9, "Hex", [100, 50, 600, 400], layer) }
        let windows = [
            host(1, 27), // the capsule
            host(2, 25), // the ink overlay, or a HUD
            host(3, 3), // a floating panel
            host(4, 0), // a normal-level window the host named
            host(5, 0), // its Settings window
            raw(6, 13, "Safari", [100, 50, 600, 400], 0),
        ]
        let out = filterWindows(windows, frame: frame, ownPid: 9, excluded: [4], frontmostPid: 9, dock: nil) { _ in
            AppMeta(bundleId: "anomaly.hex", regular: true)
        }
        #expect(out.map(\.id) == [5, 6])
        #expect(out[0].frontmost, "the host's own window can be the front")
        #expect(out[0].app == "Hex")
        #expect(!isOwnChrome(windows[5], ownPid: 9, excluded: [4]), "another app's window")
        #expect(isOwnChrome(windows[0], ownPid: 9, excluded: []), "an overlay, unnamed")
        #expect(ownWindowInFront(windows, ownPid: 9), "Settings is the top normal window")
        #expect(!ownWindowInFront([windows[0], windows[1], windows[5]], ownPid: 9), "with only its chrome over Safari, the host isn't in front")
        #expect(!ownWindowInFront([windows[5], windows[4]], ownPid: 9), "Settings behind Safari")
    }

    @Test func aLaunchersKeyPanelIsTheFrontOverTheActiveApp() {
        // Invoke (pid 20, a menu bar app) shows its search panel and an actions menu over
        // OpenCode (pid 13), which stays the active app.
        let windows = [
            raw(1, 20, "Invoke", [520, 150, 200, 180], 25),
            raw(2, 20, "Invoke", [350, 110, 400, 260], 25),
            raw(3, 21, "Hex", [450, 460, 100, 30], 25),
            raw(4, 13, "OpenCode Beta", [0, 0, 1000, 500], 0),
        ]
        #expect(panelFront(windows, front: 13, focused: 20, ownPid: 9) == 20)
        #expect(panelFront(windows, front: 13, focused: 13, ownPid: 9) == nil)
        #expect(panelFront(windows, front: 13, focused: 9, ownPid: 9) == nil, "our own keys")
        #expect(panelFront(windows, front: 13, focused: 22, ownPid: 9) == nil, "an app with the keys but nothing on screen")
        let out = filterWindows(windows, frame: frame, ownPid: 9, excluded: [], frontmostPid: 20, dock: nil) { pid in
            AppMeta(bundleId: nil, regular: pid == 13)
        }
        #expect(out.map(\.id) == [1, 2, 4], "the frontmost menu bar app's panels count, another one's don't")
        #expect(out.filter(\.frontmost).map(\.id) == [2], "the launcher's largest panel, not the app behind it")
    }

    @Test func systemPromptsAreFoundOverTheCaptureAndClicksOnThemAreAnswers() {
        func window(_ id: UInt32, _ owner: String, _ bounds: SIMD4<Double>, _ layer: Int32) -> RawWindow { raw(id, 7, owner, bounds, layer) }
        let windows = [
            window(5, "UserNotificationCenter", [830, 188, 260, 348], 8),
            window(6, "SecurityAgent", [2000, 100, 300, 200], 1000),
            window(7, "Safari", [0, 0, 1000, 500], 0),
        ]
        // `frame` is 1000 × 500 at the origin: the password sheet is on another display.
        #expect(systemPromptsOver(windows, frame: frame) == [5])
        #expect(systemPromptAt(windows, x: 900, y: 300))
        #expect(!systemPromptAt(windows, x: 100, y: 100))
        #expect(macosIsAsking(windows))
        let settings = [
            window(8, "System Settings", [597, 132, 723, 625], 0),
            window(9, "Safari", [0, 0, 1000, 500], 0),
        ]
        #expect(!macosIsAsking(settings))
        let quitAndReopen = [window(10, "System Settings", [829, 342, 260, 204], 0), settings[0]]
        #expect(macosIsAsking(quitAndReopen))
        // The same alert behind another window.
        let behind = [window(11, "Sondine", [650, 145, 620, 532], 0), quitAndReopen[0], settings[0]]
        #expect(!macosIsAsking(behind))
    }

    @Test func windowsSortFrontToBackByTheWindowServersOrder() {
        func window(_ id: UInt32) -> RawWindow { raw(id, 7, "Google Chrome", [0, 39, 1710, 1073], 0) }
        // The window server has 2 in front of 1; 9 isn't in its list.
        let windows = [window(3), window(2), window(1)]
        #expect(inZOrder([UInt32(9), 1, 2], windows, id: { $0 }) == [2, 1, 9])
    }
}
