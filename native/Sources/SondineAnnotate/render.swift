// Ported from Hex (github.com/anomalyco/hex, MIT, Copyright (c) 2026 Christopher Langton):
// crates/capture/src/render.rs, crates/capture/src/render/mark_badges.rs and sketch.rs's
// `freehand_outline` (`FreehandOptions`, `smooth_closed_polygon`), at commit 2bf034f.
// See HEX-LICENSE and UPSTREAM.md beside this file.
//
// Departures (ADR 065): Hex rasterizes on the CPU; here Core Graphics draws over the frame's
// RGBA bytes, with Hex's geometry, sizes and colours, and its freehand outline filled with the
// non-zero rule. Images are JPEG or PNG through ImageIO, not WebP. Hex's laser, phone touch trails
// and long presses have no counterpart in Sondine and are not drawn.

import CoreGraphics
import CoreText
import Foundation
import ImageIO

// MARK: Colours

/// An sRGB colour, straight alpha, 0–255 each.
public typealias RenderColor = SIMD4<UInt8>

enum RenderPalette {
    /// The ink, #ff3b30.
    static let red: RenderColor = [255, 59, 48, 255]
    static let white: RenderColor = [255, 255, 255, 255]
    static let chipRing: RenderColor = [16, 17, 20, 230]
    static let chipFill: RenderColor = [250, 250, 252, 255]
    static let chipInk: RenderColor = [16, 17, 20, 255]
    static let clickBlue: RenderColor = [0, 136, 255, 255]
}

/// Where the vertical middle of a digit sits below the top of its text, as a fraction of the
/// font size (Helvetica Neue through Core Text).
let digitMiddle: Float = 0.59

func opacity(_ color: RenderColor, _ alpha: Float) -> RenderColor {
    var c = color
    c.w = UInt8((Float(color.w) * min(max(alpha, 0), 1)).rounded())
    return c
}

var renderColorSpace: CGColorSpace { CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB() }

func cgColor(_ c: RenderColor) -> CGColor {
    CGColor(colorSpace: renderColorSpace, components: [CGFloat(c.x) / 255, CGFloat(c.y) / 255, CGFloat(c.z) / 255, CGFloat(c.w) / 255])
        ?? CGColor(gray: 0, alpha: 1)
}

// MARK: Canvas

func isValidFrame(_ frame: RgbaFrame) -> Bool {
    frame.width > 0 && frame.height > 0 && frame.rgba.count == frame.width * frame.height * 4
}

/// A frame of `width × height` filled with `color`.
func solidFrame(_ width: Int, _ height: Int, _ color: RenderColor, tMs: UInt64 = 0) -> RgbaFrame {
    let count = max(width, 0) * max(height, 0) * 4
    var pattern = [color.x, color.y, color.z, color.w]
    let rgba = [UInt8](unsafeUninitializedCapacity: count) { buffer, initialized in
        if let base = buffer.baseAddress, count > 0 { memset_pattern4(base, &pattern, count) }
        initialized = count
    }
    return RgbaFrame(tMs: tMs, width: width, height: height, rgba: rgba)
}

/// Draws on a copy of `frame` with Core Graphics: top-left origin, pixels as units, sRGB,
/// antialiased. A frame with transparency is premultiplied for the drawing and back after.
func drawing(on frame: RgbaFrame, tMs: UInt64? = nil, _ body: (CGContext) -> Void) -> RgbaFrame {
    guard isValidFrame(frame) else { return frame }
    var bytes = frame.rgba
    let opaque = bytes.withUnsafeBytes { raw in
        !raw.bindMemory(to: UInt32.self).contains { $0 & 0xFF00_0000 != 0xFF00_0000 }
    }
    if !opaque {
        for i in stride(from: 0, to: bytes.count, by: 4) {
            let a = UInt32(bytes[i + 3])
            for c in 0 ..< 3 { bytes[i + c] = UInt8((UInt32(bytes[i + c]) * a + 127) / 255) }
        }
    }
    // Pixels the drawing leaves alone get their own bytes back, not a premultiplied round trip.
    let premultiplied = opaque ? [] : bytes
    let (w, h) = (frame.width, frame.height)
    bytes.withUnsafeMutableBytes { raw in
        guard let ctx = CGContext(
            data: raw.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
            space: renderColorSpace, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
        ) else { return }
        ctx.translateBy(x: 0, y: CGFloat(h))
        ctx.scaleBy(x: 1, y: -1)
        ctx.setShouldAntialias(true)
        ctx.setAllowsAntialiasing(true)
        ctx.interpolationQuality = .high
        ctx.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
        body(ctx)
        ctx.flush()
    }
    if !opaque {
        for i in stride(from: 0, to: bytes.count, by: 4) {
            if bytes[i ..< i + 4] == premultiplied[i ..< i + 4] {
                for c in 0 ..< 4 { bytes[i + c] = frame.rgba[i + c] }
                continue
            }
            let a = UInt32(bytes[i + 3])
            guard a > 0, a < 255 else { continue }
            for c in 0 ..< 3 { bytes[i + c] = UInt8(min((UInt32(bytes[i + c]) * 255 + a / 2) / a, 255)) }
        }
    }
    return RgbaFrame(tMs: tMs ?? frame.tMs, width: w, height: h, rgba: bytes)
}

