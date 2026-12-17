// Ported from Hex (github.com/anomalyco/hex, MIT, Copyright (c) 2026 Christopher Langton):
// crates/capture/src/zoom.rs, `render_zoom_sheet` of crates/capture/src/render.rs and
// `parse_clock_ms` of crates/router/src/model.rs, at commit 2bf034f.
// See HEX-LICENSE and UPSTREAM.md beside this file.
//
// Departures (ADR 065): the frames come already decoded (`decodeFilmFrames`), so `planZoom`
// says which times to decode and `renderZoom` draws them; Hex's wait for a video still copying
// from another Mac and its drag trails (Sondine's drags have no path) are not ported. Cropping a
// cell like its keyframe is the caller's, with autocrop's view of the ink.

import CoreGraphics
import Foundation

/// A zoom sheet: frames around one moment, ink drawn in, each labelled `M:SS.mmm`.
public struct ZoomSheet: Sendable, Equatable {
    public struct Cell: Sendable, Equatable {
        public var index: Int
        public var tMs: UInt64

        public init(index: Int, tMs: UInt64) {
            self.index = index
            self.tMs = tMs
        }
    }

    public var image: RgbaFrame
    /// Each cell's index (from 1) and time, in order.
    public var cells: [Cell]
    public var fromMs: UInt64
    public var toMs: UInt64
    /// The narration overlapping the window.
    public var said: String
    /// `zoom-<from>-<to>.png`, or `zoom-<from>-<to>-at-<t>.png` for one cell, so two moments of
    /// one window keep their own file.
    public var fileName: String
}

/// What to zoom into: a moment (a time such as `0:12` or `12.5`, or a phrase of the narration),
/// or one mark.
public enum ZoomFocus: Sendable {
    case at(String)
    case mark(Mark)
}

/// The times a zoom shows, before they are decoded.
public struct ZoomPlan: Sendable, Equatable {
    public var fromMs: UInt64
    public var toMs: UInt64
    public var times: [UInt64]
    /// The mark zoomed into: its whole ink stays drawn from its start.
    public var markId: String?
    public var markT0: UInt64?
}

public enum ZoomError: Error, Equatable {
    case notAMoment(String)
    case pastTheEnd(at: UInt64, duration: UInt64)
    case noFrames
}

func normalizeForPhrase(_ text: String) -> String {
    String(text.unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) || CharacterSet.whitespacesAndNewlines.contains($0) }.map(Character.init)).lowercased()
}

/// Where `phrase` starts in the narration: the first run of transcript words matching it, else
/// the segment containing it.
public func findPhraseMs(_ transcript: TranscriptData, _ phrase: String) -> UInt64? {
    let needle = normalizeForPhrase(phrase).split(whereSeparator: \.isWhitespace).map(String.init)
    guard !needle.isEmpty else { return nil }
    // One token per spoken word, each keeping its entry's start.
    let tokens = transcript.words.flatMap { word in
        normalizeForPhrase(word.text).split(whereSeparator: \.isWhitespace).map { (String($0), word.t0) }
    }
    if tokens.count >= needle.count {
        for start in 0 ... tokens.count - needle.count where tokens[start ..< start + needle.count].map(\.0) == needle {
            return tokens[start].1
        }
    }
    let joined = needle.joined(separator: " ")
    return transcript.segments.first { segment in
        normalizeForPhrase(segment.text).split(whereSeparator: \.isWhitespace).joined(separator: " ").contains(joined)
    }?.t0
}

/// A seconds value as milliseconds, refusing NaN, infinities, negatives and overflow.
private func secondsMs(_ seconds: Double) -> UInt64? {
    let ms = (seconds * 1_000).rounded()
    return ms.isFinite && ms >= 0 && ms < Double(UInt64.max) ? UInt64(ms) : nil
}

