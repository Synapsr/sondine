import Foundation

/// What recovery found and did for one manifest and its PCM file.
public struct SpoolFileRecovery: Sendable, Equatable, Codable {
    public enum Status: String, Sendable, Codable {
        /// Every commit verified and nothing was cut.
        case intact
        /// Bytes or manifest lines were cut and a `recovery-truncated` gap was recorded if samples were lost.
        case repaired
        /// The manifest has no valid header; nothing was changed.
        case unreadable
        /// The manifest commits samples but its PCM file is missing; nothing was changed.
        case missingData
    }

    /// Manifest path relative to the recovered directory.
    public var manifest: String
    /// PCM path relative to the recovered directory, when the header names one.
    public var file: String?
    public var status: Status
    public var problem: String?
    /// Commits kept (verified).
    public var commits = 0
    public var keptBytes: Int64 = 0
    public var cutBytes: Int64 = 0
    /// Run sample index after the last kept commit.
    public var keptEndSample: Int64?
    public var lostSamples: Int64 = 0
    public var crcMismatches = 0
    /// Commits whose bytes are missing, out of order, or not contiguous.
    public var missingBlocks = 0
    /// The manifest ended with an incomplete or unparsable line, which was removed.
    public var tornLine = false
    /// Valid lines removed because they followed the first bad commit or line.
    public var droppedRecords = 0
    public var gap: ManifestGap?
}

public struct SpoolRecoveryReport: Sendable, Equatable, Codable {
    public var files: [SpoolFileRecovery]

    public var repairedFiles: Int { files.filter { $0.status == .repaired }.count }
    /// Samples the repairs cut. A `missingData` file's samples are not counted: retention may
    /// have unlinked its PCM, and recovery lost nothing there.
    public var lostSamples: Int64 { files.filter { $0.status == .repaired }.reduce(0) { $0 + $1.lostSamples } }
    public var cutBytes: Int64 { files.reduce(0) { $0 + $1.cutBytes } }
}

/// Recovery's note on a PCM file it found intact, with the stamps of the manifest and the PCM
/// file it read. A file whose stamps changed since is checked again.
struct SpoolVerificationMark: Codable, Equatable {
    var version = 1
    /// The boot session of the check.
    var bootSession: String
    /// The file was unchanged since a check in an earlier boot: no later check can find less.
    var settled: Bool
    var manifestName: String
    var manifest: SpoolFileStamp
    var data: SpoolFileStamp
    var commits: Int
    var keptEndSample: Int64?

    /// The mark on `data`, when it is for this manifest and neither file changed since.
    static func read(manifest: URL, data: URL, fileSystem: any SpoolFileSystem) -> SpoolVerificationMark? {
        guard let bytes = fileSystem.verificationMark(at: data),
              let mark = try? JSONDecoder().decode(SpoolVerificationMark.self, from: bytes),
              mark.version == 1,
              mark.manifestName == manifest.lastPathComponent,
              fileSystem.stamp(at: manifest) == mark.manifest,
              fileSystem.stamp(at: data) == mark.data
        else { return nil }
        return mark
    }

    static func write(
        manifest: URL,
        data: URL,
        report: SpoolFileRecovery,
        bootSession: String,
        settled: Bool,
        fileSystem: any SpoolFileSystem
    ) {
        guard let manifestStamp = fileSystem.stamp(at: manifest), let dataStamp = fileSystem.stamp(at: data),
              dataStamp.size == report.keptBytes
        else { return }
        let mark = SpoolVerificationMark(
            bootSession: bootSession,
            settled: settled,
            manifestName: manifest.lastPathComponent,
            manifest: manifestStamp,
            data: dataStamp,
            commits: report.commits,
            keptEndSample: report.keptEndSample
        )
        guard let bytes = try? JSONEncoder().encode(mark) else { return }
        fileSystem.setVerificationMark(bytes, at: data)
    }
}

