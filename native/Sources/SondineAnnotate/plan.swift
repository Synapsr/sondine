// Ported from Hex (github.com/anomalyco/hex, MIT, Copyright (c) 2026 Christopher Langton):
// crates/capture-core/src/plan.rs and av_writer.rs's rate ceiling, at commit 2bf034f.
// See HEX-LICENSE and UPSTREAM.md beside this file.

import Foundation

/// The film's numbers, from Hex's Annotate (ADR 065).
public enum FilmPlan {
    /// Frames a second while filming (Hex's `macos_recording.rs`).
    public static let filmingFps: Int32 = 60
    /// Frames a second while only the last 15 seconds are kept (Hex's `replay/sck.rs`).
    public static let bufferFps: Int32 = 15
    /// The longest side of a whole display's film, in pixels.
    public static let displayLongEdge: UInt32 = 2_560
    /// What the buffer exports at a restart: its most, 15 seconds.
    public static let bufferSeconds: Double = 15
    /// How long an export may take (Hex's `EXPORT_WAIT`).
    public static let exportTimeout: Double = 8
    /// The stream's sample queue while filming, and while only the buffer runs.
    public static let filmingQueueDepth = 8
    public static let bufferQueueDepth = 4
    /// How much detail the writer keeps, from 0 to 1: the knee measured on Retina text.
    public static let quality: Double = 0.7
}

/// How a film is encoded. Sondine films with H.264 High; HEVC is kept for the sizes' rules,
/// which Hex's tests cover for both.
public enum ScreenCodec: Sendable, Equatable {
    case h264
    case hevc

    /// How much a `long`×`short` pixel frame shrinks to be one the encoder takes: 1 when it
    /// already is.
    func fit(long: Double, short: Double) -> Double {
        switch self {
        case .hevc:
            return min(8_192 / long, 4_320 / short, 1)
        case .h264:
            // At most 4096 a side and 4096×2304 in all (level 5.2); larger fits 3840×2160.
            if long <= 4_096, long * short <= 4_096 * 2_304 { return 1 }
            return min(3_840 / long, ((3_840 * 2_160) / (long * short)).squareRoot(), 1)
        }
    }
}

/// A rectangle in points.
public struct FilmRect: Sendable, Equatable, Codable {
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double

    public init(x: Double, y: Double, width: Double, height: Double) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }

    var isValid: Bool {
        x.isFinite && y.isFinite && width.isFinite && height.isFinite && width > 0 && height > 0
    }

    /// The part of `self` inside `bounds`, if any.
    public func intersection(_ bounds: FilmRect) -> FilmRect? {
        let left = max(x, bounds.x)
        let top = max(y, bounds.y)
        let right = min(x + width, bounds.x + bounds.width)
        let bottom = min(y + height, bounds.y + bounds.height)
        let rect = FilmRect(x: left, y: top, width: right - left, height: bottom - top)
        return rect.isValid ? rect : nil
    }
}

/// The encoded size of a source `points` large at `scale` pixels per point, with its long edge at
/// most `longEdge` pixels. Never above the source's own pixels or what `codec` takes; both sides
/// even, as H.264 and HEVC want. `codec` nil is the system's recording output, which takes any.
public func filmOutputSize(
    points: (width: Double, height: Double),
    scale: Double,
    longEdge: UInt32?,
    codec: ScreenCodec?
) -> (width: UInt32, height: UInt32)? {
    let (width, height) = points
    guard width.isFinite, height.isFinite, width > 0, height > 0 else { return nil }
    let native = scale.isFinite && scale > 0 ? scale : 1
    var factor = longEdge.map { min(Double($0) / max(width, height), native) } ?? native
    if let codec {
        factor *= codec.fit(long: max(width, height) * factor, short: min(width, height) * factor)
    }
    func side(_ points: Double) -> UInt32? {
        let pixels = (points * factor).rounded()
        guard pixels.isFinite, pixels <= Double(UInt32.max) else { return nil }
        return max(UInt32(pixels) & ~1, 2)
    }
    guard let w = side(width), let h = side(height) else { return nil }
    return (w, h)
}

/// The most bits a second a `width`×`height` screen film spends at `quality` (0 to 1): 8.33
/// Mbit/s per root megapixel at 0.7, clamped to 1.5–40 Mbit/s. VideoToolbox's hardware encoders
/// take this ceiling (`DataRateLimits`) in place of constant quality, so it is what `quality` sets
/// (Hex measured it on an M5 Max; see `av_writer.rs`).
public func filmPeakBitRate(width: UInt32, height: UInt32, quality: Double) -> UInt32 {
    let megapixels = Double(width) * Double(height) / 1_000_000
    let share = min(max(pow(quality / FilmPlan.quality, 2), 0.2), 1)
    let bits = 8_330_000 * megapixels.squareRoot() * share
    return UInt32(min(max(bits, 1_500_000), 40_000_000).rounded())
}