/// The frame as a `CGImage`, straight alpha (or none when `opaque`), sRGB.
func cgImage(_ frame: RgbaFrame, opaque: Bool = false) -> CGImage? {
    guard isValidFrame(frame), let provider = CGDataProvider(data: Data(frame.rgba) as CFData) else { return nil }
    let alpha: CGImageAlphaInfo = opaque ? .noneSkipLast : .last
    return CGImage(
        width: frame.width, height: frame.height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: frame.width * 4,
        space: renderColorSpace, bitmapInfo: CGBitmapInfo(rawValue: alpha.rawValue | CGBitmapInfo.byteOrder32Big.rawValue),
        provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent
    )
}

// MARK: Shapes

func fillRounded(_ ctx: CGContext, _ rect: CGRect, radius: CGFloat, _ color: RenderColor) {
    guard rect.width > 0, rect.height > 0 else { return }
    let r = max(0, min(radius, rect.width * 0.5, rect.height * 0.5))
    ctx.setFillColor(cgColor(color))
    ctx.addPath(CGPath(roundedRect: rect, cornerWidth: r, cornerHeight: r, transform: nil))
    ctx.fillPath()
}

func fillCircle(_ ctx: CGContext, _ center: InkPoint, _ radius: Float, _ color: RenderColor) {
    guard radius > 0 else { return }
    ctx.setFillColor(cgColor(color))
    ctx.fillEllipse(in: CGRect(x: CGFloat(center.x - radius), y: CGFloat(center.y - radius), width: CGFloat(radius * 2), height: CGFloat(radius * 2)))
}

func strokeRing(_ ctx: CGContext, _ center: InkPoint, _ radius: Float, thickness: Float, _ color: RenderColor) {
    ctx.setStrokeColor(cgColor(color))
    ctx.setLineWidth(CGFloat(thickness))
    ctx.strokeEllipse(in: CGRect(x: CGFloat(center.x - radius), y: CGFloat(center.y - radius), width: CGFloat(radius * 2), height: CGFloat(radius * 2)))
}

/// A closed polygon, filled with the non-zero winding rule as Hex fills it.
func fillPolygon(_ ctx: CGContext, _ points: [InkPoint], _ color: RenderColor) {
    guard points.count >= 3, points.allSatisfy({ $0.x.isFinite && $0.y.isFinite }) else { return }
    ctx.setFillColor(cgColor(color))
    ctx.beginPath()
    ctx.addLines(between: points.map { CGPoint(x: CGFloat($0.x), y: CGFloat($0.y)) })
    ctx.closePath()
    ctx.fillPath(using: .winding)
}

/// `src` scaled into `rect`, clipped to a rounded rectangle of `radius`.
func blitScaled(_ ctx: CGContext, _ src: RgbaFrame, _ rect: CGRect, radius: CGFloat) {
    guard rect.width > 0, rect.height > 0, let image = cgImage(src) else { return }
    ctx.saveGState()
    let r = max(0, min(radius, rect.width * 0.5, rect.height * 0.5))
    ctx.addPath(CGPath(roundedRect: rect, cornerWidth: r, cornerHeight: r, transform: nil))
    ctx.clip()
    ctx.interpolationQuality = .high
    ctx.translateBy(x: rect.minX, y: rect.maxY)
    ctx.scaleBy(x: 1, y: -1)
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: rect.width, height: rect.height))
    ctx.restoreGState()
}

// MARK: Text

private func textLine(_ text: String, size: Float, bold: Bool, color: RenderColor = RenderPalette.white) -> (CTLine, CTFont) {
    let font = CTFontCreateWithName((bold ? "HelveticaNeue-Bold" : "HelveticaNeue") as CFString, CGFloat(size), nil)
    let attributes: [NSAttributedString.Key: Any] = [
        NSAttributedString.Key(kCTFontAttributeName as String): font,
        NSAttributedString.Key(kCTForegroundColorAttributeName as String): cgColor(color),
    ]
    return (CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attributes)), font)
}

/// The typographic width of `text` in Helvetica Neue.
func textWidth(_ text: String, size: Float, bold: Bool) -> Float {
    guard !text.isEmpty, size > 0 else { return 0 }
    return Float(CTLineGetTypographicBounds(textLine(text, size: size, bold: bold).0, nil, nil, nil))
}

