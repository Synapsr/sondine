// Ported from Hex (github.com/anomalyco/hex, MIT, Copyright (c) 2026 Christopher Langton):
// the finish of crates/capture/src/pipeline.rs (keyframes chosen on the stills, decoded full
// size from the film, autocropped with their ink, the contact sheet, then the badges, and the
// manifest published last), at commit 2bf034f. See HEX-LICENSE and UPSTREAM.md beside this file.

import Foundation

/// What the gesture left, and what the finish needs besides: the stills (none when the
/// keyframes are chosen again later; they are then decoded from the film), the window log, and
/// what was said, which in Sondine comes from the conversation (ADR 065).
public struct FinishInput: Sendable {
    public var record: AnnotationRecord
    /// The call's film folder, where the pieces are.
    public var filmFolder: URL
    public var stills: [RgbaFrame]
    public var windows: [WindowSnapshot]
    public var cursor: [CursorSample]
    public var transcript: TranscriptData
    /// When it finished first (ms since 1970), kept when the keyframes are chosen again.
    public var createdAtMs: UInt64

    public init(record: AnnotationRecord, filmFolder: URL, stills: [RgbaFrame] = [], windows: [WindowSnapshot] = [], cursor: [CursorSample] = [], transcript: TranscriptData = TranscriptData(), createdAtMs: UInt64 = UInt64(Date().timeIntervalSince1970 * 1_000)) {
        self.record = record
        self.filmFolder = filmFolder
        self.stills = stills
        self.windows = windows
        self.cursor = cursor
        self.transcript = transcript
        self.createdAtMs = createdAtMs
    }
}

public enum AnnotationFinish {
    /// The folder of an annotation, beside its record: `annotation-001/`.
    public static func folder(for record: AnnotationRecord, in filmFolder: URL) -> URL {
        filmFolder.appending(path: (record.name as NSString).deletingPathExtension)
    }

