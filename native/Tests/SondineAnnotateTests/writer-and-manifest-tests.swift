// The writer and the manifest, after Hex's tests (github.com/anomalyco/hex, MIT, commit 2bf034f):
// crates/capture-core/src/video_writer.rs, final_frame_hold/tests.rs (what the hold promises) and
// manifest.rs. Every frame is drawn here; no test films the screen.

import AVFoundation
import CoreMedia
import CoreVideo
import Darwin
import Foundation
import SondineAnnotate
import Testing

private func temporaryFolder() throws -> URL {
    let url = FileManager.default.temporaryDirectory.appending(path: "sondine-annotate-tests-\(UUID().uuidString)")
    try FilmFolder.create(url)
    return url
}

/// A BGRA frame of `width`×`height`, its shade set by `index`, at `index / 60` s on the host clock
/// from `base` seconds.
private func sample(_ index: Int, width: Int = 640, height: Int = 360, base: Double = 1_000) throws -> CMSampleBuffer {
    var pixels: CVPixelBuffer?
    let attributes: [String: Any] = [kCVPixelBufferIOSurfacePropertiesKey as String: [:]]
    CVPixelBufferCreate(kCFAllocatorDefault, width, height, kCVPixelFormatType_32BGRA, attributes as CFDictionary, &pixels)
    let buffer = try #require(pixels)
    CVPixelBufferLockBaseAddress(buffer, [])
    let base0 = try #require(CVPixelBufferGetBaseAddress(buffer)).assumingMemoryBound(to: UInt8.self)
    let row = CVPixelBufferGetBytesPerRow(buffer)
    for y in 0 ..< height {
        for x in 0 ..< width {
            let p = base0 + y * row + x * 4
            p[0] = UInt8((x + index * 8) % 256)
            p[1] = UInt8((y + index * 4) % 256)
            p[2] = UInt8(index * 16 % 256)
            p[3] = 255
        }
    }
    CVPixelBufferUnlockBaseAddress(buffer, [])
    var format: CMVideoFormatDescription?
    CMVideoFormatDescriptionCreateForImageBuffer(allocator: kCFAllocatorDefault, imageBuffer: buffer, formatDescriptionOut: &format)
    var timing = CMSampleTimingInfo(
        duration: CMTime(value: 1, timescale: 60),
        presentationTimeStamp: CMTime(seconds: base + Double(index) / 60, preferredTimescale: 1_000_000_000),
        decodeTimeStamp: .invalid
    )
    var out: CMSampleBuffer?
    CMSampleBufferCreateReadyWithImageBuffer(allocator: kCFAllocatorDefault, imageBuffer: buffer, formatDescription: try #require(format), sampleTiming: &timing, sampleBufferOut: &out)
    return try #require(out)
}

private func finish(_ writer: ScreenWriter, at end: CMTime?) -> String? {
    let box = FinishBox()
    let done = DispatchSemaphore(value: 0)
    writer.finish(at: end) { error in
        box.error = error
        done.signal()
    }
    _ = done.wait(timeout: .now() + 20)
    return box.error
}

private final class FinishBox: @unchecked Sendable {
    var error: String?
}

/// The top-level boxes of an MP4, in order.
private func topLevelBoxes(_ url: URL) throws -> [String] {
    let data = try Data(contentsOf: url)
    var boxes: [String] = []
    var offset = 0
    while offset + 8 <= data.count {
        let size = data[offset ..< offset + 4].reduce(0) { $0 << 8 | Int($1) }
        boxes.append(String(decoding: data[offset + 4 ..< offset + 8], as: UTF8.self))
        guard size >= 8 else { break }
        offset += size
    }
    return boxes
}

private func videoTrack(_ url: URL) async throws -> (duration: Double, frames: Int, codec: FourCharCode, tags: [String]) {
    let asset = AVURLAsset(url: url)
    let duration = try await asset.load(.duration).seconds
    let track = try #require(try await asset.loadTracks(withMediaType: .video).first)
    let description = try #require(try await track.load(.formatDescriptions).first)
    let extensions = CMFormatDescriptionGetExtensions(description) as? [String: Any] ?? [:]
    let tags = [kCMFormatDescriptionExtension_ColorPrimaries, kCMFormatDescriptionExtension_TransferFunction, kCMFormatDescriptionExtension_YCbCrMatrix]
        .map { extensions[$0 as String] as? String ?? "" }
    let reader = try AVAssetReader(asset: asset)
    let output = AVAssetReaderTrackOutput(track: track, outputSettings: nil)
    reader.add(output)
    reader.startReading()
    var frames = 0
    while let next = output.copyNextSampleBuffer() {
        if CMSampleBufferGetNumSamples(next) > 0 { frames += 1 }
    }
    return (duration, frames, CMFormatDescriptionGetMediaSubType(description), tags)
}

struct ScreenWriterTests {
    /// video_writer.rs `writes_tagged_h264_and_hevc_movies_that_play_as_they_arrive`, for H.264.
    @Test func writesTaggedH264ThatPlaysAsItArrives() async throws {
        let folder = try temporaryFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let url = folder.appending(path: "piece.mp4")
        let writer = try ScreenWriter(url: url, size: (640, 360), fps: 60)
        writer.attach(atTicks: 0)
        for index in 0 ..< 30 {
            writer.append(try sample(index), status: .complete, displayTicks: UInt64(index + 1))
        }
        #expect(finish(writer, at: nil) == nil)
        let track = try await videoTrack(url)
        #expect(abs(track.duration - 0.5) < 0.001, "30 frames at 60 fps: \(track.duration) s")
        #expect(track.codec == kCMVideoCodecType_H264)
        // The same Rec. 709 tags whichever the codec, so neither reads washed out.
        #expect(track.tags == ["ITU_R_709_2", "ITU_R_709_2", "ITU_R_709_2"])
        // The header leads the samples: a browser or a chat app plays it before the end.
        #expect(try topLevelBoxes(url).filter { $0 != "free" && $0 != "wide" } == ["ftyp", "moov", "mdat"])
    }

    /// What final_frame_hold.rs promises: a still screen's film runs to the stop, for every
    /// reader, without a box to patch: the last frame is appended again at the stop.
    @Test func theLastFrameIsHeldToTheStop() async throws {
        let folder = try temporaryFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let url = folder.appending(path: "piece.mp4")
        let writer = try ScreenWriter(url: url, size: (640, 360), fps: 60)
        writer.attach(atTicks: 0)
        for index in 0 ..< 6 {
            writer.append(try sample(index), status: .complete, displayTicks: UInt64(index + 1))
        }
        // The screen stays still for two seconds after its last frame.
        let stop = CMTime(seconds: 1_000 + 5.0 / 60 + 2, preferredTimescale: 1_000_000_000)
        #expect(writer.duration(endingAt: stop).map { abs($0.seconds - (2 + 5.0 / 60)) < 0.001 } == true)
        #expect(finish(writer, at: stop) == nil)
        let track = try await videoTrack(url)
        #expect(track.duration >= 2 + 5.0 / 60, "the film ends at \(track.duration) s")
        #expect(track.frames == 7, "the last frame once more, at the stop")
    }

    /// video_writer.rs: idle, blank and suspended frames carry no new picture; frames before the
    /// output was attached are left out.
    @Test func onlyNewPicturesAfterTheAttachAreWritten() async throws {
        let folder = try temporaryFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let url = folder.appending(path: "piece.mp4")
        let writer = try ScreenWriter(url: url, size: (640, 360), fps: 60)
        writer.attach(atTicks: 100)
        writer.append(try sample(0), status: .complete, displayTicks: 99)
        writer.append(try sample(1), status: .complete, displayTicks: 101)
        writer.append(try sample(2), status: .idle, displayTicks: 102)
        writer.append(try sample(3), status: .blank, displayTicks: 103)
        writer.append(try sample(4), status: .started, displayTicks: 104)
        writer.append(try sample(5), status: nil, displayTicks: 105)
        #expect(writer.firstFrameTicks == 101)
        #expect(writer.appended == 2)
        #expect(finish(writer, at: nil) == nil)
    }

    /// A piece with no frame is removed and says so (video_writer.rs).
    @Test func aPieceWithNoFrameIsRemoved() throws {
        let folder = try temporaryFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let url = folder.appending(path: "piece.mp4")
        let writer = try ScreenWriter(url: url, size: (640, 360), fps: 60)
        #expect(finish(writer, at: nil) == "no frames were recorded")
        #expect(!FileManager.default.fileExists(atPath: url.path(percentEncoded: false)))
    }

    /// video_writer.rs `refuses_a_frame_no_h264_encoder_takes`: an error, not an exception.
    @Test func refusesAFrameNoH264EncoderTakes() throws {
        let folder = try temporaryFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        #expect(throws: ScreenWriterError.self) {
            try ScreenWriter(url: folder.appending(path: "wide.mp4"), size: (8_192, 4_320), fps: 60)
        }
    }
}