/// `text` with the top of its line at `(x, y)`, rounded to whole pixels as Hex places its mask.
func drawText(_ ctx: CGContext, _ text: String, x: Float, y: Float, size: Float, _ color: RenderColor, bold: Bool) {
    guard !text.isEmpty, size > 0 else { return }
    let (line, font) = textLine(text, size: size, bold: bold, color: color)
    ctx.saveGState()
    ctx.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
    ctx.textPosition = CGPoint(x: CGFloat(x.rounded()), y: CGFloat(y.rounded()) + CTFontGetAscent(font))
    CTLineDraw(line, ctx)
    ctx.restoreGState()
}

// MARK: Keyframes

/// A keyframe with its ink drawn, and what its badges need: the top-left corners of its marks
/// when it shows two or more (Hex's `mark_badges`), and whether its number moves to the top-right
/// corner (Hex's `badge_top_right`). Badges are stamped after any resize, so a sheet keeps them
/// readable.
public struct AnnotatedFrame: Sendable, Equatable {
    public var frame: RgbaFrame
    /// `[x, y]` in `0...1` of each shown mark, numbered ①②③ in this order.
    public var markBadges: [[Float]]
    public var badgeTopRight: Bool

    public init(frame: RgbaFrame, markBadges: [[Float]] = [], badgeTopRight: Bool = false) {
        self.frame = frame
        self.markBadges = markBadges
        self.badgeTopRight = badgeTopRight
    }
}

/// Sizes for a frame of `w × h` pixels: `(k, strokeSize, pinScale)`. Tuned for ~1280×800 screen
/// frames.
public func annotationSizes(_ w: Float, _ h: Float) -> (k: Float, size: Float, pinScale: Float) {
    let k = min(max(max(min(w, h) / 800, max(w, h) / 1_280), 1), 2)
    let size = min(max(min(w, h) * 0.0065, 4.2), 6) * k
    return (k, size, min(max(max(w, h) / 1_280, 0.75), 2.5))
}

/// Whether `mark` belongs to `keyframe`: by its id, or by sharing its file.
func markIsOnKeyframe(_ mark: Mark, _ keyframe: Keyframe) -> Bool {
    keyframe.markId == mark.id || (!keyframe.file.isEmpty && mark.frame == keyframe.file)
}

/// Whether a keyframe is drawn with ink: a mark of its screen, or a stroke of its moment that
/// belongs to no mark (as `annotateKeyframeMarks` draws them).
func keyframeShowsInk(_ keyframe: Keyframe, strokes: [Stroke], marks: [Mark]) -> Bool {
    if !marksShown(on: keyframe, marks).isEmpty { return true }
    let t = keyframe.t
    return strokes.indices.contains { index in
        let stroke = strokes[index]
        return !marks.contains { $0.strokes.contains(index) } && stroke.t0 <= t && (t >= stroke.t1 ? t - stroke.t1 : 0) <= markGapMs
    }
}

/// The inked marks a keyframe draws (every mark of its screen's group), in drawing order.
func marksShown(on keyframe: Keyframe, _ marks: [Mark]) -> [Mark] {
    marks.enumerated()
        .filter { !$0.element.strokes.isEmpty && markIsOnKeyframe($0.element, keyframe) }
        .sorted { $0.element.t0 < $1.element.t0 || ($0.element.t0 == $1.element.t0 && $0.offset < $1.offset) }
        .map(\.element)
}

