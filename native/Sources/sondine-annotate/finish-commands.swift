import Foundation
import SondineAnnotate

/// `sondine-annotate keyframes --folder <film folder> --record <annotation-NNN.json> [--transcript <json>]`:
/// the finish again, from the film's pieces, with what was said (ADR 065: when the final
/// transcript comes, core asks for the keyframes again). Keeps the first finish's time.
func runKeyframes(folder: URL, recordName: String, transcriptPath: String?) {
    do {
        let record = try AnnotationRecord.read(folder.appending(path: recordName))
        let transcript = try transcriptPath.map { try JSONDecoder().decode(TranscriptData.self, from: Data(contentsOf: URL(filePath: $0))) } ?? TranscriptData()
        let previous = try? HexAnnotation.read(AnnotationFinish.folder(for: record, in: folder).appending(path: HexAnnotation.fileName))
        let annotation = try AnnotationFinish.run(FinishInput(
            record: record, filmFolder: folder, windows: record.windows ?? [], cursor: record.cursor ?? [],
            transcript: transcript, createdAtMs: previous?.createdAtMs ?? UInt64(Date().timeIntervalSince1970 * 1_000)
        ))
        emit(["keyframes": annotation.keyframes.count, "sheet": annotation.contactSheet, "autocrop": annotation.autocrop?.label ?? NSNull()])
    } catch {
        fail("the keyframes were not made: \(error)")
    }
}

/// `sondine-annotate zoom --folder <film folder> --record <annotation-NNN.json> --at <M:SS.mmm|ms|phrase>
/// [--span <s>] [--frames <n>] --out <file.png>`: Hex's zoom, frames around a moment with the ink
/// drawn in and each labelled, while the film is kept.
func runZoom(folder: URL, recordName: String, at: String, spanSeconds: Double, count: Int, out: URL, transcriptPath: String?) {
    do {
        let record = try AnnotationRecord.read(folder.appending(path: recordName))
        let transcript = try transcriptPath.map { try JSONDecoder().decode(TranscriptData.self, from: Data(contentsOf: URL(filePath: $0))) } ?? TranscriptData()
        let durationMs = (record.endNs - record.startNs) / 1_000_000
        let focus: ZoomFocus = record.marks.first { $0.id == at }.map { .mark($0) } ?? .at(at)
        let plan = try planZoom(focus: focus, spanMs: UInt64(spanSeconds * 1_000), count: count, durationMs: durationMs, transcript: transcript)
        let frames = try decodeFilmFrames(atMs: plan.times, annotationStartNs: record.startNs, pieces: record.pieces, folder: folder)
        let sheet = try renderZoom(plan: plan, frames: frames, strokes: record.strokes, marks: record.marks, events: record.events, transcript: transcript)
        try writeAtomically(try encodePNG(sheet.image), to: out)
        emit(["zoom": out.path(percentEncoded: false), "cells": sheet.cells.count, "fromMs": plan.fromMs, "toMs": plan.toMs])
    } catch {
        fail("no zoom: \(error)")
    }
}
