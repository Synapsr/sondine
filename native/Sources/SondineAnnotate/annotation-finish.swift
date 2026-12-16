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

        // The stills: those taken while filming, else small frames from the film every 220 ms.
        var stills = input.stills
        if stills.isEmpty {
            let times = Array(stride(from: UInt64(0), through: durationMs, by: Int(candidateSampleIntervalMs)))
            stills = (try? decodeFilmFrames(atMs: times, annotationStartNs: record.startNs, pieces: record.pieces, folder: input.filmFolder, maxEdge: Int(candidateLongEdge))) ?? []
        }
        var marks = record.marks
        var selected = selectKeyframes(frames: stills, marks: &marks, events: record.events, transcript: input.transcript, maxKeyframes: keyframeBudget(durationMs: durationMs))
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
        let sheet = renderContactSheet(durationMs: durationMs, frames: annotated)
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
