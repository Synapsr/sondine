// Ported from Hex (github.com/anomalyco/hex, MIT, Copyright (c) 2026 Christopher Langton):
// the role of `movie_frames_at` in crates/capture/src/pipeline.rs (frames decoded from the film
// at given times), at commit 2bf034f. See HEX-LICENSE and UPSTREAM.md beside this file.
//
// Departures (ADR 065): Hex decodes one movie through its helper; a Sondine film is several
// pieces on the continuous clock, with gaps where it was paused, so each time finds its piece and
// a time in a gap takes the last frame of the piece before it (the screen was still).

import AVFoundation
import CoreGraphics
import CoreMedia
import Foundation

public enum FrameDecoderError: Error, Equatable {
    /// No piece of the film has a readable file.
    case noPieces
    /// A frame could not be decoded from a piece.
    case undecodable(file: String, ms: UInt64)
}

/// Waits for an asynchronous call. The finish runs off the main thread, so blocking is fine.
private final class BlockingBox<T>: @unchecked Sendable {
    var result: Result<T, any Error>?
}

/// Decodes RGBA frames from a film's pieces at `timesMs`, milliseconds from the annotation's
/// start (`annotationStartNs` on the continuous clock), each frame stamped with its time asked
/// for. Exact times (no tolerance), the track's transform applied, full size unless `maxEdge`
/// (pixels) is given. A time before the first piece takes its first frame; a time in a gap, or past
/// the last piece, takes the last frame of the piece before it. Pieces with an error or a missing
/// file are skipped.
public func decodeFilmFrames(atMs timesMs: [UInt64], annotationStartNs: UInt64, pieces: [FilmPiece], folder: URL, maxEdge: Int = 0) throws -> [RgbaFrame] {
    guard !timesMs.isEmpty else { return [] }
    let usable = pieces
        .filter { $0.error == nil && FileManager.default.fileExists(atPath: folder.appending(path: $0.file).path(percentEncoded: false)) }
        .sorted { $0.startNs < $1.startNs }
    guard let first = usable.first else { throw FrameDecoderError.noPieces }
    var decoders: [String: PieceDecoder] = [:]
    func decoder(_ piece: FilmPiece) -> PieceDecoder {
        if let existing = decoders[piece.file] { return existing }
        let made = PieceDecoder(url: folder.appending(path: piece.file), maxEdge: maxEdge)
        decoders[piece.file] = made
        return made
    }
    return try timesMs.map { tMs in
        let (product, overflow) = tMs.multipliedReportingOverflow(by: 1_000_000)
        let absolute = overflow ? UInt64.max : annotationStartNs.addingReportingOverflow(product).partialValue
        let image: CGImage?
        let piece: FilmPiece
        if absolute < first.startNs {
            piece = first
            image = decoder(first).frame(atNs: 0)
        } else {
            piece = usable.last { $0.startNs <= absolute } ?? first
            let offset = absolute - piece.startNs
            let d = decoder(piece)
            if offset < piece.durationMs * 1_000_000 {
                image = d.frame(atNs: offset) ?? d.lastFrame()
            } else {
                image = d.lastFrame()
            }
        }
        guard let image, let frame = rgbaFrame(ofVideo: image, tMs: tMs) else {
            throw FrameDecoderError.undecodable(file: piece.file, ms: tMs)
        }
        return frame
    }
}

/// One piece's image generator, exact.
private final class PieceDecoder {
    let asset: AVURLAsset
    let exact: AVAssetImageGenerator
    private var duration: CMTime?

    init(url: URL, maxEdge: Int) {
        asset = AVURLAsset(url: url)
        exact = AVAssetImageGenerator(asset: asset)
        exact.appliesPreferredTrackTransform = true
        exact.requestedTimeToleranceBefore = .zero
        exact.requestedTimeToleranceAfter = .zero
        if maxEdge > 0 { exact.maximumSize = CGSize(width: maxEdge, height: maxEdge) }
    }

    func frame(atNs ns: UInt64) -> CGImage? {
        image(exact, at: CMTime(value: CMTimeValue(clamping: ns), timescale: 1_000_000_000))
    }

    /// The frame on screen when the piece ends: exact, just before its end (a generator allowed
    /// to look before the time takes the nearest sync frame instead).
    func lastFrame() -> CGImage? {
        let end = loadDuration()
        guard end.isNumeric else { return nil }
        for backMs in [1, 20, 100] as [Int64] {
            let time = CMTimeMaximum(.zero, CMTimeSubtract(end, CMTime(value: backMs, timescale: 1_000)))
            if let frame = image(exact, at: time) { return frame }
        }
        return nil
    }

    private func loadDuration() -> CMTime {
        if let duration { return duration }
        let box = BlockingBox<CMTime>()
        let done = DispatchSemaphore(value: 0)
        let asset = asset
        Task.detached {
            do {
                box.result = .success(try await asset.load(.duration))
            } catch {
                box.result = .failure(error)
            }
            done.signal()
        }
        done.wait()
        let loaded = (try? box.result?.get()) ?? .positiveInfinity
        duration = loaded
        return loaded
    }

    private func image(_ generator: AVAssetImageGenerator, at time: CMTime) -> CGImage? {
        guard time.isValid, time.isNumeric else { return nil }
        let box = BlockingBox<CGImage>()
        let done = DispatchSemaphore(value: 0)
        generator.generateCGImageAsynchronously(for: time) { image, _, error in
            box.result = image.map { .success($0) } ?? .failure(error ?? FrameDecoderError.noPieces)
            done.signal()
        }
        done.wait()
        return try? box.result?.get()
    }
}

/// A video frame as an opaque RGBA frame in sRGB.
private func rgbaFrame(ofVideo image: CGImage, tMs: UInt64) -> RgbaFrame? {
    let (w, h) = (image.width, image.height)
    guard w > 0, h > 0 else { return nil }
    var bytes = [UInt8](repeating: 0, count: w * h * 4)
    let drawn = bytes.withUnsafeMutableBytes { raw -> Bool in
        guard let ctx = CGContext(
            data: raw.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: renderColorSpace,
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
        ) else { return false }
        ctx.setBlendMode(.copy)
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        return true
    }
    guard drawn else { return nil }
    for i in stride(from: 3, to: bytes.count, by: 4) { bytes[i] = 255 }
    return RgbaFrame(tMs: tMs, width: w, height: h, rgba: bytes)
}
