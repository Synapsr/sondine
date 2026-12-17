// Ported from Hex (github.com/anomalyco/hex, MIT, Copyright (c) 2026 Christopher Langton):
// the shared types of crates/router/src/model.rs (`Keyframe`, `KeyframeReason`, the transcript,
// `TargetFrame`, `RgbaFrame`), at commit 2bf034f. See HEX-LICENSE and UPSTREAM.md beside this file.

/// A frame in memory, RGBA8, for keyframe choice and drawing (Hex's `RgbaFrame`). The stills
/// taken while filming are these.
public typealias RgbaFrame = CandidateFrame

/// The filmed target, in global top-left points, and its pixels per point.
public struct TargetFrame: Codable, Sendable, Equatable {
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double
    public var scale: Double

    public init(x: Double, y: Double, width: Double, height: Double, scale: Double) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
        self.scale = scale
    }

    /// Size in points, at least 1 each way.
    public var logicalSize: (width: Double, height: Double) { (max(width, 1), max(height, 1)) }
}

/// Why a keyframe was chosen.
public enum KeyframeReason: String, Codable, Sendable {
    case mark
    case click
    case laser
    case sceneChange = "scene_change"
    case speech
    case initial
}

/// One chosen frame of an annotation: when, why, its file once drawn, what was said over it.
public struct Keyframe: Codable, Sendable, Equatable {
    public var index: Int
    /// Milliseconds from the annotation's start.
    public var t: UInt64
    public var reason: KeyframeReason
    public var file: String
    /// What made it, as a sentence (a mark's description, a click…).
    public var event: String
    public var said: String?
    public var markId: String?
    public var cursor: [Float]?

    public init(index: Int, t: UInt64, reason: KeyframeReason, file: String, event: String, said: String? = nil, markId: String? = nil, cursor: [Float]? = nil) {
        self.index = index
        self.t = t
        self.reason = reason
        self.file = file
        self.event = event
        self.said = said
        self.markId = markId
        self.cursor = cursor
    }
}

/// A transcript segment, times in milliseconds from the annotation's start.
public struct TranscriptSegment: Codable, Sendable, Equatable {
    public var t0: UInt64
    public var t1: UInt64
    public var text: String

    public init(t0: UInt64, t1: UInt64, text: String) {
        self.t0 = t0
        self.t1 = t1
        self.text = text
    }
}

/// A word and its times, in milliseconds from the annotation's start.
public struct WordTiming: Codable, Sendable, Equatable {
    public var t0: UInt64
    public var t1: UInt64
    public var text: String

    public init(t0: UInt64, t1: UInt64, text: String) {
        self.t0 = t0
        self.t1 = t1
        self.text = text
    }
}

/// What was said during an annotation. In Sondine it comes from the conversation's own
/// transcript (live words from Parakeet, then the final transcript), never from a recording of
/// the annotation's own (ADR 065). `estimated` when the words' times were spread over their
/// segment (a transcript without word times takes its segment's time).
public struct TranscriptData: Codable, Sendable, Equatable {
    public var source: String
    public var model: String?
    public var text: String
    public var segments: [TranscriptSegment]
    public var words: [WordTiming]
    public var estimated: Bool

    public init(source: String = "", model: String? = nil, text: String = "", segments: [TranscriptSegment] = [], words: [WordTiming] = [], estimated: Bool = false) {
        self.source = source
        self.model = model
        self.text = text
        self.segments = segments
        self.words = words
        self.estimated = estimated
    }
}
