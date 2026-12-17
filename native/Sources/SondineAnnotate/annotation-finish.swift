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
        let target = targetFrame(record.display)

        // The stills: those taken while filming, else small frames from the film every 220 ms,
        // within its pieces only (a call's annotation has long gaps between its moments).
        var stills = input.stills
        let moments = annotationMoments(record)
        if stills.isEmpty {
            let times = moments.flatMap { Array(stride(from: $0.fromMs, through: $0.toMs, by: Int(candidateSampleIntervalMs))) }
            stills = (try? decodeFilmFrames(atMs: times, annotationStartNs: record.startNs, pieces: record.pieces, folder: input.filmFolder, maxEdge: Int(candidateLongEdge))) ?? []
        }
        var marks = record.marks
        var selected = selectMomentKeyframes(stills: stills, moments: moments, marks: &marks, strokes: record.strokes, events: record.events, transcript: input.transcript, durationMs: durationMs, windows: input.windows)
        // Each moment's first still: the screen before its first keyframe, for autocrop.
        let baselines = moments.indices.map { index in stills.first { momentIndex(of: $0.tMs, in: moments) == index } }
        stills = []

        // Full size from the film; a keyframe whose frame cannot be decoded keeps its still.
        if !selected.isEmpty, let full = try? decodeFilmFrames(atMs: selected.map(\.keyframe.t), annotationStartNs: record.startNs, pieces: record.pieces, folder: input.filmFolder), full.count == selected.count {
            selected = zip(selected, full).map { ($0.keyframe, $1) }
        }

        // Autocrop, drawing each keyframe's ink in the crop's coordinates; the badges each
        // drawing places are kept for the sheet and the files. Moment by moment: each on the
        // display it filmed (ADR 065), with its own ink, clicks, windows and cursor. Only a
        // keyframe drawn with ink is cropped, with room around it (`inkedCropSettings`); one
        // without ink (a scene or an app changed) shows the whole screen (Téo's fifth test).
        let badges = BadgeBox()
        var cropped: [(Keyframe, RgbaFrame)] = []
        var crops: [AutocropInfo] = []
        let draw: Autocrop.Draw = { frame, view in
            let annotated = annotateKeyframeMarks(frame, keyframe: view.keyframe, strokes: view.strokes, marks: view.marks, events: view.events)
            frame = annotated.frame
            badges.set(view.keyframe.index, annotated)
        }
        for (index, moment) in moments.enumerated() {
            let own = selected.filter { momentIndex(of: $0.keyframe.t, in: moments) == index }
            guard !own.isEmpty else { continue }
            let inside: (UInt64) -> Bool = { momentIndex(of: $0, in: moments) == index }
            let screen = moment.display.map(targetFrame) ?? target
            // Another moment's strokes stay in place (marks name them by index), emptied.
            let strokes = record.strokes.map { inside($0.t0) ? $0 : Stroke(t0: $0.t0, t1: $0.t1, fw: $0.fw, fh: $0.fh, pts: []) }
            let ownMarks = marks.filter { inside($0.t0) }
            let events = record.events.filter { inside($0.tMs) }
            let until = index + 1 < moments.count ? moment.toMs : durationMs
            let inked = own.filter { keyframeShowsInk($0.keyframe, strokes: strokes, marks: ownMarks) }
            let bare = own.filter { !keyframeShowsInk($0.keyframe, strokes: strokes, marks: ownMarks) }
            if !inked.isEmpty {
                let (frames, info) = Autocrop.annotateAndCrop(
                    inked.map { ($0.keyframe, $0.frame) }, baseline: baselines[index], settings: inkedCropSettings,
                    target: screen, durationMs: until, strokes: strokes, marks: ownMarks, events: events,
                    windows: input.windows.filter { inside($0.t) }, cursor: input.cursor.filter { inside($0.t) },
                    draw: draw
                )
                cropped += frames
                if let info { crops.append(info) }
            }
            if !bare.isEmpty {
                let (frames, _) = Autocrop.annotateAndCrop(
                    bare.map { ($0.keyframe, $0.frame) }, baseline: nil, settings: nil,
                    target: screen, durationMs: until, strokes: strokes, marks: ownMarks, events: events,
                    windows: [], cursor: [], draw: draw
                )
                cropped += frames
                let (w, h) = screen.logicalSize
                crops.append(AutocropInfo(label: wholeScreenLabel, crops: bare.map {
                    KeyframeCrop(index: $0.keyframe.index, x: 0, y: 0, width: w.rounded(), height: h.rounded(), kind: .full, reason: "no ink: the whole screen")
                }))
            }
        }
        cropped.sort { $0.0.index < $1.0.index }
        let autocrop = mergedAutocrop(crops)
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
                durationMs: piece.durationMs,
                target: piece.display.flatMap { $0 == record.display ? nil : HexAnnotation.Target(displayId: $0.id, frame: targetFrame($0)) }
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