/// Draws a keyframe's ink and the click it shows, as Hex's `annotate_keyframe_marks_in_place`:
/// the marks of its screen whole, else strokes of its moment up to its time; a pin's disc; a
/// ring where a click landed within 600 ms. Badges are left for `stampKeyframeBadge`.
public func annotateKeyframeMarks(_ base: RgbaFrame, keyframe: Keyframe, strokes: [Stroke], marks: [Mark], events: [InteractionEvent]) -> AnnotatedFrame {
    let w = Float(base.width)
    let h = Float(base.height)
    guard isValidFrame(base) else { return AnnotatedFrame(frame: base) }
    let (k, size, pinScale) = annotationSizes(w, h)
    let t = keyframe.t
    let shown = marksShown(on: keyframe, marks)
    let markBadges = shown.count < 2 ? [] : shown.map { [$0.boxNorm[0], $0.boxNorm[1]] }
    func lateBy(_ t1: UInt64) -> UInt64 { t >= t1 ? t - t1 : 0 }
    let click: [Float]? = events.compactMap { event -> (UInt64, [Float])? in
        guard case let .click(ct, x, y, _) = event else { return nil }
        let delta = ct > t ? ct - t : t - ct
        return delta <= 600 ? (delta, [x, y]) : nil
    }.min { $0.0 < $1.0 }?.1
    let focus = (keyframe.cursor.flatMap { $0.count >= 2 ? [$0[0], $0[1]] : nil }) ?? click

    let frame = drawing(on: base, tMs: t) { ctx in
        for (index, stroke) in strokes.enumerated() {
            let belongs = shown.contains { $0.strokes.contains(index) }
            let active = belongs
                || (shown.isEmpty && !marks.contains { $0.strokes.contains(index) } && stroke.t0 <= t && lateBy(stroke.t1) <= markGapMs)
            guard active else { continue }
            let points = stroke.timedPoints.filter { belongs || $0.tMs <= t }.map { InkPoint($0.x * w, $0.y * h) }
            if let number = stroke.pin {
                if let point = points.first { drawPin(ctx, point, number: number, scale: pinScale) }
            } else if !points.isEmpty {
                fillPolygon(ctx, freehandOutline(points, options: FreehandOptions(size: size)), RenderPalette.red)
            }
        }
        if let p = focus, p.allSatisfy(\.isFinite), keyframe.reason == .click || (click != nil && keyframe.reason != .laser) {
            drawClickRipple(ctx, InkPoint(p[0] * w, p[1] * h), k: k)
        }
    }

    func inTopLeft(_ p: [Float]) -> Bool { p[0] < 0.30 && p[1] < 0.18 }
    func inTopRight(_ p: [Float]) -> Bool { p[0] > 0.70 && p[1] < 0.18 }
    let strokeInTopLeft = strokes.enumerated().contains { index, s in
        (shown.contains { $0.strokes.contains(index) } || (shown.isEmpty && s.t0 <= t && lateBy(s.t1) <= markGapMs))
            && s.timedPoints.contains { $0.tMs <= t && inTopLeft([$0.x, $0.y]) }
    }
    let busyTopLeft = focus.map(inTopLeft) == true || strokeInTopLeft
    let busyTopRight = focus.map(inTopRight) == true
    return AnnotatedFrame(frame: frame, markBadges: markBadges, badgeTopRight: busyTopLeft && !busyTopRight)
}

/// The keyframe as Hex's `render_annotated_keyframe` draws it: its ink, its marks' ①②③ and its
/// number.
public func renderAnnotatedKeyframe(_ base: RgbaFrame, keyframe: Keyframe, strokes: [Stroke], marks: [Mark], events: [InteractionEvent]) -> RgbaFrame {
    stampKeyframeBadge(annotateKeyframeMarks(base, keyframe: keyframe, strokes: strokes, marks: marks, events: events), keyframe: keyframe)
}

/// The badges of a keyframe image: its marks' ①②③ and its number in a small white chip at the
/// top-left corner (top-right when ink, a click or the cursor is there). Hex's
/// `stamp_keyframe_badges` for one frame.
public func stampKeyframeBadge(_ annotated: AnnotatedFrame, keyframe: Keyframe) -> RgbaFrame {
    let frame = annotated.frame
    guard isValidFrame(frame) else { return frame }
    let (w, h) = (Float(frame.width), Float(frame.height))
    let badgeK = max(min(h / 480, w / 280), 0.45)
    return drawing(on: frame) { ctx in
        let rect = CGRect(x: 0, y: 0, width: CGFloat(w), height: CGFloat(h))
        stampMarkBadges(ctx, annotated.markBadges, in: rect)
        drawKeyframeBadge(ctx, rect, keyframe: keyframe, k: badgeK, dodgeTopRight: annotated.badgeTopRight)
    }
}

/// Every keyframe image with its badges.
public func stampKeyframeBadges(_ frames: [(Keyframe, AnnotatedFrame)]) -> [RgbaFrame] {
    frames.map { stampKeyframeBadge($0.1, keyframe: $0.0) }
}

/// The keyframe's number, bold black on a small white rounded square with a thin dark ring,
/// inset from the top-left corner of `rect` (top-right when dodging). `k` 1 is a 24 px square.
func drawKeyframeBadge(_ ctx: CGContext, _ rect: CGRect, keyframe: Keyframe, k: Float, dodgeTopRight: Bool) {
    let (rx, ry, rw, rh) = (Float(rect.minX), Float(rect.minY), Float(rect.width), Float(rect.height))
    guard rw > 0, rh > 0 else { return }
    let k = max(k, 0.45)
    let label = String(keyframe.index)
    let size = 16 * k
    let textW = textWidth(label, size: size, bold: true)
    let h = size * 1.5
    let w = max(textW + size * 0.62, h)
    let inset = 5 * k
    let ring = max(1.4 * k, 1)
    let radius = size * 0.3
    let cursorTopLeft = keyframe.cursor.map { $0.count >= 2 && $0[0] < 0.30 && $0[1] < 0.18 } ?? false
    let dodge = dodgeTopRight || cursorTopLeft
    let x = dodge ? max(rx + rw - w - inset, rx + inset) : rx + inset
    let y = ry + inset
    fillRounded(ctx, CGRect(x: CGFloat(x - ring), y: CGFloat(y - ring), width: CGFloat(w + 2 * ring), height: CGFloat(h + 2 * ring)), radius: CGFloat(radius + ring), RenderPalette.chipRing)
    fillRounded(ctx, CGRect(x: CGFloat(x), y: CGFloat(y), width: CGFloat(w), height: CGFloat(h)), radius: CGFloat(radius), RenderPalette.chipFill)
    drawText(ctx, label, x: x + (w - textW) * 0.5, y: y + h * 0.5 - size * digitMiddle, size: size, RenderPalette.chipInk, bold: true)
}