/// Run folders known to hold manifests and no PCM file, in a file at the spool's root, so that
/// recovery does not list them again. Only an optimization: a missing or unreadable file, or a
/// name it no longer holds, costs a listing, never a repair.
struct RunsWithoutData {
    static let fileName = ".runs-without-pcm"
    static let header = "sondine-spool-runs-without-pcm 1"
    /// A folder unchanged for this long is not the one a writer is opening (a header written,
    /// its PCM not created yet), even if recovery ran beside a helper that was still quitting.
    static let settleSeconds: Int64 = 600

    private let url: URL
    private let known: Set<String>
    private var kept: [String] = []
    private var added = false

    init(root: URL) {
        url = root.appending(path: Self.fileName, directoryHint: .notDirectory)
        let text = (try? Data(contentsOf: url)).map { String(decoding: $0, as: UTF8.self) } ?? ""
        let lines = text.split(separator: "\n").map(String.init)
        known = lines.first == Self.header ? Set(lines.dropFirst()) : []
    }

    /// A folder named in the file: it is kept there and not listed.
    mutating func skip(_ relativePath: String) -> Bool {
        guard known.contains(relativePath) else { return false }
        kept.append(relativePath)
        return true
    }

    mutating func add(_ relativePath: String, folder: URL, fileSystem: any SpoolFileSystem) {
        guard !relativePath.isEmpty, !relativePath.contains("\n"), let stamp = fileSystem.stamp(at: folder) else { return }
        let now = Int64(Date().timeIntervalSince1970 * 1_000_000_000)
        guard stamp.modifiedNs < now - Self.settleSeconds * 1_000_000_000 else { return }
        kept.append(relativePath)
        added = true
    }

    /// Writes the folders seen in this walk, when they differ from the file's.
    func save() {
        guard added || kept.count != known.count else { return }
        let text = ([Self.header] + kept.sorted()).joined(separator: "\n") + "\n"
        try? Data(text.utf8).write(to: url, options: .atomic)
    }
}

/// Brings a spool back to its last durable state after a crash or power loss (architecture §3):
/// each PCM file is truncated to the end of its longest prefix of commits whose CRC matches,
/// torn or invalid trailing manifest lines are removed, and the lost samples are recorded as a
/// `recovery-truncated` gap. The gap is synced before anything is cut, so a crash during
/// recovery loses no evidence: the next run finishes the repair. Running it again changes nothing.
///
/// What it costs does not grow with the spool's history (ADR 004, « Recovery at start »):
/// - A run folder that holds no PCM file has nothing to repair (a header names a sibling PCM
///   file, and without one recovery changes nothing), so its manifests are not opened. Retention
///   unlinks the PCM of old runs and keeps their manifests: most folders are such runs.
/// - Such a folder, once unchanged for `RunsWithoutData.settleSeconds`, is named in
///   `RunsWithoutData.fileName` at the spool's root and is not even listed again: no writer
///   ever adds a file to the folder of a run that ended.
/// - A file found intact is marked (`SpoolVerificationMark`) with both files' stamps and the
///   boot session. While the stamps match, the mark stands for the check in the boot that wrote
///   it; once a later boot checked the file again, unchanged, it is settled and never read again.
///
/// Run it before any writer opens the directory.
public enum SpoolRecovery {
    /// `bootSession`: this boot's session (`kern.bootsessionuuid`), which marks are valid for;
    /// nil checks every file in full and marks none.
    public static func recover(
        directory: URL,
        fileSystem: any SpoolFileSystem = PosixSpoolFileSystem(),
        syncMode: SpoolSyncMode = .fsync,
        onlyNewestFilePerRun: Bool = false,
        bootSession: String? = currentBootSession()
    ) throws -> SpoolRecoveryReport {
        var manifests: [URL] = []
        var index = RunsWithoutData(root: directory)
        try findManifests(
            in: directory, relativePath: "", fileSystem: fileSystem, onlyNewestFilePerRun: onlyNewestFilePerRun,
            index: &index, into: &manifests
        )
        index.save()
        manifests.sort { $0.path < $1.path }
        let base = directory.standardizedFileURL.path(percentEncoded: false)
        func relative(_ url: URL) -> String {
            let path = url.standardizedFileURL.path(percentEncoded: false)
            let prefix = base.hasSuffix("/") ? base : base + "/"
            return path.hasPrefix(prefix) ? String(path.dropFirst(prefix.count)) : path
        }
        return SpoolRecoveryReport(
            files: try manifests.map {
                try recoverFile(manifest: $0, relative: relative, fileSystem: fileSystem, syncMode: syncMode, bootSession: bootSession)
            }
        )
    }

