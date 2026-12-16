// Hex's render, sheet, zoom and outline tests (github.com/anomalyco/hex, MIT, commit 2bf034f:
// crates/capture/src/render.rs, render/mark_badges.rs, render/sheet_layout.rs, contact_sheet.rs,
// zoom.rs and sketch.rs's outline test), ported with their inputs and expected sizes. Where Hex
// asserts its own rasterizer's exact pixels, these assert the same intent on Core Graphics'
// output. The decoder's film is drawn here; no test films the screen.

import AVFoundation
import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
import ImageIO
@testable import SondineAnnotate
import Testing

private func key(_ index: Int) -> Keyframe {
    Keyframe(
        index: index, t: 4_000, reason: .mark, file: "frames/\(index).png",
        event: "✎ circled region x 0.42–0.58, y 0.26–0.34 over “Band header”", said: "When I click Used 12 tools…"
    )
}

private func solid(_ w: Int, _ h: Int, _ color: RenderColor) -> RgbaFrame { solidFrame(w, h, color) }

private func pixel(_ frame: RgbaFrame, _ x: Int, _ y: Int) -> RenderColor {
    let i = (y * frame.width + x) * 4
    return RenderColor(frame.rgba[i], frame.rgba[i + 1], frame.rgba[i + 2], frame.rgba[i + 3])
}

private func pixels(_ frame: RgbaFrame) -> [RenderColor] {
    frame.rgba.withUnsafeBytes { Array($0.bindMemory(to: RenderColor.self)) }
}

/// The box of pixels in `frame` that differ from `base`, as `[x0, y0, x1, y1]` inclusive.
private func changedBox(_ frame: RgbaFrame, _ base: RgbaFrame) -> [Int]? {
    var found: [Int]?
    for y in 0 ..< frame.height {
        for x in 0 ..< frame.width where pixel(frame, x, y) != pixel(base, x, y) {
            if let r = found {
                found = [min(r[0], x), min(r[1], y), max(r[2], x), max(r[3], y)]
            } else {
                found = [x, y, x, y]
            }
        }
    }
    return found
}

private func mark(_ id: String, stroke: Int, frame: String) throws -> Mark {
    let json = #"{"id":"\#(id)","strokes":[\#(stroke)],"t0":100,"t1":300,"boxNorm":[0.15,0.6,0.85,0.9],"shape":"underline","description":"","frame":"\#(frame)"}"#
    return try JSONDecoder().decode(Mark.self, from: Data(json.utf8))
}