    /// Finishes an annotation into its folder: `frames/frame-NN.jpg` (autocropped, inked,
    /// numbered), `contact-sheet.jpg`, and Hex's `annotation.json`, written last. Run again with
    /// a new transcript, it replaces the keyframes and the sheet.
    @discardableResult
    public static func run(_ input: FinishInput) throws -> HexAnnotation {
        let record = input.record
        let folder = folder(for: record, in: input.filmFolder)
        try FilmFolder.create(folder)
        let durationMs = (record.endNs >= record.startNs ? record.endNs - record.startNs : 0) / 1_000_000
        let target = TargetFrame(x: record.display.frame.x, y: record.display.frame.y, width: record.display.frame.width, height: record.display.frame.height, scale: record.display.scale)

        // The stills: those taken while filming, else small frames from the film every 220 ms,
        // within its pieces only (a call's annotation has long gaps between its moments).
        var stills = input.stills
        let moments = annotationMoments(record)
        if stills.isEmpty {
            let times = moments.flatMap { Array(stride(from: $0.fromMs, through: $0.toMs, by: Int(candidateSampleIntervalMs))) }
            stills = (try? decodeFilmFrames(atMs: times, annotationStartNs: record.startNs, pieces: record.pieces, folder: input.filmFolder, maxEdge: Int(candidateLongEdge))) ?? []
        }
        var marks = record.marks
        var selected = selectMomentKeyframes(stills: stills, moments: moments, marks: &marks, events: record.events, transcript: input.transcript, durationMs: durationMs)
        let baseline = stills.first
        stills = []

        // Full size from the film; a keyframe whose frame cannot be decoded keeps its still.
        if !selected.isEmpty, let full = try? decodeFilmFrames(atMs: selected.map(\.keyframe.t), annotationStartNs: record.startNs, pieces: record.pieces, folder: input.filmFolder), full.count == selected.count {
            selected = zip(selected, full).map { ($0.keyframe, $1) }
        }

        // Autocrop, drawing each keyframe's ink in the crop's coordinates; the badges each
        // drawing places are kept for the sheet and the files.
        let badges = BadgeBox()
        let (cropped, autocrop) = Autocrop.annotateAndCrop(
            selected.map { ($0.keyframe, $0.frame) }, baseline: baseline, settings: Autocrop.Settings(), target: target,
            durationMs: durationMs, strokes: record.strokes, marks: marks, events: record.events,
            windows: input.windows, cursor: input.cursor,
            draw: { frame, view in
                let annotated = annotateKeyframeMarks(frame, keyframe: view.keyframe, strokes: view.strokes, marks: view.marks, events: view.events)
                frame = annotated.frame
                badges.set(view.keyframe.index, annotated)
            }
        )
        let annotated = cropped.map { keyframe, frame -> (Keyframe, AnnotatedFrame) in
            var with = badges.get(keyframe.index) ?? AnnotatedFrame(frame: frame)
            with.frame = frame
            return (keyframe, with)
        }
        let sheet = renderContactSheet(durationMs: durationMs, frames: sheetFrames(annotated, marks: marks))
        let stamped = stampKeyframeBadges(annotated)

        // The files: the old frames go first, so a keyframe chosen again leaves none behind.
        let frames = folder.appending(path: "frames")
        try? FileManager.default.removeItem(at: frames)
        try FilmFolder.create(frames)
        var keyframes: [Keyframe] = []
        for ((keyframe, _), image) in zip(annotated, stamped) {
            var keyframe = keyframe
            keyframe.file = String(format: "frames/frame-%02d.jpg", keyframe.index)
            try writeAtomically(try encodeJPEG(image, quality: 0.8), to: folder.appending(path: keyframe.file))
            keyframes.append(keyframe)
        }
        // Keyframes chosen name their files as Hex does (`.png`); Sondine's are JPEG.
        let renamed = Dictionary(uniqueKeysWithValues: zip(annotated.map(\.0.file), keyframes.map(\.file)))
        for index in marks.indices {
            if let file = marks[index].frame { marks[index].frame = renamed[file] ?? file }
        }
        let sheetName = "contact-sheet.jpg"
        try writeAtomically(try encodeContactSheet(sheet), to: folder.appending(path: sheetName))

        let segments = record.pieces.filter { $0.error == nil }.map { piece in
            HexAnnotation.Segment(
                file: "../\(piece.file)", kind: piece.kind,
                startMs: (Int64(bitPattern: piece.startNs) - Int64(bitPattern: record.startNs)) / 1_000_000,
                durationMs: piece.durationMs
            )
        }
        let annotation = HexAnnotation(
            id: (record.name as NSString).deletingPathExtension, createdAtMs: input.createdAtMs, durationMs: durationMs,
            target: .init(displayId: record.display.id, frame: target), transcript: input.transcript,
            strokes: record.strokes, marks: marks, events: record.events, keyframes: keyframes, contactSheet: sheetName,
            videoSegments: segments, autocrop: autocrop, startNs: record.startNs
        )
        // Last: an annotation with a manifest is complete.
        try annotation.publish(in: folder)
        return annotation
    }
}

/// The badges each keyframe's drawing placed, by keyframe index (the draw closure is `@Sendable`).
private final class BadgeBox: @unchecked Sendable {
    private let lock = NSLock()
    private var byIndex: [Int: AnnotatedFrame] = [:]

    func set(_ index: Int, _ frame: AnnotatedFrame) { lock.withLock { byIndex[index] = frame } }
    func get(_ index: Int) -> AnnotatedFrame? { lock.withLock { byIndex[index] } }
}


/// One moment of an annotation: a piece of film, in ms from the annotation's start (ADR 065: a
/// call's annotation grows by a moment at each capture).
public struct AnnotationMoment: Sendable, Equatable {
    public let fromMs: UInt64
    public let toMs: UInt64

    public init(fromMs: UInt64, toMs: UInt64) {
        self.fromMs = fromMs
        self.toMs = toMs
    }
}

