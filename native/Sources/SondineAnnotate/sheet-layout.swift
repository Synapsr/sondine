// Ported from Hex (github.com/anomalyco/hex, MIT, Copyright (c) 2026 Christopher Langton):
// crates/capture/src/render/sheet_layout.rs, `render_contact_sheet_for_duration` of
// crates/capture/src/render.rs and the role of crates/capture/src/contact_sheet.rs, at commit 2bf034f.
// See HEX-LICENSE and UPSTREAM.md beside this file.
//
// Departures (ADR 065): tiles are scaled by Core Graphics rather than Hex's bilinear blit, and
// the sheet is saved as JPEG q80 (`encodeContactSheet`), not WebP q82. Its layout, sizes, chips
// and colours are Hex's.

import CoreGraphics
import Foundation

let sheetPad = 6
let sheetGap = 6
/// #1C1D22.
let sheetBackground: RenderColor = [28, 29, 34, 255]
/// One chip size on every tile, about 24 px square with its ring.
let sheetChipK: Float = 0.9
public let sheetMaxEdge: Float = 1_600
public let sheetMaxPixels: Float = 1_560_000
/// The most frames one row search plans at once (Hex's `MAX_KEYFRAMES`); more are planned in
/// batches of this many.
let sheetPlanBatch = 12

/// Splits `aspects` (in time order) into justified rows of 1 to 6 frames, so that frames show at
/// balanced sizes across wide and tall crops and the sheet is about 1.25 wide (1.05 when the
/// frames are portrait). Two frames side by side wider than 3.6 are stacked.
public func planContactSheetRows(_ aspects: [Float]) -> [Range<Int>] {
    let n = aspects.count
    if n > sheetPlanBatch {
        return stride(from: 0, to: n, by: sheetPlanBatch).flatMap { start -> [Range<Int>] in
            let chunk = Array(aspects[start ..< min(start + sheetPlanBatch, n)])
            return planContactSheetRows(chunk).map { ($0.lowerBound + start) ..< ($0.upperBound + start) }
        }
    }
    if n == 0 { return [] }
    if n == 1 { return [0 ..< 1] }
    if n == 2 { return aspects[0] + aspects[1] > 3.6 ? [0 ..< 1, 1 ..< 2] : [0 ..< 2] }

    let total = aspects.reduce(0, +)
    let average = total / Float(n)
    let targetSheet: Float = average < 0.7 ? 1.05 : 1.25
    let targetRow = max((total * targetSheet).squareRoot(), average)
    let maxColumns = 6

    var best: [Range<Int>] = []
    var bestCost = Float.infinity
    var current: [Range<Int>] = []

    func cost() -> Float {
        let rowCount = Float(current.count)
        let rowAspects = current.map { aspects[$0].reduce(0, +) }
        var invSum: Float = 0
        var logRowSum: Float = 0
        for a in rowAspects {
            invSum += 1 / a
            logRowSum += log(a)
        }
        let sheetAspect = 1 / invSum
        let sheetPen = pow(log(sheetAspect / targetSheet), 2) * 1.8

        // The displayed area of frame `i` in row `r` is `a_i / A_r²`.
        var areas = [Float](repeating: 0, count: n)
        var logAreas = [Float](repeating: 0, count: n)
        var logAreaSum: Float = 0
        for (r, row) in current.enumerated() {
            let inv = 1 / (rowAspects[r] * rowAspects[r])
            for i in row {
                areas[i] = aspects[i] * inv
                logAreas[i] = log(areas[i])
                logAreaSum += logAreas[i]
            }
        }
        let meanLogArea = logAreaSum / Float(n)
        let areaVar = logAreas.map { ($0 - meanLogArea) * ($0 - meanLogArea) }.reduce(0, +) / Float(n)
        let sorted = areas.sorted()
        let median = max(sorted[(n - 1) / 2] + sorted[n / 2], 1e-6) * 0.5
        var underPen: Float = 0
        for area in areas {
            let ratio = area / median
            if ratio < 0.58 { underPen += pow((0.58 - ratio) / 0.58, 2) * 18 }
            if ratio > 2.3 { underPen += pow((ratio - 2.3) / 2.3, 2) * 4 }
        }

        let meanLogA = logRowSum / rowCount
        var rowVar: Float = 0
        var rowPen: Float = 0
        var crampPen: Float = current.count > 4 ? Float(current.count - 4) * 2.5 : 0
        var tie: Float = 0
        for (r, row) in current.enumerated() {
            let a = rowAspects[r]
            let dl = log(a) - meanLogA
            rowVar += dl * dl
            let dt = log(a / targetRow)
            rowPen += dt * dt
            for i in row {
                let widthFraction = (aspects[i] / a) * min(sheetAspect, 1)
                if widthFraction < 0.16 { crampPen += pow((0.16 - widthFraction) / 0.16, 2) * 8 }
            }
            let columns = row.count
            if columns > 4, average > 0.75 { crampPen += Float(columns - 4) * 2 }
            if columns > 3, average > 1.15 { crampPen += Float(columns - 3) * 2 }
            tie += Float(r) * 1e-4 * Float(columns)
        }
        return sheetPen + areaVar * 8 + underPen + (rowVar / rowCount) * 0.6 + (rowPen / rowCount) * 0.4 + crampPen + tie
    }

    func search(_ index: Int) {
        if index == n {
            let c = cost()
            if c < bestCost {
                bestCost = c
                best = current
            }
            return
        }
        for k in 1 ... min(maxColumns, n - index) {
            if k == 1, n >= 3, aspects[index] < 1.85 { continue }
            current.append(index ..< index + k)
            search(index + k)
            current.removeLast()
        }
    }
    search(0)
    return best
}

