// Ported from Hex (github.com/anomalyco/hex, MIT, Copyright (c) 2026 Christopher Langton):
// crates/router/src/model.rs (`ScrawlBundle`) and crates/router/src/bundle.rs (the package
// envelope `{"formatVersion": 1, "annotation": …}`, published last), at commit 2bf034f.
// See HEX-LICENSE and UPSTREAM.md beside this file.

import Foundation

/// An annotation's manifest in Hex's v1 format (docs/hex-annotation.md), so the finished
/// annotation reads as Hex's does: strokes, marks, events, keyframes with what was said, the
/// sheet, the film. Times are milliseconds from the annotation's start. Sondine adds, as v1
/// allows, `videoSegments` (the pieces of a paused film), `startNs` (its start on the continuous
/// clock, for the anchor) and no audio of its own: the conversation's tracks hold it (ADR 065).
public struct HexAnnotation: Codable, Sendable, Equatable {
    public static let formatVersion = 1
    public static let fileName = "annotation.json"

    public var version: Int
    public var id: String
    public var createdAtMs: UInt64
    public var durationMs: UInt64
    public var target: Target
    public var transcript: TranscriptData
    public var strokes: [Stroke]
    public var marks: [Mark]
    public var events: [InteractionEvent]
    public var keyframes: [Keyframe]
    public var contactSheet: String
    public var video: String?
    public var videoOffsetMs: UInt64
    public var autocrop: AutocropInfo?
    /// Sondine's additions.
    public var videoSegments: [Segment]
    public var startNs: UInt64

    public struct Target: Codable, Sendable, Equatable {
        public var mode: String
        public var displayId: UInt32
        public var frame: TargetFrame

        public init(displayId: UInt32, frame: TargetFrame) {
            mode = "display"
            self.displayId = displayId
            self.frame = frame
        }
    }

    /// One piece of film: its file (relative to the annotation's folder) and where it starts
    /// on the annotation's clock.
    public struct Segment: Codable, Sendable, Equatable {
        public var file: String
        public var kind: FilmPiece.Kind
        public var startMs: Int64
        public var durationMs: UInt64
        /// The display it filmed, when it is not the annotation's `target` (a moment of a call
        /// filmed on another display).
        public var target: Target?

        public init(file: String, kind: FilmPiece.Kind, startMs: Int64, durationMs: UInt64, target: Target? = nil) {
            self.file = file
            self.kind = kind
            self.startMs = startMs
            self.durationMs = durationMs
            self.target = target
        }
    }

    public init(
        id: String, createdAtMs: UInt64, durationMs: UInt64, target: Target, transcript: TranscriptData,
        strokes: [Stroke], marks: [Mark], events: [InteractionEvent], keyframes: [Keyframe], contactSheet: String,
        videoSegments: [Segment], autocrop: AutocropInfo?, startNs: UInt64
    ) {
        version = 1
        self.id = id
        self.createdAtMs = createdAtMs
        self.durationMs = durationMs
        self.target = target
        self.transcript = transcript
        self.strokes = strokes
        self.marks = marks
        self.events = events
        self.keyframes = keyframes
        self.contactSheet = contactSheet
        self.videoSegments = videoSegments
        video = videoSegments.first?.file
        // Video time = annotation time − offset, for the first piece.
        videoOffsetMs = UInt64(max(videoSegments.first?.startMs ?? 0, 0))
        self.autocrop = autocrop
        self.startNs = startNs
    }

    private struct Package: Codable {
        let formatVersion: Int
        let annotation: HexAnnotation
    }

    /// `{"formatVersion": 1, "annotation": …}`, keys sorted, written last and atomically.
    public func publish(in folder: URL) throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        try writeAtomically(try encoder.encode(Package(formatVersion: HexAnnotation.formatVersion, annotation: self)), to: folder.appending(path: HexAnnotation.fileName))
    }

    /// Reads a package; a newer format is refused, as Hex refuses one.
    public static func read(_ url: URL) throws -> HexAnnotation {
        let data = try Data(contentsOf: url)
        struct Head: Decodable { let formatVersion: Int }
        let head = try JSONDecoder().decode(Head.self, from: data)
        guard head.formatVersion <= formatVersion else { throw FilmManifestError.newer(head.formatVersion) }
        return try JSONDecoder().decode(Package.self, from: data).annotation
    }
}