@Suite struct RenderTests {
    /// Hex checks its rounded-rectangle spans against its own source-over, pixel for pixel. Here:
    /// Core Graphics covers the inside fully (source-over on a translucent base), leaves the
    /// outside alone, and clips off-canvas rectangles safely.
    @Test func roundedRectanglesFillTheirInsideAndLeaveTheOutsideAlone() {
        let rects: [[Float]] = [[0, 0, 32, 24], [-4.25, -2.5, 21.75, 16.25], [8.75, 5.25, 31.5, 24.75], [2.25, 3.75, 0.5, 1.25], [-50, 0, 5, 5], [40, 0, 5, 5]]
        for rect in rects {
            for radius: Float in [0, 0.25, 2.5, 10, 100] {
                for alpha: UInt8 in [0, 127, 255] {
                    let color: RenderColor = [59, 130, 243, alpha]
                    let base = solid(32, 24, [90, 60, 30, 137])
                    let actual = drawing(on: base) { ctx in
                        fillRounded(ctx, CGRect(x: CGFloat(rect[0]), y: CGFloat(rect[1]), width: CGFloat(rect[2]), height: CGFloat(rect[3])), radius: CGFloat(radius), color)
                    }
                    let (x, y, w, h) = (rect[0], rect[1], rect[2], rect[3])
                    let r = max(0, min(radius, w * 0.5, h * 0.5))
                    let a = Float(alpha) / 255
                    let da: Float = 137 / 255
                    let out = a + da * (1 - a)
                    let expected = [59, 130, 243].enumerated().map { c, v in (Float(v) * a + Float([90, 60, 30][c]) * da * (1 - a)) / out }
                    for py in 0 ..< 24 {
                        for px in 0 ..< 32 {
                            let qx = abs(Float(px) + 0.5 - x - w * 0.5) - w * 0.5 + r
                            let qy = abs(Float(py) + 0.5 - y - h * 0.5) - h * 0.5 + r
                            let d = (max(qx, 0) * max(qx, 0) + max(qy, 0) * max(qy, 0)).squareRoot() + min(max(qx, qy), 0) - r
                            let got = pixel(actual, px, py)
                            if d > 1 || alpha == 0 {
                                #expect(got == pixel(base, px, py), "rect=\(rect) radius=\(radius) alpha=\(alpha) at \(px),\(py)")
                            } else if d < -1 {
                                #expect(abs(Float(got[3]) - out * 255) <= 2)
                                for c in 0 ..< 3 { #expect(abs(Float(got[c]) - expected[c]) <= 3, "rect=\(rect) radius=\(radius) alpha=\(alpha)") }
                            }
                        }
                    }
                }
            }
        }
    }

    /// A click is marked by a thin ring and a small dot: what was clicked stays visible.
    @Test func clickMarksLeaveWhatTheyMarkVisible() {
        let base = solid(1_280, 800, [240, 240, 240, 255])
        var keyframe = key(1)
        keyframe.reason = .click
        keyframe.cursor = [0.5, 0.5]
        let after = renderAnnotatedKeyframe(base, keyframe: keyframe, strokes: [], marks: [], events: [])
        var changed: [(Int, Int)] = []
        for y in 361 ..< 440 {
            for x in 601 ..< 680 where pixel(after, x, y) != pixel(base, x, y) { changed.append((x, y)) }
        }
        #expect(!changed.isEmpty, "click mark missing")
        // A quarter of the filled 18 px disc it replaces, and the band between dot and ring is
        // left alone.
        #expect(changed.count < 260, "\(changed.count) px painted")
        for (x, y) in [(645, 400), (640, 395), (636, 400)] {
            #expect(pixel(after, x, y) == pixel(base, x, y), "(\(x), \(y)) covered")
        }
        // Nothing is opaque: the screen shows through every pixel of the mark.
        for (x, y) in changed { #expect(pixel(after, x, y)[0] > 20, "(\(x), \(y)) hides the screen") }
    }

    @Test func pngRoundTripPreservesRgbaIncludingAlpha() throws {
        let frame = RgbaFrame(tMs: 123, width: 2, height: 2, rgba: [255, 59, 48, 255, 3, 5, 7, 0, 23, 42, 91, 128, 255, 255, 255, 255])
        let result = try #require(decodeImage(try encodePNG(frame)))
        #expect((result.width, result.height) == (2, 2))
        // A fully transparent pixel keeps no colour through ImageIO; every other byte survives.
        var expected = frame.rgba
        if result.rgba[4 ..< 7] == [0, 0, 0] { expected.replaceSubrange(4 ..< 7, with: [0, 0, 0]) }
        #expect(result.rgba == expected)
    }

    @Test func activeInkPaintsRedButFutureInkIsHidden() {
        let base = solid(320, 200, [20, 20, 20, 255])
        let stroke = Stroke(t0: 3_500, t1: 3_900, fw: 320, fh: 200, pts: [1_500, 6_000, 0, 5_000, 6_000, 200, 8_500, 6_000, 400])
        let result = renderAnnotatedKeyframe(base, keyframe: key(1), strokes: [stroke], marks: [], events: [])
        let red = pixels(result).enumerated().filter { $0.offset / 320 > 100 && $0.element[0] == 255 && $0.element[3] == 255 }.count
        #expect(red > 80, "Expected opaque red stroke pixels below the badge, got \(red)")
        // On the stroke's path the ink is #ff3b30 itself; well away from it, nothing.
        #expect(pixel(result, 160, 120) == [255, 59, 48, 255])
        #expect(pixel(result, 160, 150) == [20, 20, 20, 255])
        var future = stroke
        future.t0 = 5_000
        future.t1 = 5_400
        let hidden = renderAnnotatedKeyframe(base, keyframe: key(1), strokes: [future], marks: [], events: [])
        #expect(Array(hidden.rgba[(100 * 320 * 4)...]) == Array(base.rgba[(100 * 320 * 4)...]))
        #expect(pixels(base).allSatisfy { $0 == [20, 20, 20, 255] })
    }

    @Test func aGroupedKeyframeShowsEveryMarkDrawnOnItsScreen() throws {
        let base = solid(320, 200, [20, 20, 20, 255])
        // Three strokes across the lower half, drawn long before the keyframe.
        func stroke(_ y: Int32) -> Stroke { Stroke(t0: 100, t1: 300, fw: 320, fh: 200, pts: [1_500, y, 0, 5_000, y, 100, 8_500, y, 200]) }
        let strokes = [stroke(6_000), stroke(7_500), stroke(9_000)]
        var keyframe = key(1)
        keyframe.markId = "m1"
        let marks = [try mark("m1", stroke: 0, frame: keyframe.file), try mark("m2", stroke: 1, frame: keyframe.file), try mark("m3", stroke: 2, frame: "frames/2.png")]
        let annotated = annotateKeyframeMarks(base, keyframe: keyframe, strokes: strokes, marks: marks, events: [])
        let result = stampKeyframeBadge(annotated, keyframe: keyframe)
        func redRows(_ rows: Range<Int>) -> Int {
            rows.filter { y in (0 ..< 320).contains { x in let p = pixel(result, x, y); return p[0] == 255 && p[1] < 80 } }.count
        }
        #expect(redRows(115 ..< 125) > 0 && redRows(145 ..< 155) > 0)
        #expect(redRows(175 ..< 185) == 0, "another keyframe's mark")
        // Shared marks have circled badges, in drawing order.
        #expect(annotated.markBadges.count == 2)
        let foreign = pixels(result).dropFirst(60 * 320).filter { ($0[0], $0[1], $0[2]) != (20, 20, 20) && !($0[0] > $0[1] && $0[0] > $0[2]) }.count
        #expect(foreign > 100, "high-contrast badges beside the ink")
    }

    @Test func aKeyframeIsLabelledByItsNumberAloneInASmallWhiteChip() throws {
        let base = solid(1_280, 800, [120, 130, 140, 255])
        let frame = stampKeyframeBadge(AnnotatedFrame(frame: base), keyframe: key(7))
        let box = try #require(changedBox(frame, base))
        let (x0, y0, x1, y1) = (box[0], box[1], box[2], box[3])
        // k = 800 / 480: the chip sits 5k from the corner (its ring just outside) and is square
        // for one digit: no `#`, no time beside it.
        let k: Float = 800 / 480
        #expect(abs(Float(x0) - 3.6 * k) <= 1.5 && abs(Float(y0) - 3.6 * k) <= 1.5)
        let (w, h) = (Float(x1 - x0 + 1), Float(y1 - y0 + 1))
        #expect(abs(h - 26.8 * k) <= 2, "\(w)x\(h)")
        #expect(abs(w - h) <= 1, "a one-digit chip should be square, got \(w)x\(h)")
        // A white fill with dark digit strokes inside it, and a dark ring around it.
        var inner: [UInt8] = []
        for y in y0 + 4 ..< y1 - 3 {
            for x in x0 + 4 ..< x1 - 3 { inner.append(pixel(frame, x, y)[0]) }
        }
        #expect(inner.filter { $0 > 240 }.count > inner.count / 2)
        #expect(inner.filter { $0 < 40 }.count > 20, "no digit")
        #expect(pixel(frame, x0 + 1, (y0 + y1) / 2)[0] < 40, "no ring")

        // Two digits widen it but keep it small.
        let wide = stampKeyframeBadge(AnnotatedFrame(frame: base), keyframe: key(12))
        let wideBox = try #require(changedBox(wide, base))
        let w12 = Float(wideBox[2] - wideBox[0] + 1)
        #expect(w12 > w && w12 < 2 * h, "\(w12)")
    }

    @Test func theChipMovesToTheTopRightWhenInkOrTheCursorIsTopLeft() throws {
        let base = solid(1_280, 800, [120, 130, 140, 255])
        let inked = stampKeyframeBadge(AnnotatedFrame(frame: base, badgeTopRight: true), keyframe: key(3))
        var keyframe = key(3)
        keyframe.cursor = [0.1, 0.05]
        let pointed = stampKeyframeBadge(AnnotatedFrame(frame: base), keyframe: keyframe)
        for frame in [inked, pointed] {
            let box = try #require(changedBox(frame, base))
            let k: Float = 800 / 480
            #expect(box[0] > 1_200, "chip at x \(box[0])")
            #expect(abs(1_279 - Float(box[2]) - 3.6 * k) <= 1.5)
            #expect(abs(Float(box[1]) - 3.6 * k) <= 1.5)
        }
    }

    @Test func contactSheetChipsAreOneReadableSizeInEveryTile() {
        // Twelve tiles of mixed shapes: every chip is about 24 px whatever the tile's size.
        let dims = [(1_280, 800), (736, 1_600), (930, 975), (1_054, 327)]
        let frames = (1 ... 12).map { i -> (Keyframe, AnnotatedFrame) in
            let (w, h) = dims[i % dims.count]
            return (key(i), AnnotatedFrame(frame: solid(w, h, [120, 130, 140, 255]), badgeTopRight: i % 3 == 0))
        }
        let sheet = renderContactSheet(durationMs: 8_000, frames: frames)
        // Chip pixels are the near-white fill; group them by tile through the gray around them.
        var chips: [[Int]] = []
        for (i, p) in pixels(sheet).enumerated() where p[0] > 240 && p[1] > 240 && p[2] > 240 {
            let (x, y) = (i % sheet.width, i / sheet.width)
            if let c = chips.firstIndex(where: { x + 4 >= $0[0] && x <= $0[2] + 4 && y + 4 >= $0[1] && y <= $0[3] + 4 }) {
                chips[c] = [min(chips[c][0], x), min(chips[c][1], y), max(chips[c][2], x), max(chips[c][3], y)]
            } else {
                chips.append([x, y, x, y])
            }
        }
        #expect(chips.count == 12, "\(chips)")
        for c in chips {
            // The white fill is the chip less its ring: 21.6 px, so about 24 px with the ring.
            let h = c[3] - c[1] + 1
            #expect((20 ... 23).contains(h), "chip fill \(h) px tall: \(c)")
        }
    }

    @Test func contactSheetsLayOutUpToTwelveFrames() {
        for count in [1, 2, 3, 4, 7, 9, 12] {
            for size in [(1_280, 800), (736, 1_600), (930, 975)] {
                let frames = (1 ... count).map { i in (key(i), AnnotatedFrame(frame: solid(size.0, size.1, [UInt8(40 + i * 10), 60, 80, 255]))) }
                let sheet = renderContactSheet(durationMs: 8_000, frames: frames)
                #expect(sheet.width <= Int(sheetMaxEdge) && sheet.height <= Int(sheetMaxEdge), "Sheet \(sheet.width)x\(sheet.height) for count=\(count) size=\(size)")
                #expect(Float(sheet.width) * Float(sheet.height) <= sheetMaxPixels * 1.03, "Sheet \(sheet.width)x\(sheet.height) for count=\(count) size=\(size)")
                let all = pixels(sheet)
                var centroids: [(Float, Float)] = []
                for i in 1 ... count {
                    let color: RenderColor = [UInt8(40 + i * 10), 60, 80, 255]
                    var (sx, sy, n) = (0, 0, 0)
                    for (idx, p) in all.enumerated() where p == color {
                        sx += idx % sheet.width
                        sy += idx / sheet.width
                        n += 1
                    }
                    #expect(n > 500, "Missing card \(i) of \(count)")
                    centroids.append((Float(sx) / Float(max(n, 1)), Float(sy) / Float(max(n, 1))))
                }
                // Reading order: every frame is either to the right on the same row, or on a lower row.
                for j in centroids.indices.dropLast() {
                    let ((x0, y0), (x1, y1)) = (centroids[j], centroids[j + 1])
                    let sameRow = abs(y1 - y0) < 20
                    #expect((sameRow && x1 > x0) || (!sameRow && y1 > y0), "Reading order for count=\(count) size=\(size): \(centroids)")
                }
            }
        }
    }

    @Test func contactSheetsPackMixedAspectsAndFillWidthWithoutLetterboxing() {
        // Mixed aspect ratios like an auto-cropped screen capture: wide strip, landscape, square, tall portrait.
        let dims = [(1_054, 327), (1_183, 837), (1_183, 837), (685, 648), (694, 1_416), (898, 1_416), (898, 1_416)]
        let frames = dims.enumerated().map { idx, d in (key(idx + 1), AnnotatedFrame(frame: solid(d.0, d.1, [UInt8(50 + (idx + 1) * 15), 90, 130, 255]))) }
        let sheet = renderContactSheet(durationMs: 8_000, frames: frames)
        let (w, h, pad) = (sheet.width, sheet.height, sheetPad)
        #expect(sheet.rgba.count == w * h * 4)
        #expect(pixels(sheet).allSatisfy { $0[3] == 255 })
        // Every scanline with a frame in it starts with a frame pixel at x = pad and ends with one
        // at x = w − pad − 1: every row fills the inner width.
        let background: RenderColor = [28, 29, 34, 255]
        var contentRows = 0
        for y in pad ..< h - pad {
            let (left, right) = (pixel(sheet, pad, y) != background, pixel(sheet, w - pad - 1, y) != background)
            guard left || right else { continue }
            #expect(left && right, "Row y=\(y) did not fill full inner width")
            contentRows += 1
            let blank = (pad ..< w - pad).filter { pixel(sheet, $0, y) == background }.count
            #expect(blank <= 5 * sheetGap, "Unexpected blank space (\(blank) px) on scanline y=\(y)")
        }
        #expect(contentRows > h * 4 / 5, "Too many empty scanlines")
    }

    @Test func contactSheetBalancesPerFrameAreaAcrossWideAndTallCrops() {
        // 5 landscape or square crops followed by 3 tall portrait crops.
        let dims: [(Float, Float)] = [(685, 648), (1_183, 837), (1_183, 837), (694, 726), (1_183, 1_095), (694, 1_416), (898, 1_416), (898, 1_416)]
        let aspects = dims.map { $0.0 / $0.1 }
        let rows = planContactSheetRows(aspects)
        var areas = rows.flatMap { row -> [Float] in
            let a = aspects[row].reduce(0, +)
            return aspects[row].map { $0 / (a * a) }
        }
        areas.sort()
        let n = areas.count
        let median = 0.5 * (areas[(n - 1) / 2] + areas[n / 2])
        #expect(areas[0] / median >= 0.55, "Tall crops were crushed: rows=\(rows)")
    }

    @Test func portraitFramesScaleWithoutSmearingLowerRows() {
        // Rows past the frame's width once blended with row `width - 1`.
        var rgba = solid(100, 400, [200, 0, 0, 255]).rgba
        for i in stride(from: 200 * 100 * 4, to: rgba.count, by: 4) { rgba.replaceSubrange(i ..< i + 4, with: [0, 0, 200, 255]) }
        let frame = RgbaFrame(tMs: 0, width: 100, height: 400, rgba: rgba)
        let sheet = drawing(on: solid(100, 400, [0, 0, 0, 255])) { ctx in blitScaled(ctx, frame, CGRect(x: 0, y: 0, width: 100, height: 400), radius: 0) }
        #expect(pixel(sheet, 50, 150) == [200, 0, 0, 255])
        #expect(pixel(sheet, 50, 300) == [0, 0, 200, 255])
        #expect(pixel(sheet, 50, 399) == [0, 0, 200, 255])
    }

    /// Hex also wraps text for its summary image, which Sondine doesn't draw; what stays is that
    /// odd text measures safely and an empty sheet is a real image.
    @Test func unicodeTextAndAnEmptySheetAreSafe() {
        #expect(textWidth("✎ · – “hello” 🦀 漢字 longwordwithoutspaces", size: 16, bold: false) > 0)
        let sheet = renderContactSheet(durationMs: 8_000, frames: [])
        #expect(sheet.width > 0 && sheet.height > 0)
        #expect(sheet.tMs == 8_000)
    }

    /// Hex streams a shared buffer's badge band to save a copy; Swift's frames are values, so what
    /// stays is that stamping is deterministic, leaves the frame it was given alone, and encodes
    /// the same bytes every time.
    @Test func stampingIsDeterministicAndLeavesItsInputAlone() throws {
        for (w, h, index, dodge) in [(320, 240, 1, false), (640, 480, 12, true), (200, 160, 7, false)] {
            let pixelsIn = (0 ..< w * h * 4).map { UInt8(($0 * 29 + 13) % 251) }
            let cached = AnnotatedFrame(frame: RgbaFrame(tMs: 1_000, width: w, height: h, rgba: pixelsIn), badgeTopRight: dodge)
            let kf = Keyframe(index: index, t: 1_000, reason: .click, file: String(format: "frames/frame-%02d.png", index), event: "tap")
            let once = try encodePNG(stampKeyframeBadges([(kf, cached)])[0])
            let again = try encodePNG(stampKeyframeBadge(cached, keyframe: kf))
            #expect(once == again, "size=\(w)x\(h) index=\(index) dodge=\(dodge)")
            #expect(cached.frame.rgba == pixelsIn)
            #expect(once != (try encodePNG(cached.frame)))
        }
    }

    // MARK: mark_badges.rs

    @Test func badgesSurviveJpegWithHighContrast() throws {
        let base = solid(160, 80, [80, 80, 80, 255])
        let stamped = drawing(on: base) { ctx in stampMarkBadges(ctx, [[0.25, 0.5], [0.75, 0.5]], in: CGRect(x: 0, y: 0, width: 160, height: 80)) }
        let decoded = try #require(decodeImage(try encodeContactSheet(stamped)))
        // Bright circle and dark glyph or ring pixels stay distinct after q80.
        for cx in [29, 109] {
            var (bright, dark) = (0, 0)
            for y in 18 ..< 40 {
                for x in cx - 10 ..< cx + 10 {
                    let value = pixel(decoded, x, y)[0]
                    bright += value > 220 ? 1 : 0
                    dark += value < 50 ? 1 : 0
                }
            }
            #expect(bright > 100 && dark > 30, "\(bright) bright, \(dark) dark")
        }
    }

    // MARK: sheet_layout.rs

    @Test func overflowRowsCoverEveryFrameOnce() {
        let rows = planContactSheetRows([Float](repeating: 1.6, count: 25))
        #expect(rows.flatMap { Array($0) } == Array(0 ..< 25))
    }

    // MARK: contact_sheet.rs

    /// Hex's sheet is WebP and pastes as PNG; Sondine's is JPEG q80, keyframes JPEG or PNG. Both
    /// decode at their size, carry no Exif, TIFF or GPS, and garbage is refused.
    @Test func bothImageFormatsDecodeAndCarryNoMetadata() throws {
        let frame = RgbaFrame(tMs: 0, width: 32, height: 24, rgba: Array([[UInt8]](repeating: [240, 240, 240, 255], count: 32 * 24).joined()))
        let png = try encodePNG(frame)
        #expect(png.starts(with: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]))
        let jpeg = try encodeContactSheet(frame)
        #expect(jpeg.starts(with: [0xFF, 0xD8, 0xFF]))
        for data in [png, jpeg] {
            let decoded = try #require(decodeImage(data))
            #expect((decoded.width, decoded.height) == (32, 24))
            let source = try #require(CGImageSourceCreateWithData(data as CFData, nil))
            let properties = try #require(CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any])
            #expect(properties[kCGImagePropertyExifDictionary] == nil)
            #expect(properties[kCGImagePropertyTIFFDictionary] == nil)
            #expect(properties[kCGImagePropertyGPSDictionary] == nil)
        }
        #expect(decodeImage(Data("not an image".utf8)) == nil)
    }

    // MARK: sketch.rs

    @Test func outlineIsClosedFiniteAndHasCapsAndTaper() {
        let options = FreehandOptions(size: 10, thinning: 0, streamline: 0)
        #expect(freehandOutline([], options: options).isEmpty)
        for points: [InkPoint] in [[InkPoint(0, 0)], [InkPoint](repeating: InkPoint(0, 0), count: 4), [InkPoint(0, 0), InkPoint(100, 0)], [InkPoint(0, 0), InkPoint(50, 0), InkPoint(1, 1)]] {
            let outline = freehandOutline(points, options: options)
            #expect(outline.count > 10)
            #expect(outline.first == outline.last)
            #expect(outline.allSatisfy { $0.x.isFinite && $0.y.isFinite })
        }
        let line = [InkPoint(0, 0), InkPoint(100, 0)]
        let b = inkBounds(freehandOutline(line, options: options))
        #expect(b[0] < -4 && b[2] > 104 && b[1] <= -4.9 && b[3] >= 4.9)
        var taperedOptions = options
        taperedOptions.taperStart = true
        taperedOptions.taperEnd = true
        let tapered = freehandOutline(line, options: taperedOptions)
        #expect(abs(tapered[0].y) < 0.1)
        #expect(tapered.contains(InkPoint(100, 0)))
    }
}

// MARK: zoom.rs

private func transcript(_ words: [(String, UInt64)]) -> TranscriptData {
    TranscriptData(source: "test", words: words.map { WordTiming(t0: $0.1, t1: $0.1 + 200, text: $0.0) })
}

@Suite struct ZoomTests {
    @Test func saidStaysSilentInAPauseBetweenTimedWords() {
        var t = transcript([("Move", 1_000), ("here.", 6_000)])
        t.segments = [TranscriptSegment(t0: 1_000, t1: 6_200, text: "Move here.")]
        #expect(saidBetween(t, from: 900, to: 1_300) == "Move")
        #expect(saidBetween(t, from: 2_000, to: 4_000) == "")
        t.words = []
        #expect(saidBetween(t, from: 2_000, to: 4_000) == "Move here.")
    }

    @Test func phrasesAndTimesResolve() throws {
        let t = transcript([("but,", 9_000), ("the", 9_300), ("Width", 9_500), ("changes.", 9_800)])
        #expect(try resolveMoment(t, "width changes") == 9_500)
        #expect(try resolveMoment(t, "0:12") == 12_000)
        #expect(throws: ZoomError.self) { try resolveMoment(t, "tabular numbers") }
    }

    @Test func phrasesMatchAcrossMultiwordAndPunctuationEntries() {
        let cases: [([(String, UInt64)], String)] = [
            ([("Click", 1_000), ("on", 1_300), ("Save the", 5_000), ("file", 5_400)], "save the file"),
            ([("Select", 1_000), ("the", 1_300), ("button", 5_000), (",", 5_200), ("then", 5_400)], "button then"),
        ]
        for (words, phrase) in cases {
            #expect(findPhraseMs(transcript(words), phrase) == 5_000, "\(phrase)")
        }
    }

    @Test func windowLeansAfterTheMomentAndStaysInside() {
        #expect(zoomWindow(atMs: 10_000, spanMs: 2_000, durationMs: 25_000) == (9_500, 11_500))
        #expect(zoomWindow(atMs: 200, spanMs: 2_000, durationMs: 25_000) == (0, 2_000))
        #expect(zoomWindow(atMs: 24_800, spanMs: 2_000, durationMs: 25_000) == (23_000, 25_000))
        #expect(sampleTimes(from: 1_000, to: 2_000, count: 3) == [1_000, 1_500, 2_000])
        #expect(zoomClock(61_234) == "1:01.234")
    }

    @Test func aMarkWindowIsCentredOnTheMarkAndHoldsAllOfIt() {
        #expect(markWindow(t0: 9_322, t1: 10_908, spanMs: 2_000, durationMs: 13_400) == (8_822, 11_408))
        #expect(markWindow(t0: 6_661, t1: 7_182, spanMs: 2_000, durationMs: 13_400) == (5_921, 7_921))
        #expect(markWindow(t0: 200, t1: 400, spanMs: 2_000, durationMs: 13_400) == (0, 2_000))
        #expect(markWindow(t0: 13_000, t1: 13_300, spanMs: 2_000, durationMs: 13_400) == (11_400, 13_400))
    }

    /// Hex decodes its fixture movie for these; here the plan says which times get decoded.
    @Test func aSingleFrameZoomShowsTheMomentAskedFor() throws {
        let t = transcript([])
        #expect(try planZoom(focus: .at("0.5"), spanMs: 2_000, count: 1, durationMs: 1_000, transcript: t).times == [500])
        #expect(try planZoom(focus: .at("0.8"), spanMs: 2_000, count: 1, durationMs: 1_000, transcript: t).times == [800])
    }

    @Test func singleFrameZoomsAtDifferentMomentsKeepTheirOwnFile() throws {
        let t = transcript([])
        let frame = solid(64, 40, [90, 90, 90, 255])
        func sheet(_ at: String) throws -> ZoomSheet {
            let plan = try planZoom(focus: .at(at), spanMs: 2_000, count: 1, durationMs: 1_000, transcript: t)
            let frames = plan.times.map { RgbaFrame(tMs: $0, width: frame.width, height: frame.height, rgba: frame.rgba) }
            return try renderZoom(plan: plan, frames: frames, strokes: [], marks: [], events: [], transcript: t)
        }
        let (first, second, again) = (try sheet("0.25"), try sheet("0.5"), try sheet("0.25"))
        #expect(first.fileName != second.fileName)
        #expect(again.fileName == first.fileName)
        #expect(first.image == again.image)
        #expect(first.image != second.image, "each cell shows its own time")
    }

    @Test func cellsBeforeALateVideoKeepTheirOwnTimes() throws {
        let plan = try planZoom(focus: .at("0.5"), spanMs: 2_000, count: 7, durationMs: 1_500, transcript: transcript([]))
        #expect(plan.times == [0, 250, 500, 750, 1_000, 1_250, 1_500])
    }

    @Test func aZoomedClickAppearsOnlyOnceItHappens() throws {
        let t = transcript([])
        func image(_ at: String, _ events: [InteractionEvent]) throws -> RgbaFrame {
            let plan = try planZoom(focus: .at(at), spanMs: 2_000, count: 1, durationMs: 1_000, transcript: t)
            let frames = plan.times.map { solidFrame(480, 300, [200, 200, 200, 255], tMs: $0) }
            return try renderZoom(plan: plan, frames: frames, strokes: [], marks: [], events: events, transcript: t).image
        }
        let click = InteractionEvent.click(t: 750, x: 0.5, y: 0.5, button: "left")
        #expect(try image("0.5", []) == (try image("0.5", [click])), "the click shows 250 ms early")
        #expect(try image("0.75", []) != (try image("0.75", [click])), "the click is missing when it happens")
    }

    @Test func aZoomSheetHasThreeLandscapeOrFourPortraitCellsToARow() {
        let landscape = renderZoomSheet((0 ..< 5).map { _ in solid(960, 600, [90, 90, 90, 255]) })
        #expect(landscape.width == 12 * 2 + 480 * 3 + 10 * 2)
        #expect(landscape.height == 12 * 2 + 300 * 2 + 10)
        let portrait = renderZoomSheet((0 ..< 4).map { _ in solid(600, 1_200, [90, 90, 90, 255]) })
        #expect(portrait.width == 12 * 2 + 300 * 4 + 10 * 3)
        #expect(renderZoomSheet([]).width == 640)
    }
}

// MARK: Frame decoder

/// Writes `colors.count` frames of 160 × 96, one solid sRGB colour each, at 10 fps, tagged
/// Rec. 709 as the film's writer tags them.
private func writeFilm(_ url: URL, colors: [[UInt8]]) async throws {
    let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
    let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
        AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: 160, AVVideoHeightKey: 96,
        AVVideoColorPropertiesKey: [
            AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2,
            AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2,
            AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2,
        ],
    ])
    input.expectsMediaDataInRealTime = false
    let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey as String: 160, kCVPixelBufferHeightKey as String: 96,
    ])
    writer.add(input)
    #expect(writer.startWriting())
    writer.startSession(atSourceTime: .zero)
    for (index, color) in colors.enumerated() {
        while !input.isReadyForMoreMediaData { try await Task.sleep(for: .milliseconds(5)) }
        var made: CVPixelBuffer?
        CVPixelBufferCreate(kCFAllocatorDefault, 160, 96, kCVPixelFormatType_32BGRA, nil, &made)
        let buffer = try #require(made)
        CVPixelBufferLockBaseAddress(buffer, [])
        let base = try #require(CVPixelBufferGetBaseAddress(buffer)).assumingMemoryBound(to: UInt8.self)
        let row = CVPixelBufferGetBytesPerRow(buffer)
        for y in 0 ..< 96 {
            for x in 0 ..< 160 {
                let p = base + y * row + x * 4
                (p[0], p[1], p[2], p[3]) = (color[2], color[1], color[0], 255)
            }
        }
        CVPixelBufferUnlockBaseAddress(buffer, [])
        CVBufferSetAttachment(buffer, kCVImageBufferCGColorSpaceKey, try #require(CGColorSpace(name: CGColorSpace.sRGB)), .shouldPropagate)
        #expect(adaptor.append(buffer, withPresentationTime: CMTime(value: CMTimeValue(index), timescale: 10)))
    }
    input.markAsFinished()
    writer.endSession(atSourceTime: CMTime(value: CMTimeValue(colors.count), timescale: 10))
    await writer.finishWriting()
    #expect(writer.status == .completed)
}