/// A display as Hex's target frame.
func targetFrame(_ display: FilmDisplay) -> TargetFrame {
    TargetFrame(x: display.frame.x, y: display.frame.y, width: display.frame.width, height: display.frame.height, scale: display.scale)
}

/// The moments' autocrops as one: every keyframe's crop, in keyframe order, and their labels.
func mergedAutocrop(_ infos: [AutocropInfo]) -> AutocropInfo? {
    guard let first = infos.first else { return nil }
    guard infos.count > 1 else { return first }
    var labels: [String] = []
    for info in infos where !labels.contains(info.label) { labels.append(info.label) }
    // The whole screen is no crop: named only when nothing was cropped.
    if labels.count > 1 { labels.removeAll { $0 == wholeScreenLabel } }
    return AutocropInfo(label: labels.joined(separator: "; "), crops: infos.flatMap(\.crops).sorted { $0.index < $1.index }, changes: infos.flatMap(\.changes))
}

/// What autocrop says of keyframes shown whole.
let wholeScreenLabel = "the whole screen"

/// Hex's autocrop for a keyframe drawn with ink, with room around it: twice Hex's margin (0.15)
/// and at least 40 % of the screen's longer side (Hex: 25 %). « Des fois ici c'est trop zoomé »
/// (Téo's fifth test).
let inkedCropSettings: Autocrop.Settings = {
    var settings = Autocrop.Settings()
    settings.context = 0.3
    settings.maxZoom = 2.5
    return settings
}()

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
    /// The display it filmed; nil: the record's.
    public let display: FilmDisplay?

    public init(fromMs: UInt64, toMs: UInt64, display: FilmDisplay? = nil) {
        self.fromMs = fromMs
        self.toMs = toMs
        self.display = display
    }
}

/// The moments of a record: its pieces in time order; the whole span when it has none.
public func annotationMoments(_ record: AnnotationRecord) -> [AnnotationMoment] {
    let duration = (record.endNs >= record.startNs ? record.endNs - record.startNs : 0) / 1_000_000
    let pieces = record.pieces.filter { $0.error == nil }.sorted { $0.startNs < $1.startNs }
    guard !pieces.isEmpty else { return [AnnotationMoment(fromMs: 0, toMs: duration)] }
    return pieces.map { piece in
        let from = piece.startNs > record.startNs ? (piece.startNs - record.startNs) / 1_000_000 : 0
        return AnnotationMoment(fromMs: from, toMs: from + piece.durationMs, display: piece.display)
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

/// Which moment a time belongs to: a moment holds what came since the one before ended (the
/// stroke that started it precedes its film); the last one holds the rest.
public func momentIndex(of t: UInt64, in moments: [AnnotationMoment]) -> Int {
    guard moments.count > 1 else { return 0 }
    return moments.indices.dropLast().first { t < moments[$0].toMs } ?? moments.count - 1
}

/// Hex's keyframe selection, moment by moment: each moment gets its keyframes from its own stills,
/// marks, events and words, so a moment with no mark still has one; the budget is shared so the
/// whole stays near Hex's 12, each moment allowed two at least. With one moment, Hex's selection
/// as it is. Then near-repeats go (`dropRepeatedKeyframes`), each moment keeping one.
public func selectMomentKeyframes(
    stills: [RgbaFrame], moments: [AnnotationMoment], marks: inout [Mark], strokes: [Stroke], events: [InteractionEvent], transcript: TranscriptData, durationMs: UInt64,
    windows: [WindowSnapshot] = []
) -> [(keyframe: Keyframe, frame: RgbaFrame)] {
    guard moments.count > 1 else {
        let selected = selectKeyframes(frames: stills, marks: &marks, events: events, transcript: transcript, maxKeyframes: keyframeBudget(durationMs: durationMs))
        return dropRepeatedKeyframes(selected, moments: selected.map { _ in 0 }, strokes: strokes, marks: &marks, windows: windows)
    }
    var selected: [(keyframe: Keyframe, frame: RgbaFrame)] = []
    var momentOf: [Int] = []
    let share = max(2, maxKeyframes / moments.count)
    for (index, moment) in moments.enumerated() {
        let inside: (UInt64) -> Bool = { momentIndex(of: $0, in: moments) == index }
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
            momentOf.append(index)
        }
        for (position, markIndex) in markIndices.enumerated() {
            var mark = own[position]
            mark.frame = mark.frame.map { renamed[$0] ?? $0 }
            marks[markIndex] = mark
        }
    }
    return dropRepeatedKeyframes(selected, moments: momentOf, strokes: strokes, marks: &marks, windows: windows)
}