/// A time as Hex reads it: `1:02.5`, `350ms`, `12.5s` or `12.5`.
public func parseClockMs(_ input: String) -> UInt64? {
    let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
    if let colon = trimmed.firstIndex(of: ":") {
        guard let minutes = UInt64(trimmed[..<colon]), let seconds = Double(trimmed[trimmed.index(after: colon)...]),
              let secondsPart = secondsMs(seconds) else { return nil }
        let (product, overflow) = minutes.multipliedReportingOverflow(by: 60_000)
        guard !overflow else { return nil }
        let (sum, overflow2) = product.addingReportingOverflow(secondsPart)
        return overflow2 ? nil : sum
    }
    if trimmed.hasSuffix("ms") {
        return UInt64(trimmed.dropLast(2).trimmingCharacters(in: .whitespaces))
    }
    let number = trimmed.hasSuffix("s") ? String(trimmed.dropLast()) : trimmed
    guard let seconds = Double(number) else { return nil }
    return secondsMs(seconds)
}

/// A time or a phrase of the narration.
public func resolveMoment(_ transcript: TranscriptData, _ at: String) throws -> UInt64 {
    guard let ms = parseClockMs(at) ?? findPhraseMs(transcript, at) else { throw ZoomError.notAMoment(at) }
    return ms
}

/// The window around `atMs`: a quarter before, the rest after, since what the narration points
/// at usually happens as or just after it is said. Clamped to the recording.
public func zoomWindow(atMs: UInt64, spanMs: UInt64, durationMs: UInt64) -> (UInt64, UInt64) {
    let span = min(max(spanMs, 200), max(durationMs, 200))
    var from = atMs >= span / 4 ? atMs - span / 4 : 0
    var to = from + span
    if to > durationMs {
        to = durationMs
        from = to >= span ? to - span : 0
    }
    return (from, to)
}

/// The window centred on a mark drawn over `t0...t1`: at least `spanMs`, and the whole mark with
/// half a second either side. Clamped to the recording.
public func markWindow(t0: UInt64, t1: UInt64, spanMs: UInt64, durationMs: UInt64) -> (UInt64, UInt64) {
    let span = min(max(max(spanMs, (t1 >= t0 ? t1 - t0 : 0) + 1_000), 200), max(durationMs, 200))
    let middle = (t0 + t1) / 2
    var from = middle >= span / 2 ? middle - span / 2 : 0
    var to = from + span
    if to > durationMs {
        to = durationMs
        from = to >= span ? to - span : 0
    }
    return (from, to)
}

/// Evenly spaced times across `from...to`, both ends included (1 to 48 of them).
public func sampleTimes(from: UInt64, to: UInt64, count: Int) -> [UInt64] {
    let count = min(max(count, 1), 48)
    guard count > 1, to > from else { return [from] }
    return (0 ..< count).map { from + (to - from) * UInt64($0) / UInt64(count - 1) }
}

/// `M:SS.mmm`.
public func zoomClock(_ ms: UInt64) -> String {
    String(format: "%llu:%02llu.%03llu", ms / 60_000, ms / 1_000 % 60, ms % 1_000)
}

/// The narration overlapping `from...to`: timed words when the transcript has them (so a pause
/// inside a sentence stays silent), otherwise whole segments.
public func saidBetween(_ transcript: TranscriptData, from: UInt64, to: UInt64) -> String {
    if !transcript.words.isEmpty {
        return transcript.words.filter { $0.t1 >= from && $0.t0 <= to }.map(\.text).joined(separator: " ")
    }
    return transcript.segments.filter { $0.t1 >= from && $0.t0 <= to }
        .map { $0.text.trimmingCharacters(in: .whitespacesAndNewlines) }.joined(separator: " ")
}

/// Which times a zoom shows: `count` evenly across the window, or the moment itself for one.
public func planZoom(focus: ZoomFocus, spanMs: UInt64, count: Int, durationMs: UInt64, transcript: TranscriptData) throws -> ZoomPlan {
    let window: (UInt64, UInt64)
    let anchor: UInt64
    var mark: Mark?
    switch focus {
    case let .at(at):
        let atMs = try resolveMoment(transcript, at)
        guard atMs <= durationMs else { throw ZoomError.pastTheEnd(at: atMs, duration: durationMs) }
        window = zoomWindow(atMs: atMs, spanMs: spanMs, durationMs: durationMs)
        anchor = atMs
    case let .mark(m):
        window = markWindow(t0: m.t0, t1: m.t1, spanMs: spanMs, durationMs: durationMs)
        anchor = min(m.t0, durationMs)
        mark = m
    }
    let times = count <= 1 ? [anchor] : sampleTimes(from: window.0, to: window.1, count: count)
    return ZoomPlan(fromMs: window.0, toMs: window.1, times: times, markId: mark?.id, markT0: mark?.t0)
}