/// Whether the frame's centre is `color`, give or take H.264; the centre, for the message.
private func near(_ frame: RgbaFrame, _ color: [UInt8]) -> (Bool, RenderColor) {
    let p = pixel(frame, frame.width / 2, frame.height / 2)
    return ((0 ..< 3).allSatisfy { abs(Int(p[$0]) - Int(color[$0])) <= 28 }, p)
}

@Suite struct FrameDecoderTests {
    @Test func framesComeFromTheirPieceAndAGapShowsTheLastFrameBeforeIt() async throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "sondine-annotate-decoder-\(UUID().uuidString)")
        try FilmFolder.create(folder)
        defer { try? FileManager.default.removeItem(at: folder) }
        let first: [[UInt8]] = [[230, 30, 30], [30, 230, 30], [30, 30, 230], [230, 230, 30], [230, 30, 230]]
        let second: [[UInt8]] = [[30, 230, 230], [240, 240, 240], [20, 20, 20]]
        try await writeFilm(folder.appending(path: "a.mp4"), colors: first)
        try await writeFilm(folder.appending(path: "b.mp4"), colors: second)
        let start: UInt64 = 5_000_000_000
        let pieces = [
            FilmPiece(file: "a.mp4", kind: .filmed, startNs: start, durationMs: 500, width: 160, height: 96, fps: 10),
            // Paused from 0.5 s to 2 s.
            FilmPiece(file: "b.mp4", kind: .filmed, startNs: start + 2_000_000_000, durationMs: 300, width: 160, height: 96, fps: 10),
            FilmPiece(file: "missing.mp4", kind: .filmed, startNs: start + 3_000_000_000, durationMs: 300, width: 160, height: 96, fps: 60, error: "failed"),
        ]
        let times: [UInt64] = [0, 150, 250, 1_200, 2_000, 2_150, 9_000]
        let frames = try decodeFilmFrames(atMs: times, annotationStartNs: start, pieces: pieces, folder: folder)
        #expect(frames.map(\.tMs) == times)
        #expect(frames.allSatisfy { $0.width == 160 && $0.height == 96 })
        #expect(near(frames[0], first[0]).0, "\(near(frames[0], first[0]).1)")
        #expect(near(frames[1], first[1]).0, "\(near(frames[1], first[1]).1)")
        #expect(near(frames[2], first[2]).0, "\(near(frames[2], first[2]).1)")
        // In the gap: the last frame of the first piece; past the end: the last of the last.
        #expect(near(frames[3], first[4]).0, "\(near(frames[3], first[4]).1)")
        #expect(near(frames[4], second[0]).0, "\(near(frames[4], second[0]).1)")
        #expect(near(frames[5], second[1]).0, "\(near(frames[5], second[1]).1)")
        #expect(near(frames[6], second[2]).0, "\(near(frames[6], second[2]).1)")
        // Before the film: its first frame; a smaller decode on request.
        let early = try decodeFilmFrames(atMs: [0], annotationStartNs: start - 1_000_000_000, pieces: pieces, folder: folder, maxEdge: 80)
        #expect(near(early[0], first[0]).0, "\(near(early[0], first[0]).1)")
        #expect(early[0].width == 80)
        #expect(throws: FrameDecoderError.noPieces) { try decodeFilmFrames(atMs: [0], annotationStartNs: start, pieces: [pieces[2]], folder: folder) }
    }
}
