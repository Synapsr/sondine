// The finish of an annotation, end to end on a synthetic film (ADR 065): keyframes chosen on
// frames decoded from the pieces, inked, autocropped, the sheet, and Hex's `annotation.json`.

import AVFoundation
import CoreVideo
import Foundation
import SondineAnnotate
import Testing

/// A film of `seconds` at 10 fps, 320 × 200: dark grey, then light from `switchAt` on (a scene
/// change), with a bright block that moves, so frames differ.
private func writeFilm(_ url: URL, seconds: Int, switchAt: Int) async throws {
    let (w, h) = (320, 200)
    let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
    let input = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: w, AVVideoHeightKey: h])
    let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey as String: w, kCVPixelBufferHeightKey as String: h,
    ])
    writer.add(input)
    #expect(writer.startWriting())
    writer.startSession(atSourceTime: .zero)
    for index in 0 ..< seconds * 10 {
        while !input.isReadyForMoreMediaData { try await Task.sleep(for: .milliseconds(5)) }
        var made: CVPixelBuffer?
        CVPixelBufferCreate(kCFAllocatorDefault, w, h, kCVPixelFormatType_32BGRA, nil, &made)
        let buffer = try #require(made)
        CVPixelBufferLockBaseAddress(buffer, [])
        let base = try #require(CVPixelBufferGetBaseAddress(buffer)).assumingMemoryBound(to: UInt8.self)
        let row = CVPixelBufferGetBytesPerRow(buffer)
        let shade: UInt8 = index >= switchAt * 10 ? 220 : 40
        for y in 0 ..< h {
            for x in 0 ..< w {
                let p = base + y * row + x * 4
                let block = abs(x - (index * 3) % w) < 20 && y < 40
                let v = block ? 255 - shade : shade
                (p[0], p[1], p[2], p[3]) = (v, v, v, 255)
            }
        }
        CVPixelBufferUnlockBaseAddress(buffer, [])
        #expect(adaptor.append(buffer, withPresentationTime: CMTime(value: CMTimeValue(index), timescale: 10)))
    }
    input.markAsFinished()
    writer.endSession(atSourceTime: CMTime(value: CMTimeValue(seconds * 10), timescale: 10))
    await writer.finishWriting()
    #expect(writer.status == .completed)
}

private func circle(_ t0: UInt64) -> Stroke {
    let pts = (0 ... 40).flatMap { i -> [Int32] in
        let a = 2 * Double.pi * Double(i) / 38
        return [Int32(5_000 + 1_500 * cos(a)), Int32(5_000 + 2_000 * sin(a)), Int32(i * 12)]
    }
    return Stroke(t0: t0, t1: t0 + 480, fw: 640, fh: 400, pts: pts)
}

struct AnnotationFinishTests {
    @Test func aFilmBecomesKeyframesASheetAndHexsManifest() async throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "sondine-annotate-finish-\(UUID().uuidString)")
        try FilmFolder.create(folder)
        defer { try? FileManager.default.removeItem(at: folder) }
        try await writeFilm(folder.appending(path: "piece-001.mp4"), seconds: 4, switchAt: 2)
        let start: UInt64 = 1_000_000_000_000
        let record = AnnotationRecord(
            name: "annotation-001.json", startNs: start, endNs: start + 4_000_000_000,
            display: FilmDisplay(id: 1, frame: FilmRect(x: 0, y: 0, width: 640, height: 400), scale: 0.5),
            pieces: [FilmPiece(file: "piece-001.mp4", kind: .filmed, startNs: start, durationMs: 4_000, width: 320, height: 200, fps: 10)],
            strokes: [circle(800)], events: [.click(t: 3_000, x: 0.2, y: 0.2, button: "left")]
        )
        try record.publish(in: folder)

        let annotation = try AnnotationFinish.run(FinishInput(record: record, filmFolder: folder, createdAtMs: 42))
        let out = AnnotationFinish.folder(for: record, in: folder)
        #expect(out.lastPathComponent == "annotation-001")
        #expect(try HexAnnotation.read(out.appending(path: "annotation.json")) == annotation)
        #expect(annotation.createdAtMs == 42)
        #expect(annotation.durationMs == 4_000)
        #expect(annotation.target.mode == "display")
        #expect(annotation.videoSegments == [HexAnnotation.Segment(file: "../piece-001.mp4", kind: .filmed, startMs: 0, durationMs: 4_000)])
        #expect(annotation.video == "../piece-001.mp4")
        #expect(!annotation.keyframes.isEmpty)
        for keyframe in annotation.keyframes {
            #expect(keyframe.file.hasSuffix(".jpg"))
            #expect(FileManager.default.fileExists(atPath: out.appending(path: keyframe.file).path(percentEncoded: false)))
        }
        // The circle is on a keyframe, and its file is that keyframe's.
        let mark = try #require(annotation.marks.first)
        #expect(mark.shape == .circle)
        #expect(annotation.keyframes.contains { $0.markId == mark.id && $0.file == mark.frame })
        let sheet = try Data(contentsOf: out.appending(path: annotation.contactSheet))
        #expect(sheet.starts(with: [0xFF, 0xD8]), "a JPEG")

        // Again, with words: a cue word over the scene change; the frames are replaced, none left.
        let words = TranscriptData(source: "sondine", text: "regardez ici", segments: [TranscriptSegment(t0: 1_900, t1: 2_600, text: "regardez ici")],
                                   words: [WordTiming(t0: 1_900, t1: 2_200, text: "regardez"), WordTiming(t0: 2_250, t1: 2_600, text: "ici")])
        let again = try AnnotationFinish.run(FinishInput(record: record, filmFolder: folder, transcript: words, createdAtMs: 42))
        #expect(again.keyframes.contains { $0.said?.contains("regardez") == true })
        let files = try FileManager.default.contentsOfDirectory(atPath: out.appending(path: "frames").path(percentEncoded: false))
        #expect(files.count == again.keyframes.count)
    }

    @Test func eventsEncodeAsHexsDo() throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        let json = String(decoding: try encoder.encode(InteractionEvent.click(t: 5, x: 0.5, y: 0.25, button: "left")), as: UTF8.self)
        #expect(json == #"{"button":"left","kind":"click","t":5,"x":0.5,"y":0.25}"#)
        let back = try JSONDecoder().decode(InteractionEvent.self, from: Data(#"{"kind":"drag","t":1,"t1":2,"x0":0,"y0":0,"x1":1,"y1":1}"#.utf8))
        #expect(back == .drag(t: 1, t1: 2, x0: 0, y0: 0, x1: 1, y1: 1))
    }
}
