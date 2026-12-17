// Ported from Hex (github.com/anomalyco/hex, MIT, Copyright (c) 2026 Christopher Langton):
// crates/capture/src/capture/candidates.rs and capture.rs's constants, at commit 2bf034f.
// See HEX-LICENSE and UPSTREAM.md beside this file.

/// How often a small still is taken while filming, for scene changes and keyframes.
public let candidateSampleIntervalMs: UInt64 = 220
/// The stills' long edge: they only feed scene diffs; keyframes are decoded from the film.
public let candidateLongEdge: Double = 480
/// The stills' memory ceiling, however long the annotation runs.
public let candidateBudgetBytes = 384 << 20

/// A small still taken while filming.
public struct CandidateFrame: Sendable, Equatable {
    /// Milliseconds from the annotation's start.
    public let tMs: UInt64
    public let width: Int
    public let height: Int
    /// RGBA, `width × height × 4` bytes.
    public let rgba: [UInt8]

    public init(tMs: UInt64, width: Int, height: Int, rgba: [UInt8]) {
        self.tMs = tMs
        self.width = width
        self.height = height
        self.rgba = rgba
    }
}

/// The stills of an annotation, bounded in memory. When full it drops every other one (keeping
/// the first and the ones taken for a click, stroke or key) and samples half as often from then
/// on, so a long annotation keeps its whole timeline, evenly, at a coarser step.
public struct CandidateBuffer: Sendable {
    private var frames: [(frame: CandidateFrame, urgent: Bool)] = []
    private var cap = 0
    private let budget: Int
    public private(set) var intervalMs: UInt64 = candidateSampleIntervalMs

    public init(budgetBytes: Int = candidateBudgetBytes) {
        budget = budgetBytes
    }

    public var count: Int { frames.count }

    public mutating func push(_ frame: CandidateFrame, urgent: Bool) {
        if cap == 0 {
            cap = min(max(budget / max(frame.rgba.count, 1), 60), 1_200)
        }
        frames.append((frame, urgent))
        if frames.count >= cap { thin() }
    }

    private mutating func thin() {
        var regular = 0
        var kept: [(frame: CandidateFrame, urgent: Bool)] = []
        for (index, entry) in frames.enumerated() {
            let keep = index == 0 || entry.urgent || regular % 2 == 0
            if !entry.urgent { regular += 1 }
            if keep { kept.append(entry) }
        }
        // Mostly urgent frames (a storm of clicks): thin those too.
        if kept.count > cap * 3 / 4 {
            kept = kept.enumerated().filter { $0.offset % 2 == 0 }.map(\.element)
        }
        frames = kept
        intervalMs *= 2
    }

    /// Forgets stills taken after `tMs`, except the first.
    public mutating func dropSince(_ tMs: UInt64) {
        var index = 0
        frames.removeAll { entry in
            index += 1
            return index != 1 && entry.frame.tMs > tMs
        }
    }

    public var all: [CandidateFrame] { frames.map(\.frame) }
}