private func manifest() -> FilmManifest {
    FilmManifest(
        clock: ClockPair(hostTicks: 6_916_492_412_444, continuousTicks: 10_227_782_138_887, timebase: Timebase(numer: 125, denom: 3)),
        display: FilmDisplay(id: 1, frame: FilmRect(x: 0, y: 0, width: 1_710, height: 1_107), scale: 2),
        pieces: [
            FilmPiece(file: "piece-001.mp4", kind: .filmed, startNs: 426_160_365_468_374, durationMs: 3_565, width: 2_560, height: 1_656, fps: 60),
            FilmPiece(file: "piece-002.mp4", kind: .filmed, startNs: 426_159_317_063_041, durationMs: 8_683, width: 2_560, height: 1_656, fps: 60, error: nil),
        ]
    )
}

struct FilmManifestTests {
    /// manifest.rs `manifest_round_trips_through_its_file`, published as Hex publishes.
    @Test func roundTripsThroughItsFilePublishedPrivately() throws {
        let folder = try temporaryFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        try manifest().publish(in: folder)
        let url = folder.appending(path: FilmManifest.fileName)
        #expect(try FilmManifest.read(url) == manifest())
        let mode = try #require(try FileManager.default.attributesOfItem(atPath: url.path(percentEncoded: false))[.posixPermissions] as? Int)
        #expect(mode & 0o777 == 0o600)
        let folderMode = try #require(try FileManager.default.attributesOfItem(atPath: folder.path(percentEncoded: false))[.posixPermissions] as? Int)
        #expect(folderMode & 0o777 == 0o700)
        // Published by a rename: nothing temporary is left.
        #expect(try FileManager.default.contentsOfDirectory(atPath: folder.path(percentEncoded: false)) == [FilmManifest.fileName])
        // Published again, it replaces itself.
        try manifest().publish(in: folder)
        #expect(try FileManager.default.contentsOfDirectory(atPath: folder.path(percentEncoded: false)) == [FilmManifest.fileName])
    }

