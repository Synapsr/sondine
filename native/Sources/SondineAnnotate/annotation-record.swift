import Darwin
import Foundation

/// One annotation, as the gesture left it (ADR 065): its pieces of film, its strokes and marks,
/// its clicks and scrolls, timed from its start. Written beside the call's film when its last
/// piece is in; the finish turns it into Hex's `annotation.json` with keyframes and a sheet.
public struct AnnotationRecord: Codable, Sendable, Equatable {
    public static let version = 1

    public var version: Int
    /// `annotation-001.json`, … in the call's film folder.
    public var name: String
    /// Its start and end, in nanoseconds on the continuous clock. Stroke and event times are
    /// milliseconds from `startNs`.
    public var startNs: UInt64
    public var endNs: UInt64
    public var display: FilmDisplay
    public var pieces: [FilmPiece]
    public var strokes: [Stroke]
    public var marks: [Mark]
    public var events: [InteractionEvent]
    /// The windows over time and the cursor, for autocrop (apps and frames, never titles).
    public var windows: [WindowSnapshot]?
    public var cursor: [CursorSample]?

    public init(name: String, startNs: UInt64, endNs: UInt64, display: FilmDisplay, pieces: [FilmPiece], strokes: [Stroke], events: [InteractionEvent], windows: [WindowSnapshot] = [], cursor: [CursorSample] = []) {
        version = AnnotationRecord.version
        self.name = name
        self.startNs = startNs
        self.endNs = endNs
        self.display = display
        self.pieces = pieces.sorted { $0.startNs < $1.startNs }
        self.strokes = strokes
        marks = marksOf(strokes)
        self.events = events
        self.windows = windows
        self.cursor = cursor
    }

    public static func fileName(_ index: Int) -> String { String(format: "annotation-%03d.json", index) }

    /// Written as the film's manifest is: a private temporary file, synced, renamed.
    public func publish(in folder: URL) throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        try writeAtomically(try encoder.encode(self), to: folder.appending(path: name))
    }

    public static func read(_ url: URL) throws -> AnnotationRecord {
        let data = try Data(contentsOf: url)
        struct Head: Decodable { let version: Int }
        let head = try JSONDecoder().decode(Head.self, from: data)
        guard head.version <= version else { throw FilmManifestError.newer(head.version) }
        return try JSONDecoder().decode(AnnotationRecord.self, from: data)
    }
}

/// Writes `data` at `target`: a private (0600) temporary file beside it, synced, renamed over it,
/// and the folder synced. A reader sees the whole file or none (Hex's publish).
public func writeAtomically(_ data: Data, to target: URL) throws {
    let folder = target.deletingLastPathComponent()
    let temporary = folder.appending(path: ".\(target.lastPathComponent).\(UUID().uuidString).tmp")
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