/// The moments of a record: its pieces in time order; the whole span when it has none.
public func annotationMoments(_ record: AnnotationRecord) -> [AnnotationMoment] {
    let duration = (record.endNs >= record.startNs ? record.endNs - record.startNs : 0) / 1_000_000
    let pieces = record.pieces.filter { $0.error == nil }.sorted { $0.startNs < $1.startNs }
    guard !pieces.isEmpty else { return [AnnotationMoment(fromMs: 0, toMs: duration)] }
    return pieces.map { piece in
        let from = piece.startNs > record.startNs ? (piece.startNs - record.startNs) / 1_000_000 : 0
        return AnnotationMoment(fromMs: from, toMs: from + piece.durationMs)
    }
}

/// A sheet past this many frames becomes unreadable: it shows the marked ones first, then the
/// latest, in time order; every keyframe stays a file of its own (an agent's `frame`).
public let sheetMaxFrames = 16

/// The frames the sheet shows, at most `sheetMaxFrames`.
func sheetFrames(_ frames: [(Keyframe, AnnotatedFrame)], marks: [Mark]) -> [(Keyframe, AnnotatedFrame)] {
    guard frames.count > sheetMaxFrames else { return frames }
    let marked = Set(marks.compactMap(\.frame))
    let ranked = frames.indices.sorted { a, b in
        let (ma, mb) = (marked.contains(frames[a].0.file), marked.contains(frames[b].0.file))
        return ma != mb ? ma : a > b
    }
    let kept = Set(ranked.prefix(sheetMaxFrames))
    return frames.indices.filter(kept.contains).map { frames[$0] }
}

/// Hex's keyframe selection, moment by moment: each moment gets its keyframes from its own stills,
/// marks, events and words, so a moment with no mark still has one; the budget is shared so the
/// whole stays near Hex's 12. With one moment, Hex's selection as it is.
public func selectMomentKeyframes(
    stills: [RgbaFrame], moments: [AnnotationMoment], marks: inout [Mark], events: [InteractionEvent], transcript: TranscriptData, durationMs: UInt64
) -> [(keyframe: Keyframe, frame: RgbaFrame)] {
    guard moments.count > 1 else {
        return selectKeyframes(frames: stills, marks: &marks, events: events, transcript: transcript, maxKeyframes: keyframeBudget(durationMs: durationMs))
    }
    var selected: [(keyframe: Keyframe, frame: RgbaFrame)] = []
    let share = max(2, maxKeyframes / moments.count)
    for (index, moment) in moments.enumerated() {
        // A moment holds what came since the one before ended: the stroke that started it
        // precedes its film; the last one holds the rest.
        let since = index == 0 ? 0 : moments[index - 1].toMs
        let until = index + 1 < moments.count ? moment.toMs : UInt64.max
        let inside: (UInt64) -> Bool = { $0 >= since && $0 < until }
        let frames = stills.filter { inside($0.tMs) }
        guard !frames.isEmpty else { continue }
        let markIndices = marks.indices.filter { inside(marks[$0].t0) }
        var own = markIndices.map { marks[$0] }
        let budget = min(share, keyframeBudget(durationMs: moment.toMs - moment.fromMs))
        let chosen = selectKeyframes(
            frames: frames, marks: &own, events: events.filter { inside($0.tMs) }, transcript: transcript, maxKeyframes: max(budget, 1)
        )
        // Numbered after the moments before; the marks follow their frame's new name.
        var renamed: [String: String] = [:]
        for (keyframe, frame) in chosen {
            var keyframe = keyframe
            let file = String(format: "frames/frame-%02d.png", selected.count + 1)
            renamed[keyframe.file] = file
            keyframe.index = selected.count + 1
            keyframe.file = file
            selected.append((keyframe, frame))
        }
        for (position, markIndex) in markIndices.enumerated() {
            var mark = own[position]
            mark.frame = mark.frame.map { renamed[$0] ?? $0 }
            marks[markIndex] = mark
        }
    }
    return selected
}
