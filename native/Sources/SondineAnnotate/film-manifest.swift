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
        let data = try encoded()
        let target = folder.appending(path: FilmManifest.fileName)
        let temporary = folder.appending(path: ".\(FilmManifest.fileName).\(UUID().uuidString).tmp")
        let fd = open(temporary.path(percentEncoded: false), O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw FilmManifestError.io("open", errno) }
        var failed: Int32 = 0
        data.withUnsafeBytes { bytes in
            var offset = 0
            while offset < bytes.count {
                let written = write(fd, bytes.baseAddress! + offset, bytes.count - offset)
                if written < 0 {
                    if errno == EINTR { continue }
                    failed = errno
                    return
                }
                offset += written
            }
        }
        if failed == 0, fsync(fd) != 0 { failed = errno }
        close(fd)
        guard failed == 0 else {
            unlink(temporary.path(percentEncoded: false))
            throw FilmManifestError.io("write", failed)
        }
        guard rename(temporary.path(percentEncoded: false), target.path(percentEncoded: false)) == 0 else {
            let code = errno
            unlink(temporary.path(percentEncoded: false))
            throw FilmManifestError.io("rename", code)
        }
        let dir = open(folder.path(percentEncoded: false), O_RDONLY | O_CLOEXEC)
        if dir >= 0 {
            fsync(dir)
            close(dir)
        }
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
        /// Filmed at 60 fps by our writer.
        case filmed
        /// The buffer's last seconds before a restart, at 15 fps.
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

    public init(file: String, kind: Kind, startNs: UInt64, durationMs: UInt64, width: UInt32, height: UInt32, fps: Int32, error: String? = nil) {
        self.file = file
        self.kind = kind
        self.startNs = startNs
        self.durationMs = durationMs
        self.width = width
        self.height = height
        self.fps = fps
        self.error = error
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