/// The ①②③ of a keyframe's marks inside `rect`, stamped after any resize so they keep their
/// size. Nearby marks step aside so no number covers another.
func stampMarkBadges(_ ctx: CGContext, _ badges: [[Float]], in rect: CGRect) {
    let (x, y, w, h) = (Float(rect.minX), Float(rect.minY), Float(rect.width), Float(rect.height))
    let radius = min(11, min(w, h) * 0.2)
    var centers: [InkPoint] = []
    for (i, badge) in badges.enumerated() where badge.count >= 2 {
        let (nx, ny) = (badge[0], badge[1])
        var point = InkPoint(
            x + min(max(nx * w - radius, radius + 2), max(w - radius - 2, radius + 2)),
            y + min(max(ny * h - radius, radius + 2), max(h - radius - 2, radius + 2))
        )
        let step = radius * 2 + 4
        for _ in badges.indices {
            if centers.allSatisfy({ distance($0, point) >= step }) { break }
            point.x += step
            if point.x > x + w - radius - 2 {
                point.x = x + radius + 2
                point.y = min(point.y + step, y + h - radius - 2)
            }
        }
        centers.append(point)
        fillCircle(ctx, point, radius + 1.5, RenderPalette.chipInk)
        fillCircle(ctx, point, radius, RenderPalette.chipFill)
        let label = String(i + 1)
        var size = radius * 1.4
        size *= min(radius * 1.6 / max(textWidth(label, size: size, bold: true), 1), 1)
        let width = textWidth(label, size: size, bold: true)
        drawText(ctx, label, x: point.x - width * 0.5, y: point.y - size * digitMiddle, size: size, RenderPalette.chipInk, bold: true)
    }
}

func drawPin(_ ctx: CGContext, _ point: InkPoint, number: UInt32, scale: Float) {
    let label = String(number)
    let radius = 13 * scale
    fillCircle(ctx, point, radius + 2.5 * scale, RenderPalette.white)
    fillCircle(ctx, point, radius, RenderPalette.red)
    var size = 16 * scale
    let first = textWidth(label, size: size, bold: true)
    if first > radius * 1.65 { size *= radius * 1.65 / first }
    let width = textWidth(label, size: size, bold: true)
    drawText(ctx, label, x: point.x - width * 0.5, y: point.y - size * 0.58, size: size, RenderPalette.white, bold: true)
}

/// Where a click landed, without hiding what's under it: a thin translucent ring with a hairline
/// white edge and a small centre dot. No fill.
func drawClickRipple(_ ctx: CGContext, _ p: InkPoint, k: Float) {
    let r = 9 * k
    strokeRing(ctx, p, r + 1.1 * k, thickness: 0.9 * k, opacity(RenderPalette.white, 0.4))
    strokeRing(ctx, p, r, thickness: 1.3 * k, opacity(RenderPalette.clickBlue, 0.8))
    fillCircle(ctx, p, 2 * k, opacity(RenderPalette.white, 0.5))
    fillCircle(ctx, p, 1.3 * k, opacity(RenderPalette.clickBlue, 0.9))
}

// MARK: Scaling and labels

/// A box-filtered copy at most `maxWidth` wide (whole factors only, as Hex's).
public func downscale(_ frame: RgbaFrame, maxWidth: Int) -> RgbaFrame {
    let f = max((frame.width + max(maxWidth, 1) - 1) / max(maxWidth, 1), 1)
    guard f > 1, isValidFrame(frame) else { return frame }
    let (w, h) = (frame.width / f, frame.height / f)
    var rgba = [UInt8](repeating: 0, count: w * h * 4)
    frame.rgba.withUnsafeBufferPointer { src in
        for y in 0 ..< h {
            for x in 0 ..< w {
                var acc: SIMD4<UInt32> = .zero
                for dy in 0 ..< f {
                    let row = ((y * f + dy) * frame.width + x * f) * 4
                    for px in 0 ..< f {
                        let i = row + px * 4
                        acc &+= SIMD4(UInt32(src[i]), UInt32(src[i + 1]), UInt32(src[i + 2]), UInt32(src[i + 3]))
                    }
                }
                let i = (y * w + x) * 4
                let n = UInt32(f * f)
                for c in 0 ..< 4 { rgba[i + c] = UInt8(acc[c] / n) }
            }
        }
    }
    return RgbaFrame(tMs: frame.tMs, width: w, height: h, rgba: rgba)
}

