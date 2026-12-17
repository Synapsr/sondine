// Ported from Hex (github.com/anomalyco/hex, MIT, Copyright (c) 2026 Christopher Langton):
// crates/capture-core/src/manifest.rs (the recorder's manifest, its atomic publish and modes),
// at commit 2bf034f. See HEX-LICENSE and UPSTREAM.md beside this file.

import Darwin
import Foundation

/// What a film left in its folder: its pieces, on the continuous clock, and the clock pair that
/// times them (ADR 065). The recorder's manifest, as Hex's `capture.json`; the annotation's own
/// manifest (`annotation.json`, Hex's format) comes with the finish.
public struct FilmManifest: Codable, Sendable, Equatable {
    public static let version = 1
    public static let fileName = "film.json"

    public var version: Int
    public var clock: ClockPair
    public var display: FilmDisplay
    public var pieces: [FilmPiece]
    /// Why the film is missing pieces it should have, such as Screen Recording refused.
    public var missingPermissions: [String]

    public init(clock: ClockPair, display: FilmDisplay, pieces: [FilmPiece], missingPermissions: [String] = []) {
        version = FilmManifest.version
        self.clock = clock
        self.display = display
        self.pieces = pieces
        self.missingPermissions = missingPermissions
    }

    /// Reads a manifest; a newer version than this one is refused, as Hex refuses one.
    public static func read(_ url: URL) throws -> FilmManifest {
        let data = try Data(contentsOf: url)
        struct Head: Decodable { let version: Int }
        let head = try JSONDecoder().decode(Head.self, from: data)
        guard head.version <= version else { throw FilmManifestError.newer(head.version) }
        return try JSONDecoder().decode(FilmManifest.self, from: data)
    }

    /// The manifest's bytes: keys sorted, so the same film writes the same file.
    public func encoded() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return try encoder.encode(self)
    }

    /// Writes the manifest into `folder`, last: a private temporary file, synced, renamed over
    /// the name, and the folder synced. A reader sees the whole manifest or none.
    public func publish(in folder: URL) throws {
        try writeAtomically(try encoded(), to: folder.appending(path: FilmManifest.fileName))
    }
}

public enum FilmManifestError: Error, Equatable {
    case newer(Int)
    case io(String, Int32)
}

/// The display a film shows.
public struct FilmDisplay: Codable, Sendable, Equatable {
    /// Its `CGDirectDisplayID`.
    public var id: UInt32
    /// Its frame in global points, top-left origin.
    public var frame: FilmRect
    /// Pixels per point.
    public var scale: Double

    public init(id: UInt32, frame: FilmRect, scale: Double) {
        self.id = id
        self.frame = frame
        self.scale = scale
    }
}

/// One MP4 of a film.
public struct FilmPiece: Codable, Sendable, Equatable {
    public enum Kind: String, Codable, Sendable {
        /// Filmed at 60 fps by our writer: the only kind made since the last seconds' buffer went
        /// (ADR 065).
        case filmed
        /// The buffer's last seconds, at 15 fps: still read in annotations made before.
        case buffer
    }

    public var file: String
    public var kind: Kind
    /// Its first frame, in nanoseconds on the continuous clock.
    public var startNs: UInt64
    public var durationMs: UInt64
    public var width: UInt32
    public var height: UInt32
    public var fps: Int32
    /// What went wrong with this piece; the file may be missing.
    public var error: String?
    /// The display it filmed (ADR 065: each moment of a call films the display under the pointer);
    /// absent in a piece made before, which filmed its record's display.
    public var display: FilmDisplay?

    public init(file: String, kind: Kind, startNs: UInt64, durationMs: UInt64, width: UInt32, height: UInt32, fps: Int32, error: String? = nil, display: FilmDisplay? = nil) {
        self.file = file
        self.kind = kind
        self.startNs = startNs
        self.durationMs = durationMs
        self.width = width
        self.height = height
        self.fps = fps
        self.error = error
        self.display = display
    }
}

/// A film's folder: private to the user (`0700`), its files `0600` (Hex's modes). `name` is a
/// plain file name: no folder, not hidden, not the manifest's.
public enum FilmFolder {
    public static func create(_ url: URL) throws {
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        chmod(url.path(percentEncoded: false), 0o700)
    }

    public static func isPlainName(_ name: String) -> Bool {
        !name.isEmpty && name != FilmManifest.fileName && !name.hasPrefix(".")
            && !name.contains("/") && !name.contains("\\") && !name.contains("\0")
    }
}

/// Whether a capture left a film to show: a piece whose file is there, with frames in it. A
/// capture whose stream never started (Screen Recording withdrawn, ScreenCaptureKit silent) has
/// none, and leaves no annotation (ADR 065).
public func hasFilm(_ pieces: [FilmPiece], in folder: URL) -> Bool {
    pieces.contains { piece in
        piece.durationMs > 0 && FileManager.default.fileExists(atPath: folder.appending(path: piece.file).path(percentEncoded: false))
    }
}