    /// manifest.rs `manifest_json_shape_is_stable`.
    @Test func itsJSONShapeIsStable() throws {
        let json = try #require(String(data: try manifest().encoded(), encoding: .utf8))
        #expect(json == #"{"clock":{"continuousTicks":10227782138887,"hostTicks":6916492412444,"timebase":{"denom":3,"numer":125}},"display":{"frame":{"height":1107,"width":1710,"x":0,"y":0},"id":1,"scale":2},"missingPermissions":[],"pieces":[{"durationMs":3565,"file":"piece-001.mp4","fps":60,"height":1656,"kind":"filmed","startNs":426160365468374,"width":2560},{"durationMs":8683,"file":"piece-002.mp4","fps":60,"height":1656,"kind":"filmed","startNs":426159317063041,"width":2560}],"version":1}"#)
    }

    /// manifest.rs `newer_manifests_are_refused`.
    @Test func newerManifestsAreRefused() throws {
        let folder = try temporaryFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let url = folder.appending(path: FilmManifest.fileName)
        try Data(#"{"version":2,"future":true}"#.utf8).write(to: url)
        #expect(throws: FilmManifestError.newer(2)) { try FilmManifest.read(url) }
    }

    /// plan.rs `names_must_be_plain_distinct_and_one_per_source`, for a piece's name.
    @Test func pieceNamesArePlain() {
        #expect(FilmFolder.isPlainName("piece-001.mp4"))
        #expect(!FilmFolder.isPlainName("../piece.mp4"))
        #expect(!FilmFolder.isPlainName(".hidden.mp4"))
        #expect(!FilmFolder.isPlainName(FilmManifest.fileName))
        #expect(!FilmFolder.isPlainName(""))
    }
}

struct AnnotationRecordTests {
    private func record() -> AnnotationRecord {
        let stroke = Stroke(t0: 1_000, t1: 1_400, fw: 1_710, fh: 1_107, pts: [1_000, 5_000, 0, 6_000, 5_000, 400])
        return AnnotationRecord(
            name: AnnotationRecord.fileName(1), startNs: 5_000_000_000, endNs: 12_000_000_000,
            display: FilmDisplay(id: 1, frame: FilmRect(x: 0, y: 0, width: 1_710, height: 1_107), scale: 2),
            pieces: [
                FilmPiece(file: "piece-003.mp4", kind: .filmed, startNs: 9_000_000_000, durationMs: 3_000, width: 2_560, height: 1_656, fps: 60),
                FilmPiece(file: "piece-002.mp4", kind: .filmed, startNs: 4_000_000_000, durationMs: 5_000, width: 2_560, height: 1_656, fps: 60),
            ],
            strokes: [stroke], events: [.click(t: 2_000, x: 0.5, y: 0.5, button: "left")]
        )
    }