/// An `M:SS.mmm` pill in the bottom-left corner, for zoom cells; `k` is how many frame pixels make
/// one pixel of the finished sheet.
public func drawTimeLabel(_ frame: RgbaFrame, text: String, k: Float) -> RgbaFrame {
    let (w, h) = (Float(frame.width), Float(frame.height))
    guard w > 0, h > 0 else { return frame }
    let k = max(k, 0.5)
    let fontSize = 13 * k
    let pillH = 22 * k
    let pillW = textWidth(text, size: fontSize, bold: true) + 14 * k
    let margin = 6 * k
    let (x, y) = (margin, h - pillH - margin)
    return drawing(on: frame) { ctx in
        fillRounded(ctx, CGRect(x: CGFloat(x), y: CGFloat(y), width: CGFloat(pillW), height: CGFloat(pillH)), radius: CGFloat(pillH * 0.5), [255, 255, 255, 42])
        fillRounded(ctx, CGRect(x: CGFloat(x + 1), y: CGFloat(y + 1), width: CGFloat(pillW - 2), height: CGFloat(pillH - 2)), radius: CGFloat(pillH * 0.5 - 1), [18, 18, 20, 218])
        drawText(ctx, text, x: x + 7 * k, y: y + 5 * k, size: fontSize, RenderPalette.white, bold: true)
    }
}

// MARK: Encoding

public enum ImageEncodingError: Error, Equatable {
    case invalidFrame
    case encoderFailed
}

private func encode(_ frame: RgbaFrame, type: String, opaque: Bool, properties: [CFString: Any]) throws -> Data {
    guard isValidFrame(frame), let image = cgImage(frame, opaque: opaque) else { throw ImageEncodingError.invalidFrame }
    let data = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(data as CFMutableData, type as CFString, 1, nil) else {
        throw ImageEncodingError.encoderFailed
    }
    CGImageDestinationAddImage(destination, image, properties as CFDictionary)
    guard CGImageDestinationFinalize(destination) else { throw ImageEncodingError.encoderFailed }
    return strippingMetadata(data as Data)
}

/// The image without the metadata ImageIO adds on its own: a JPEG's Exif (APP1) and Photoshop
/// (APP13) segments, a PNG's `eXIf`, text and time chunks. Anything it can't parse is kept whole.
func strippingMetadata(_ data: Data) -> Data {
    let bytes = [UInt8](data)
    func be(_ i: Int, _ n: Int) -> Int { (0 ..< n).reduce(0) { $0 << 8 | Int(bytes[i + $1]) } }
    if bytes.starts(with: [0xFF, 0xD8]) {
        var out: [UInt8] = [0xFF, 0xD8]
        var i = 2
        while i + 4 <= bytes.count, bytes[i] == 0xFF {
            let marker = bytes[i + 1]
            if marker == 0xDA {
                out += bytes[i...]
                return Data(out)
            }
            let end = i + 2 + be(i + 2, 2)
            guard end <= bytes.count else { return data }
            if marker != 0xE1, marker != 0xED { out += bytes[i ..< end] }
            i = end
        }
        return data
    }
    let signature: [UInt8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]
    if bytes.starts(with: signature) {
        var out = signature
        var i = 8
        while i + 12 <= bytes.count {
            let end = i + 12 + be(i, 4)
            guard end <= bytes.count else { return data }
            let type = String(decoding: bytes[i + 4 ..< i + 8], as: UTF8.self)
            if !["eXIf", "tEXt", "iTXt", "zTXt", "tIME"].contains(type) { out += bytes[i ..< end] }
            if type == "IEND" { return Data(out) }
            i = end
        }
        return data
    }
    return data
}

/// A JPEG of the frame (alpha dropped), `quality` in `0...1`, sRGB, with no metadata.
/// Keyframes and the sheet are JPEG q80 (ADR 065, after ADR 024's previews).
public func encodeJPEG(_ frame: RgbaFrame, quality: Double = 0.8) throws -> Data {
    try encode(frame, type: "public.jpeg", opaque: true, properties: [kCGImageDestinationLossyCompressionQuality: min(max(quality, 0), 1)])
}

/// A PNG of the frame, alpha kept, sRGB, with no metadata.
public func encodePNG(_ frame: RgbaFrame) throws -> Data {
    try encode(frame, type: "public.png", opaque: false, properties: [:])
}