    /// This boot's session UUID, nil if the system does not say.
    public static func currentBootSession() -> String? {
        var buffer = [CChar](repeating: 0, count: 64)
        var size = buffer.count
        guard sysctlbyname("kern.bootsessionuuid", &buffer, &size, nil, 0) == 0 else { return nil }
        let session = String(decoding: buffer.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }, as: UTF8.self)
        return session.isEmpty ? nil : session
    }

    /// One listing per folder, each entry typed by it. A folder's manifests are kept only when
    /// it also holds a PCM file.
    private static func findManifests(
        in directory: URL,
        relativePath: String,
        fileSystem: any SpoolFileSystem,
        onlyNewestFilePerRun: Bool,
        index: inout RunsWithoutData,
        into result: inout [URL]
    ) throws {
        var manifests: [String] = []
        var holdsData = false
        var holdsFolders = false
        for entry in try fileSystem.listDirectory(at: directory) {
            switch entry.kind {
            case .directory:
                holdsFolders = true
                let child = relativePath.isEmpty ? entry.name : relativePath + "/" + entry.name
                if index.skip(child) { continue }
                try findManifests(
                    in: directory.appending(path: entry.name, directoryHint: .isDirectory),
                    relativePath: child,
                    fileSystem: fileSystem,
                    onlyNewestFilePerRun: onlyNewestFilePerRun,
                    index: &index,
                    into: &result
                )
            case .file where entry.name.hasSuffix(".jsonl"):
                manifests.append(entry.name)
            case .file where entry.name.hasSuffix(".pcm"):
                holdsData = true
            case .file, .other:
                break
            }
        }
        guard !manifests.isEmpty else { return }
        guard holdsData else {
            if !holdsFolders { index.add(relativePath, folder: directory, fileSystem: fileSystem) }
            return
        }
        // Files before the newest one of a run were complete when the writer rotated.
        let kept = onlyNewestFilePerRun ? [manifests.max()!] : manifests
        result += kept.map { directory.appending(path: $0, directoryHint: .notDirectory) }
    }

    private struct Line {
        var record: ManifestRecord
        var end: Int64
    }

    private static func recoverFile(
        manifest url: URL,
        relative: (URL) -> String,
        fileSystem: any SpoolFileSystem,
        syncMode: SpoolSyncMode,
        bootSession: String?
    ) throws -> SpoolFileRecovery {
        var report = SpoolFileRecovery(manifest: relative(url), status: .intact)
        // The writer names a file's PCM after its manifest; the mark says which header it read.
        let markedData = url.deletingPathExtension().appendingPathExtension("pcm")
        let previous = bootSession.flatMap { _ in
            SpoolVerificationMark.read(manifest: url, data: markedData, fileSystem: fileSystem)
        }
        if let previous, previous.settled || previous.bootSession == bootSession {
            report.file = relative(markedData)
            report.commits = previous.commits
            report.keptBytes = previous.data.size
            report.keptEndSample = previous.keptEndSample
            return report
        }
        let manifest = try fileSystem.openFile(at: url)
        defer { fileSystem.close(manifest) }
        let manifestSize = try fileSystem.size(of: manifest)
        let bytes = try fileSystem.read(manifest, at: 0, count: Int(manifestSize))

        // Parse complete lines until the first one that does not decode.
        var lines: [Line] = []
        var start = 0
        var invalidTail = false
        while start < bytes.count {
            guard let newline = bytes[start...].firstIndex(of: 0x0A) else {
                invalidTail = true
                break
            }
            // Only the first line may be a header; anything else that does not decode ends the manifest.
            guard let record = try? ManifestRecord.decode(line: bytes[start..<newline]),
                  lines.isEmpty || !record.isHeader
            else {
                invalidTail = true
                break
            }
            lines.append(Line(record: record, end: Int64(newline + 1)))
            start = newline + 1
        }
        report.tornLine = invalidTail

        guard case .header(let header)? = lines.first?.record else {
            report.status = .unreadable
            report.problem = lines.isEmpty ? "no complete header line" : "first record is not a header"
            return report
        }
        let dataURL = url.deletingLastPathComponent().appending(path: header.file)
        report.file = relative(dataURL)
        let commits = lines.compactMap { line -> ManifestCommit? in
            if case .commit(let commit) = line.record { commit } else { nil }
        }
        guard fileSystem.fileExists(at: dataURL) else {
            if !commits.isEmpty {
                report.status = .missingData
                report.problem = "PCM file \(header.file) is missing"
                report.lostSamples = commits.reduce(0) { $0 + $1.sampleCount }
            }
            return report
        }
        let data = try fileSystem.openFile(at: dataURL)
        defer { fileSystem.close(data) }
        let dataSize = try fileSystem.size(of: data)

        // Keep the longest prefix of records whose commits verify.
        var keptLineEnd = lines[0].end
        var keptOffset: Int64 = 0
        var expectedSeq: Int64 = 0
        var firstFailure: ManifestCommit?
        var recordedEnd = header.startSample
        var recordedOffset: Int64 = 0
        // Only recovery writes `recovery-truncated` gaps, after the last commit and before it cuts
        // anything: one found there is the loss measured by an interrupted earlier recovery.
        let lastCommit = lines.lastIndex { if case .commit = $0.record { true } else { false } } ?? 0
        var journal: ManifestGap?
        for (index, line) in lines.enumerated().dropFirst() {
            if index > lastCommit, case .gap(let gap) = line.record, gap.reason == .recoveryTruncated {
                journal = journal.map { $0.union(gap) } ?? gap
                continue
            }
            switch line.record {
            case .commit(let commit):
                recordedEnd = max(recordedEnd, commit.endSample)
                recordedOffset = max(recordedOffset, commit.committedOffset)
                guard firstFailure == nil else { break }
                if commit.seq != expectedSeq || commit.blockOffset != keptOffset || commit.committedOffset > dataSize {
                    report.missingBlocks += 1
                    firstFailure = commit
                } else if try checksum(data, commit, fileSystem) != commit.crc32 {
                    report.crcMismatches += 1
                    firstFailure = commit
                } else {
                    keptOffset = commit.committedOffset
                    expectedSeq += 1
                    report.commits += 1
                    report.keptEndSample = commit.endSample
                }
            case .gap(let gap):
                recordedEnd = max(recordedEnd, gap.toSample)
            case .header, .envelope, .region:
                break
            }
            if firstFailure == nil {
                keptLineEnd = line.end
            } else {
                report.droppedRecords += 1
            }
        }

        // A torn rewrite of the final gap line (step 3 below) can hide the journal behind an
        // unreadable line; it is then still the file's last line.
        if invalidTail, let last = trailingJournal(bytes, after: lines[lines.count - 1].end) {
            journal = journal.map { $0.union(last) } ?? last
        }

        let tailBytes = max(0, dataSize - max(keptOffset, recordedOffset))
        let tailSamples = tailBytes / Int64(SpoolFormat.bytesPerSample)
        let lostFrom = firstFailure?.sampleIndex ?? recordedEnd
        let lostTo = recordedEnd + tailSamples
        var loss = lostTo > lostFrom ? ManifestGap(reason: .recoveryTruncated, fromSample: lostFrom, toSample: lostTo) : nil
        if let journal { loss = loss.map { $0.union(journal) } ?? journal }
        report.keptBytes = keptOffset
        report.cutBytes = max(0, dataSize - keptOffset)

        // Final manifest: the kept lines, then the gap line.
        let gapLine = try loss.map { [UInt8](try ManifestRecord.gap($0).encodedLine()) } ?? []
        let finalSize = keptLineEnd + Int64(gapLine.count)
        let endsWithGap = bytes.count >= gapLine.count && bytes.suffix(gapLine.count).elementsEqual(gapLine)
        var manifestLength = manifestSize
        guard report.cutBytes > 0 || manifestLength != finalSize || !endsWithGap else {
            if let bootSession, dataURL == markedData {
                SpoolVerificationMark.write(
                    manifest: url,
                    data: dataURL,
                    report: report,
                    bootSession: bootSession,
                    // Unchanged since a check in an earlier boot: the bytes read now came from the disk
                    // after that boot ended, and no write since can be lost to a power cut.
                    settled: previous.map { $0.bootSession != bootSession } ?? false,
                    fileSystem: fileSystem
                )
            }
            return report
        }

        // 1. Journal the loss before anything that proves it is cut: append the gap line after the
        //    last readable line (dropping only an unreadable tail), then sync.
        if !gapLine.isEmpty {
            if !endsWithGap {
                let end = lines[lines.count - 1].end
                try gapLine.withUnsafeBytes { try fileSystem.write($0, to: manifest, at: end) }
                manifestLength = end + Int64(gapLine.count)
                try fileSystem.truncate(manifest, to: manifestLength)
            }
            try fileSystem.sync(manifest, mode: syncMode)
        }
        // 2. Cut the PCM file to the verified prefix.
        if report.cutBytes > 0 {
            try fileSystem.truncate(data, to: keptOffset)
            try fileSystem.sync(data, mode: syncMode)
        }
        // 3. Drop the unverified lines. The gap line is written over them before the file is
        //    shortened, so a complete copy of it stays in the file at every step.
        if manifestLength != finalSize {
            if !gapLine.isEmpty {
                try gapLine.withUnsafeBytes { try fileSystem.write($0, to: manifest, at: keptLineEnd) }
                try fileSystem.sync(manifest, mode: syncMode)
            }
            try fileSystem.truncate(manifest, to: finalSize)
            try fileSystem.sync(manifest, mode: syncMode)
        }
        if let loss {
            report.gap = loss
            report.lostSamples = loss.sampleCount
        }
        report.status = .repaired
        return report
    }

    /// The manifest's last complete line, when it starts at or after `offset` and is a
    /// `recovery-truncated` gap.
    private static func trailingJournal(_ bytes: [UInt8], after offset: Int64) -> ManifestGap? {
        guard bytes.last == 0x0A else { return nil }
        let body = bytes.dropLast()
        let start = body.lastIndex(of: 0x0A).map { $0 + 1 } ?? body.startIndex
        guard Int64(start) >= offset,
              case .gap(let gap)? = try? ManifestRecord.decode(line: body[start...]),
              gap.reason == .recoveryTruncated
        else { return nil }
        return gap
    }

    private static func checksum(_ data: SpoolFileHandle, _ commit: ManifestCommit, _ fileSystem: any SpoolFileSystem) throws -> UInt32 {
        var crc: UInt32 = 0
        var offset = commit.blockOffset
        let chunk: Int64 = 1 << 16
        while offset < commit.committedOffset {
            let count = Int(min(chunk, commit.committedOffset - offset))
            let bytes = try fileSystem.read(data, at: offset, count: count)
            guard bytes.count == count else { return ~commit.crc32 }
            crc = CRC32.checksum(bytes, continuing: crc)
            offset += Int64(count)
        }
        return crc
    }
}

extension ManifestRecord {
    var isHeader: Bool {
        if case .header = self { true } else { false }
    }
}

extension ManifestGap {
    /// The smallest gap covering both, with this gap's reason.
    func union(_ other: ManifestGap) -> ManifestGap {
        ManifestGap(reason: reason, fromSample: min(fromSample, other.fromSample), toSample: max(toSample, other.toSample))
    }
}