/// Draws a zoom: each decoded frame (one per planned time, its `tMs` the time) with the ink and
/// clicks as they stood then, its `M:SS.mmm`, in a tight grid.
public func renderZoom(plan: ZoomPlan, frames: [RgbaFrame], strokes: [Stroke], marks: [Mark], events: [InteractionEvent], transcript: TranscriptData) throws -> ZoomSheet {
    guard !frames.isEmpty else { throw ZoomError.noFrames }
    var cells: [ZoomSheet.Cell] = []
    let drawn = frames.enumerated().map { i, frame -> RgbaFrame in
        let t = frame.tMs
        // Nothing that starts after `t`: a cell never shows a click before it happens.
        let shownEvents = events.filter { $0.tMs <= t }
        // Labels are sized for the sheet's cell, not the decoded frame.
        let cellWidth: Float = frame.height > frame.width ? 300 : 480
        let markId = plan.markT0.flatMap { t >= $0 ? plan.markId : nil }
        let keyframe = Keyframe(index: i + 1, t: t, reason: .speech, file: "", event: "", markId: markId)
        let annotated = renderAnnotatedKeyframe(frame, keyframe: keyframe, strokes: strokes, marks: marks, events: shownEvents)
        cells.append(ZoomSheet.Cell(index: i + 1, tMs: t))
        return drawTimeLabel(annotated, text: zoomClock(t), k: Float(frame.width) / cellWidth)
    }
    let name = plan.times.count == 1 ? "zoom-\(plan.fromMs)-\(plan.toMs)-at-\(plan.times[0]).png" : "zoom-\(plan.fromMs)-\(plan.toMs).png"
    return ZoomSheet(
        image: renderZoomSheet(drawn), cells: cells, fromMs: plan.fromMs, toMs: plan.toMs,
        said: saidBetween(transcript, from: plan.fromMs, to: plan.toMs), fileName: name
    )
}

/// A tight grid of every frame of a zoom, in time order: four portrait or three landscape frames
/// to a row, on #141414, each in a rounded #2E2E30 frame.
public func renderZoomSheet(_ frames: [RgbaFrame]) -> RgbaFrame {
    let pad: Float = 12
    let gap: Float = 10
    let background: RenderColor = [20, 20, 20, 255]
    guard !frames.isEmpty else { return solidFrame(640, 360, background) }
    let portrait = frames.allSatisfy { $0.height > $0.width }
    let cell: Float = portrait ? 300 : 480
    let columns = min(frames.count, portrait ? 4 : 3)
    let sizes = frames.map { f -> (Float, Float) in (cell, Float(f.height) * (cell / Float(max(f.width, 1)))) }
    let rows = stride(from: 0, to: sizes.count, by: columns).map { start in
        sizes[start ..< min(start + columns, sizes.count)].map(\.1).reduce(0, max)
    }
    let width = Int(pad * 2 + cell * Float(columns) + gap * Float(columns - 1))
    let height = Int((pad * 2 + rows.reduce(0, +) + gap * Float(max(rows.count - 1, 0))).rounded(.up))
    return drawing(on: solidFrame(width, height, background)) { ctx in
        var y = pad
        for (row, rowHeight) in rows.enumerated() {
            for column in 0 ..< columns {
                let i = row * columns + column
                guard i < frames.count else { continue }
                let size = sizes[i]
                let x = pad + Float(column) * (cell + gap)
                fillRounded(ctx, CGRect(x: CGFloat(x), y: CGFloat(y), width: CGFloat(size.0), height: CGFloat(size.1)), radius: 8, [46, 46, 48, 255])
                blitScaled(ctx, frames[i], CGRect(x: CGFloat(x + 1), y: CGFloat(y + 1), width: CGFloat(size.0 - 2), height: CGFloat(size.1 - 2)), radius: 7)
            }
            y += rowHeight + gap
        }
    }
}