/// Decodes a JPEG or PNG into an RGBA frame, straight alpha.
public func decodeImage(_ data: Data) -> RgbaFrame? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { return nil }
    return rgbaFrame(of: image, tMs: 0)
}

/// The pixels of `image` as an RGBA frame: its own bytes when already 8-bit straight RGBA in
/// sRGB, else drawn into one.
func rgbaFrame(of image: CGImage, tMs: UInt64) -> RgbaFrame? {
    let (w, h) = (image.width, image.height)
    guard w > 0, h > 0 else { return nil }
    if image.bitsPerComponent == 8, image.bitsPerPixel == 32, image.alphaInfo == .last,
       image.bitmapInfo.intersection(.byteOrderMask) == [] || image.bitmapInfo.intersection(.byteOrderMask) == .byteOrder32Big,
       image.colorSpace?.name == CGColorSpace.sRGB,
       let data = image.dataProvider?.data, let bytes = CFDataGetBytePtr(data) {
        var rgba = [UInt8](repeating: 0, count: w * h * 4)
        for y in 0 ..< h {
            for x in 0 ..< w * 4 { rgba[y * w * 4 + x] = bytes[y * image.bytesPerRow + x] }
        }
        return RgbaFrame(tMs: tMs, width: w, height: h, rgba: rgba)
    }
    let blank = RgbaFrame(tMs: tMs, width: w, height: h, rgba: [UInt8](repeating: 0, count: w * h * 4))
    return drawing(on: blank) { ctx in
        ctx.setBlendMode(.copy)
        ctx.translateBy(x: 0, y: CGFloat(h))
        ctx.scaleBy(x: 1, y: -1)
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
    }
}

// MARK: Freehand outline

/// How `freehandOutline` draws a stroke (Hex's `FreehandOptions`, after perfect-freehand).
public struct FreehandOptions: Sendable, Equatable {
    public var size: Float
    public var thinning: Float
    public var smoothing: Float
    public var streamline: Float
    public var simulatePressure: Bool
    public var taperStart: Bool
    public var taperEnd: Bool

    public init(size: Float = 16, thinning: Float = 0.5, smoothing: Float = 0.5, streamline: Float = 0.5, simulatePressure: Bool = true, taperStart: Bool = false, taperEnd: Bool = false) {
        self.size = size
        self.thinning = thinning
        self.smoothing = smoothing
        self.streamline = streamline
        self.simulatePressure = simulatePressure
        self.taperStart = taperStart
        self.taperEnd = taperEnd
    }
}

private struct OutlineSample {
    var point: InkPoint
    var vector: InkPoint
    var distance: Float
    var length: Float
}

@inline(__always) private func perpendicular(_ a: InkPoint) -> InkPoint { InkPoint(a.y, -a.x) }

@inline(__always) private func dot2(_ a: InkPoint, _ b: InkPoint) -> Float { a.x * b.x + a.y * b.y }

@inline(__always) private func rotated(_ point: InkPoint, around center: InkPoint, _ angle: Float) -> InkPoint {
    let p = point - center
    let (s, c) = (sin(angle), cos(angle))
    return center + InkPoint(p.x * c - p.y * s, p.x * s + p.y * c)
}