/// The contact sheet of a finished annotation: every keyframe (ink drawn, badges not yet
/// stamped) in justified rows, 6 px apart on #1C1D22, at most 1,600 px on its long edge and
/// 1.56 MP, each tile with its marks' ①②③ and its number in a chip of one readable size. No time
/// and no words on the sheet. An annotation without keyframes gets a blank 640 × 360 sheet.
public func renderContactSheet(durationMs: UInt64, frames: [(Keyframe, AnnotatedFrame)]) -> RgbaFrame {
    guard !frames.isEmpty else { return solidFrame(640, 360, sheetBackground, tMs: durationMs) }
    let aspects = frames.map { min(max(Float(max($0.1.frame.width, 1)) / Float(max($0.1.frame.height, 1)), 0.25), 4.5) }
    let rows = planContactSheetRows(aspects)
    let rowAspects = rows.map { max(aspects[$0].reduce(0, +), 0.1) }
    let invSum = rowAspects.map { 1 / $0 }.reduce(0, +)
    let sheetAspect = 1 / max(invSum, 0.01)

    let pad = Float(sheetPad)
    let gap = Float(sheetGap)
    let nativeRowWidth = rows.map { row in
        Float(frames[row].map(\.1.frame.width).reduce(0, +)) + gap * Float(max(row.count - 1, 0))
    }.reduce(0, max)
    let minInnerWidth: Float = frames.count == 1 ? 640 : 960
    let desiredInnerWidth = max(nativeRowWidth, minInnerWidth)
    var innerWidth = sheetAspect >= 1
        ? min(sheetMaxEdge - 2 * pad, desiredInnerWidth)
        : min((sheetMaxEdge - 2 * pad) * sheetAspect, desiredInnerWidth)
    let innerHeight = zip(rows, rowAspects).map { row, a in
        max(innerWidth - gap * Float(max(row.count - 1, 0)), 32) / a
    }.reduce(0, +) + gap * Float(max(rows.count - 1, 0))
    var totalWidth = innerWidth + 2 * pad
    let totalHeight = innerHeight + 2 * pad
    var scale: Float = 1
    if max(totalWidth, totalHeight) > sheetMaxEdge { scale = min(scale, sheetMaxEdge / max(totalWidth, totalHeight)) }
    if totalWidth * totalHeight > sheetMaxPixels { scale = min(scale, (sheetMaxPixels / (totalWidth * totalHeight)).squareRoot()) }
    if scale < 1 {
        innerWidth = max(totalWidth * scale - 2 * pad, 64)
        totalWidth = innerWidth + 2 * pad
    }

    let innerPx = Int(max(totalWidth.rounded(), 64)) - 2 * sheetPad
    let rowHeights = zip(rows, rowAspects).map { row, a -> Int in
        let available = max(innerPx - sheetGap * max(row.count - 1, 0), 1)
        return Int(max((Float(available) / a).rounded(), 1))
    }
    let width = innerPx + 2 * sheetPad
    let height = 2 * sheetPad + rowHeights.reduce(0, +) + sheetGap * max(rows.count - 1, 0)

    var cells: [(Int, CGRect)] = []
    var rowY = sheetPad
    for (r, row) in rows.enumerated() {
        let rowHeight = rowHeights[r]
        let available = max(innerPx - sheetGap * max(row.count - 1, 0), 0)
        let a = rowAspects[r]
        var cumulative: Float = 0
        for (j, i) in row.enumerated() {
            let x0 = Int((Float(available) * (cumulative / a)).rounded())
            cumulative += aspects[i]
            let x1 = j + 1 == row.count ? available : Int((Float(available) * (cumulative / a)).rounded())
            let cellWidth = max(x1 - x0, 1)
            let cellX = sheetPad + x0 + j * sheetGap
            cells.append((i, CGRect(x: cellX, y: rowY, width: cellWidth, height: rowHeight)))
        }
        rowY += rowHeight + sheetGap
    }

    let background = solidFrame(width, height, sheetBackground, tMs: durationMs)
    return drawing(on: background) { ctx in
        for (i, rect) in cells {
            let (keyframe, image) = frames[i]
            blitScaled(ctx, image.frame, rect, radius: 0)
            stampMarkBadges(ctx, image.markBadges, in: rect)
            drawKeyframeBadge(ctx, rect, keyframe: keyframe, k: sheetChipK, dodgeTopRight: image.badgeTopRight)
        }
    }
}

/// The sheet's file: JPEG q80, as keyframes are (ADR 065).
public func encodeContactSheet(_ sheet: RgbaFrame) throws -> Data {
    try encodeJPEG(sheet, quality: 0.8)
}