    @Test func itsMarksComeFromItsStrokesAndItsPiecesAreInTimeOrder() {
        let record = record()
        #expect(record.name == "annotation-001.json")
        #expect(record.marks.map(\.shape) == [.underline])
        #expect(record.pieces.map(\.file) == ["piece-002.mp4", "piece-003.mp4"])
    }

    @Test func itIsPublishedPrivatelyAndReadBack() throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "sondine-annotate-tests-\(UUID().uuidString)")
        try FilmFolder.create(folder)
        defer { try? FileManager.default.removeItem(at: folder) }
        try record().publish(in: folder)
        let url = folder.appending(path: "annotation-001.json")
        #expect(try AnnotationRecord.read(url) == record())
        let mode = try #require(try FileManager.default.attributesOfItem(atPath: url.path(percentEncoded: false))[.posixPermissions] as? Int)
        #expect(mode & 0o777 == 0o600)
        try Data(#"{"version":2}"#.utf8).write(to: url)
        #expect(throws: FilmManifestError.newer(2)) { try AnnotationRecord.read(url) }
    }
}

/// A capture without film leaves no annotation (ADR 065, amended 2026-12-16).
struct CaptureFilmTests {
    @Test func aCaptureHasFilmOnlyWithAFileHoldingFrames() throws {
        let folder = try temporaryFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let piece = FilmPiece(file: "annotation-001.mp4", kind: .filmed, startNs: 1, durationMs: 1_500, width: 2, height: 2, fps: 60)
        #expect(!hasFilm([], in: folder), "the stream never started")
        #expect(!hasFilm([piece], in: folder), "no file")
        try Data([0]).write(to: folder.appending(path: piece.file))
        #expect(hasFilm([piece], in: folder))
        var empty = piece
        empty.durationMs = 0
        #expect(!hasFilm([empty], in: folder), "no frame")
    }

    @Test func anOlderBufferPieceStillReads() throws {
        let json = #"{"durationMs":8683,"file":"piece-002.mp4","fps":15,"height":1656,"kind":"buffer","startNs":1,"width":2560}"#
        let piece = try JSONDecoder().decode(FilmPiece.self, from: Data(json.utf8))
        #expect(piece.kind == .buffer)
    }

    /// A capture a stroke began: its stills are timed from the stroke, not from the film's start.
    @Test func stillsAreTimedFromTheAnnotationsOwnStart() async throws {
        let folder = try temporaryFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let seen = StartBox()
        let film = ScreenFilm(folder: folder, pieceName: "a.mp4", exclusions: FilmExclusions()) { event in
            if case let .annotationStarted(ticks) = event { seen.set(ticks) }
        }
        film.beginStills(atTicks: 12_345)
        film.perform([.annotationStarted])
        for _ in 0 ..< 100 where seen.value == nil { try await Task.sleep(for: .milliseconds(10)) }
        #expect(seen.value == 12_345)
    }
}

private final class StartBox: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: UInt64?
    func set(_ value: UInt64) { lock.withLock { stored = value } }
    var value: UInt64? { lock.withLock { stored } }
}