/// The closed outline of a completed stroke, as Hex draws ink on keyframes: perfect-freehand's
/// streamline, simulated pressure and outline, round caps, then tldraw's midpoint smoothing.
/// Adapted by Hex from perfect-freehand 1.2.2, Copyright (c) 2021 Stephen Ruiz Ltd., MIT.
public func freehandOutline(_ points: [InkPoint], options: FreehandOptions) -> [InkPoint] {
    guard options.size.isFinite, options.size > 0 else { return [] }
    var input: [InkPoint] = []
    for p in points where p.x.isFinite && p.y.isFinite && input.last != p { input.append(p) }
    guard !input.isEmpty else { return [] }
    let size = options.size
    let thinning = min(max(options.thinning, -1), 1)
    func radius(_ pressure: Float) -> Float { size * (0.5 - thinning * (0.5 - pressure)) }
    if input.count == 1 {
        let r = max(radius(0.25), 0.01)
        let center = input[0]
        var circle = (0 ..< 32).map { i -> InkPoint in
            let angle = 2 * Float.pi * Float(i) / 32
            return center + InkPoint(r * cos(angle), r * sin(angle))
        }
        circle.append(circle[0])
        return circle
    }
    if input.count == 2 {
        let (a, b) = (input[0], input[1])
        input = (0 ... 4).map { a + (b - a) * (Float($0) / 4) }
    }
    let streamline = 0.15 + (1 - min(max(options.streamline, 0), 1)) * 0.85
    var samples = [OutlineSample(point: input[0], vector: .zero, distance: 0, length: 0)]
    var length: Float = 0
    var hasMinimumLength = false
    for i in 1 ..< input.count {
        let p = input[i]
        let previous = samples[samples.count - 1].point
        let point = i == input.count - 1 ? p : previous + (p - previous) * streamline
        let d = distance(previous, point)
        if d <= Float.ulpOfOne { continue }
        length += d
        if i < input.count - 1, !hasMinimumLength {
            if length < size { continue }
            hasMinimumLength = true
        }
        samples.append(OutlineSample(point: point, vector: (previous - point) * (1 / d), distance: d, length: length))
    }
    if samples.count == 1 { return freehandOutline([samples[0].point], options: options) }
    samples[0].vector = samples[1].vector
    func simulate(_ pressure: Float, _ d: Float) -> Float {
        let speed = min(d / size, 1)
        return min(pressure + (1 - speed - pressure) * (speed * 0.275), 1)
    }
    var pressure: Float = 0.25
    for (i, sample) in samples.prefix(10).enumerated() {
        let next = options.simulatePressure ? simulate(pressure, sample.distance) : (i == 0 ? 0.25 : 0.5)
        pressure = (pressure + next) / 2
    }
    let smoothing = size * min(max(options.smoothing, 0), 1)
    let minDistance = smoothing * smoothing
    var left: [InkPoint] = []
    var right: [InkPoint] = []
    var previousVector = samples[0].vector
    var previousLeft = samples[0].point
    var previousRight = previousLeft
    var sharp = false
    var endRadius = radius(pressure)
    let taperLength = max(size, length)
    for (i, sample) in samples.enumerated() {
        let last = i == samples.count - 1
        if !last, length - sample.length < 3 { continue }
        let p = options.simulatePressure ? simulate(pressure, sample.distance) : (i == 0 ? 0.25 : 0.5)
        let startT = min(sample.length / taperLength, 1)
        let endT = min((length - sample.length) / taperLength, 1)
        let start = options.taperStart ? startT * (2 - startT) : 1
        let end: Float = options.taperEnd ? 1 - (1 - endT) * (1 - endT) * (1 - endT) : 1
        let r = max(radius(p) * min(start, end), 0.01)
        endRadius = r
        let next = i + 1 < samples.count ? samples[i + 1].vector : sample.vector
        let turn = dot2(sample.vector, next)
        let sharpNext = turn < 0
        if (dot2(sample.vector, previousVector) < 0 && !sharp) || sharpNext {
            let offset = perpendicular(previousVector) * r
            for step in 0 ... 13 {
                let angle = Float.pi * Float(step) / 13
                previousLeft = rotated(sample.point - offset, around: sample.point, angle)
                previousRight = rotated(sample.point + offset, around: sample.point, -angle)
                left.append(previousLeft)
                right.append(previousRight)
            }
            sharp = sharpNext
            continue
        }
        sharp = false
        let direction = last ? sample.vector : next + (sample.vector - next) * turn
        let offset = perpendicular(direction) * r
        let l = sample.point - offset
        let rr = sample.point + offset
        if last || i <= 1 || dot2(previousLeft - l, previousLeft - l) > minDistance {
            left.append(l)
            previousLeft = l
        }
        if last || i <= 1 || dot2(previousRight - rr, previousRight - rr) > minDistance {
            right.append(rr)
            previousRight = rr
        }
        pressure = p
        previousVector = sample.vector
    }
    let endPoint = samples[samples.count - 1].point
    if options.taperEnd {
        left.append(endPoint)
    } else {
        let cap = endPoint + perpendicular(samples[samples.count - 1].vector * -1) * endRadius
        for step in 1 ..< 14 { left.append(rotated(cap, around: endPoint, Float.pi * Float(step) / 14)) }
    }
    let startRight = right.first
    left.append(contentsOf: right.reversed())
    if options.taperStart {
        left.append(samples[0].point)
    } else if let p = startRight {
        for step in 1 ... 13 { left.append(rotated(p, around: samples[0].point, Float.pi * Float(step) / 13)) }
    }
    return smoothClosedPolygon(left)
}

/// tldraw's quadratic midpoint pass around a closed outline, so freehand strokes have no facets.
func smoothClosedPolygon(_ poly: [InkPoint]) -> [InkPoint] {
    guard poly.count >= 4 else { return poly }
    let n = poly.count
    var out: [InkPoint] = []
    out.reserveCapacity(n * 4 + 1)
    for i in 0 ..< n {
        let previous = poly[(i + n - 1) % n]
        let control = poly[i]
        let next = poly[(i + 1) % n]
        let a = previous + (control - previous) * 0.5
        let b = control + (next - control) * 0.5
        for s in 0 ..< 4 {
            let u = Float(s) / 4
            let inv = 1 - u
            out.append(inv * inv * a + 2 * inv * u * control + u * u * b)
        }
    }
    if let first = out.first { out.append(first) }
    return out
}
