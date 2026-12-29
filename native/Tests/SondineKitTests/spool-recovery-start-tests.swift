import Darwin
import Foundation
import Testing
@testable import SondineKit

/// Recovery at start does not grow with the spool's history (ADR 004, « Recovery at start »):
/// run folders without PCM are not opened, and an intact file is read again only until a
/// later boot has checked it.
@Suite struct SpoolRecoveryStartTests {
    /// A run written by the real writer: `commits` blocks of 1000 samples per file.
    @discardableResult
    private func run(
        _ fixture: SpoolFixture,
        _ directory: String,
        commits: Int,
        rotationCommits: Int? = nil
    ) throws -> URL {
        var configuration = SpoolConfiguration()
        configuration.commitSamples = 1_000
        configuration.rotationSamples = Int64((rotationCommits ?? commits + 1) * 1_000)
        let writer = try SpoolWriter(
            root: fixture.directory.url, identity: fixture.identity, epoch: 1, runDirectory: directory,
            configuration: configuration, clock: fixture.clock
        )
        fixture.feed(writer, count: commits * 1_000, chunk: 1_000)
        _ = writer.close()
        return fixture.directory.url.appending(path: directory)
    }

    /// A run whose only file has its header and no commit: the writer had just opened it.
    private func justOpened(_ fixture: SpoolFixture, _ directory: String) throws -> URL {
        let url = try run(fixture, directory, commits: 1)
        let manifest = url.appending(path: "0000.jsonl")
        let header = try #require(try String(contentsOf: manifest, encoding: .utf8).split(separator: "\n").first)
        try Data((header + "\n").utf8).write(to: manifest)
        try Data().write(to: url.appending(path: "0000.pcm"))
        return url
    }

    private func append(_ bytes: Data, to url: URL) throws {
        let handle = try FileHandle(forWritingTo: url)
        try handle.seekToEnd()
        try handle.write(contentsOf: bytes)
        try handle.close()
    }

    /// Changes one byte and puts the modification time back: what a power cut can leave when
    /// the drive lost a block the file system had already counted.
    private func flipByte(at offset: UInt64, of url: URL) throws {
        var before = stat()
        #expect(stat(url.path(percentEncoded: false), &before) == 0)
        let handle = try FileHandle(forUpdating: url)
        try handle.seek(toOffset: offset)
        let byte = try #require(try handle.read(upToCount: 1)?.first)
        try handle.seek(toOffset: offset)
        try handle.write(contentsOf: Data([~byte]))
        try handle.close()
        var times = [before.st_atimespec, before.st_mtimespec]
        #expect(utimensat(AT_FDCWD, url.path(percentEncoded: false), &times, 0) == 0)
    }

    private func paths(under directory: URL, in paths: some Sequence<String>) -> [String] {
        let prefix = directory.path(percentEncoded: false) + "/"
        return paths.filter { $0.hasPrefix(prefix) }
    }

    @Test func runsWithoutPCMAreNeverOpened() throws {
        let fixture = try SpoolFixture()
        var old: [URL] = []
        for index in 0..<40 {
            // Retention unlinked the PCM; the manifests wait a day, one or two per run.
            let directory = try run(fixture, "input-Mic/old-\(index)", commits: 3, rotationCommits: index.isMultiple(of: 3) ? 2 : nil)
            for entry in try FileManager.default.contentsOfDirectory(atPath: directory.path(percentEncoded: false)) where entry.hasSuffix(".pcm") {
                try FileManager.default.removeItem(at: directory.appending(path: entry))
            }
            old.append(directory)
        }
        // The rules that let recovery skip a folder without PCM, each in one folder:
        // a torn last line (a crash during a commit's manifest write, then retention),
        let torn = try run(fixture, "input-Mic/torn", commits: 2)
        try FileManager.default.removeItem(at: torn.appending(path: "0000.pcm"))
        try append(Data(#"{"type":"commit","seq":2,"epoch":1,"committedOff"#.utf8), to: torn.appending(path: "0000.jsonl"))
        // a header cut mid-line (a crash before the header was synced: no PCM yet),
        let header = fixture.directory.url.appending(path: "input-Mic/torn-header")
        try FileManager.default.createDirectory(at: header, withIntermediateDirectories: true)
        try Data(#"{"type":"header","format":"sondine-sp"#.utf8).write(to: header.appending(path: "0000.jsonl"))
        // and a header whose PCM was never created (a crash between the two files).
        let unborn = try justOpened(fixture, "input-Mic/unborn")
        try FileManager.default.removeItem(at: unborn.appending(path: "0000.pcm"))
        old += [torn, header, unborn]
        let before = try old.map { directory in
            try FileManager.default.contentsOfDirectory(atPath: directory.path(percentEncoded: false)).sorted().map {
                try Data(contentsOf: directory.appending(path: $0))
            }
        }

        let live = try run(fixture, "input-Mic/live", commits: 3)
        let fileSystem = FaultInjectingFileSystem()
        let report = try SpoolRecovery.recover(
            directory: fixture.directory.url, fileSystem: fileSystem, onlyNewestFilePerRun: true, bootSession: nil
        )
        #expect(report.files.map(\.manifest) == ["input-Mic/live/0000.jsonl"])
        #expect(report.files.map(\.status) == [.intact])
        for directory in old {
            #expect(paths(under: directory, in: fileSystem.openedPaths).isEmpty, "\(directory.lastPathComponent) was opened")
            #expect(paths(under: directory, in: fileSystem.readBytes.keys).isEmpty, "\(directory.lastPathComponent) was read")
        }
        #expect(paths(under: live, in: fileSystem.openedPaths).count == 2)
        #expect(fileSystem.openDescriptors.isEmpty)
        let after = try old.map { directory in
            try FileManager.default.contentsOfDirectory(atPath: directory.path(percentEncoded: false)).sorted().map {
                try Data(contentsOf: directory.appending(path: $0))
            }
        }
        #expect(after == before)
    }

    /// Retention erases spent runs while the helper starts (ADR 016): what is gone has nothing
    /// to repair, and the rest is recovered.
    @Test func aFolderErasedDuringTheWalkIsSkipped() throws {
        let fixture = try SpoolFixture()
        let spent = try run(fixture, "input-Mic/spent", commits: 2)
        try FileManager.default.removeItem(at: spent.appending(path: "0000.pcm"))
        let live = try run(fixture, "input-Mic/live", commits: 2)
        try append(Data(repeating: 0x5A, count: 1_000), to: live.appending(path: "0000.pcm"))
        let fileSystem = FaultInjectingFileSystem()
        fileSystem.listFault = { url in
            // Listed by its track folder, erased before its own listing.
            if url.lastPathComponent == "spent" { try? FileManager.default.removeItem(at: url) }
            return nil
        }
        let report = try SpoolRecovery.recover(directory: fixture.directory.url, fileSystem: fileSystem, onlyNewestFilePerRun: true)
        #expect(!FileManager.default.fileExists(atPath: spent.path(percentEncoded: false)))
        #expect(report.files.map(\.manifest) == ["input-Mic/live/0000.jsonl"])
        #expect(report.files.map(\.status) == [.repaired])
    }

    @Test func aManifestErasedBeforeItIsOpenedIsSkipped() throws {
        let fixture = try SpoolFixture()
        let gone = try run(fixture, "input-Mic/gone", commits: 2)
        let live = try run(fixture, "input-Mic/live", commits: 2)
        let fileSystem = FaultInjectingFileSystem()
        fileSystem.beforeOpen = { url in
            if url.deletingLastPathComponent().lastPathComponent == "gone" { try? FileManager.default.removeItem(at: gone) }
        }
        let report = try SpoolRecovery.recover(directory: fixture.directory.url, fileSystem: fileSystem, onlyNewestFilePerRun: true)
        #expect(report.files.map(\.manifest) == ["input-Mic/live/0000.jsonl"])
        #expect(paths(under: live, in: fileSystem.openedPaths).count == 2)
        #expect(fileSystem.openDescriptors.isEmpty)
    }

    @Test func aPCMErasedBeforeItIsOpenedIsMissingData() throws {
        let fixture = try SpoolFixture()
        let directory = try run(fixture, "input-Mic/run", commits: 2)
        let fileSystem = FaultInjectingFileSystem()
        fileSystem.beforeOpen = { url in
            if url.pathExtension == "jsonl" { try? FileManager.default.removeItem(at: directory.appending(path: "0000.pcm")) }
        }
        let report = try SpoolRecovery.recover(
            directory: fixture.directory.url, fileSystem: fileSystem, onlyNewestFilePerRun: true, bootSession: nil
        )
        #expect(report.files.map(\.status) == [.missingData])
        #expect(report.lostSamples == 0)
    }

    @Test func anyOtherListingErrorStillStopsRecovery() throws {
        let fixture = try SpoolFixture()
        try run(fixture, "input-Mic/run", commits: 2)
        let fileSystem = FaultInjectingFileSystem()
        fileSystem.listFault = { url in
            url.lastPathComponent == "run" ? .failed(operation: "list", path: url.path(percentEncoded: false), errno: EACCES) : nil
        }
        #expect(throws: SpoolIOError.self) {
            _ = try SpoolRecovery.recover(directory: fixture.directory.url, fileSystem: fileSystem, onlyNewestFilePerRun: true)
        }
        // A spool root that is gone is an error too: recovery's caller created it.
        let missing = FaultInjectingFileSystem()
        missing.listFault = { url in
            url == fixture.directory.url ? .failed(operation: "list", path: url.path(percentEncoded: false), errno: ENOENT) : nil
        }
        #expect(throws: SpoolIOError.self) {
            _ = try SpoolRecovery.recover(directory: fixture.directory.url, fileSystem: missing, onlyNewestFilePerRun: true)
        }
    }

    @Test func aCrashBetweenThePCMAndItsFirstCommitIsStillCut() throws {
        let fixture = try SpoolFixture()
        let directory = try justOpened(fixture, "input-Mic/first")
        // Bytes reached the PCM file, its first commit did not reach the manifest.
        try append(Data(repeating: 0x5A, count: 1_000), to: directory.appending(path: "0000.pcm"))
        let file = try #require(try SpoolRecovery.recover(directory: fixture.directory.url, onlyNewestFilePerRun: true).files.first)
        #expect(file.status == .repaired)
        #expect(file.gap == ManifestGap(reason: .recoveryTruncated, fromSample: 0, toSample: 500))
        #expect(try Data(contentsOf: directory.appending(path: "0000.pcm")).isEmpty)
    }

    @Test func aNewestFileWithoutPCMNextToAnOlderOneIsReportedNotCounted() throws {
        // Retention unlinked the newest file's PCM first (a crash in the middle of a pass):
        // the folder still holds PCM, so the newest manifest is read, and nothing changes.
        let fixture = try SpoolFixture()
        let directory = try run(fixture, "input-Mic/run", commits: 3, rotationCommits: 2)
        try FileManager.default.removeItem(at: directory.appending(path: "0001.pcm"))
        let before = try Data(contentsOf: directory.appending(path: "0001.jsonl"))
        let report = try SpoolRecovery.recover(directory: fixture.directory.url, onlyNewestFilePerRun: true)
        #expect(report.files.map(\.status) == [.missingData])
        #expect(report.files.first?.lostSamples == 1_000)
        #expect(report.lostSamples == 0)
        #expect(try Data(contentsOf: directory.appending(path: "0001.jsonl")) == before)
    }

    @Test func anIntactFileIsReadOnceInABoot() throws {
        let fixture = try SpoolFixture()
        let directory = try run(fixture, "input-Mic/run", commits: 3)
        let first = try SpoolRecovery.recover(directory: fixture.directory.url, bootSession: "boot-a")
        #expect(first.files.map(\.status) == [.intact])
        let fileSystem = FaultInjectingFileSystem()
        let again = try SpoolRecovery.recover(directory: fixture.directory.url, fileSystem: fileSystem, bootSession: "boot-a")
        #expect(again == first)
        #expect(paths(under: directory, in: fileSystem.openedPaths).isEmpty)
    }

    @Test func aLaterBootChecksAgainAndFindsWhatAPowerCutLost() throws {
        let fixture = try SpoolFixture()
        let directory = try run(fixture, "input-Mic/run", commits: 4)
        #expect(try SpoolRecovery.recover(directory: fixture.directory.url, bootSession: "boot-a").files.map(\.status) == [.intact])
        // Power cut in boot A: block 2 never reached the disk, the stamps did.
        try flipByte(at: 4_321, of: directory.appending(path: "0000.pcm"))
        let file = try #require(try SpoolRecovery.recover(directory: fixture.directory.url, bootSession: "boot-b").files.first)
        #expect(file.status == .repaired)
        #expect(file.crcMismatches == 1)
        #expect(file.commits == 2)
        #expect(file.gap == ManifestGap(reason: .recoveryTruncated, fromSample: 2_000, toSample: 4_000))
    }

    @Test func aFileCheckedInTwoBootsIsSettled() throws {
        let fixture = try SpoolFixture()
        let directory = try run(fixture, "input-Mic/run", commits: 3)
        _ = try SpoolRecovery.recover(directory: fixture.directory.url, bootSession: "boot-a")
        let checked = FaultInjectingFileSystem()
        let second = try SpoolRecovery.recover(directory: fixture.directory.url, fileSystem: checked, bootSession: "boot-b")
        #expect(second.files.map(\.status) == [.intact])
        #expect(paths(under: directory, in: checked.openedPaths).count == 2)
        for boot in ["boot-b", "boot-c"] {
            let settled = FaultInjectingFileSystem()
            #expect(try SpoolRecovery.recover(directory: fixture.directory.url, fileSystem: settled, bootSession: boot) == second)
            #expect(paths(under: directory, in: settled.openedPaths).isEmpty, "read again in \(boot)")
        }
    }

    @Test func aFileThatChangedIsCheckedAgain() throws {
        let fixture = try SpoolFixture()
        let directory = try run(fixture, "input-Mic/run", commits: 3)
        _ = try SpoolRecovery.recover(directory: fixture.directory.url, bootSession: "boot-a")
        _ = try SpoolRecovery.recover(directory: fixture.directory.url, bootSession: "boot-b")
        // Settled, then a tail appears (a writer that should not have reopened it): seen anyway.
        try append(Data(repeating: 0x5A, count: 1_000), to: directory.appending(path: "0000.pcm"))
        let file = try #require(try SpoolRecovery.recover(directory: fixture.directory.url, bootSession: "boot-b").files.first)
        #expect(file.status == .repaired)
        #expect(file.cutBytes == 1_000)
        // The manifest's stamp counts too.
        _ = try SpoolRecovery.recover(directory: fixture.directory.url, bootSession: "boot-b")
        try append(Data(#"{"type":"commit""#.utf8), to: directory.appending(path: "0000.jsonl"))
        let torn = try #require(try SpoolRecovery.recover(directory: fixture.directory.url, bootSession: "boot-b").files.first)
        #expect(torn.status == .repaired)
        #expect(torn.tornLine)
    }

    @Test func aMarkThatDoesNotDecodeOrNamesAnotherManifestIsIgnored() throws {
        let fixture = try SpoolFixture()
        let directory = try run(fixture, "input-Mic/run", commits: 3)
        let pcm = directory.appending(path: "0000.pcm")
        let fileSystem = PosixSpoolFileSystem()
        _ = try SpoolRecovery.recover(directory: fixture.directory.url, bootSession: "boot-a")
        let mark = try #require(fileSystem.verificationMark(at: pcm))
        var renamed = try JSONDecoder().decode(SpoolVerificationMark.self, from: mark)
        renamed.manifestName = "0001.jsonl"
        for bad in [Data("not json".utf8), try JSONEncoder().encode(renamed)] {
            fileSystem.setVerificationMark(bad, at: pcm)
            let checked = FaultInjectingFileSystem()
            #expect(try SpoolRecovery.recover(directory: fixture.directory.url, fileSystem: checked, bootSession: "boot-a").files.map(\.status) == [.intact])
            #expect(paths(under: directory, in: checked.openedPaths).count == 2)
        }
    }

    @Test func withoutABootSessionNothingIsMarked() throws {
        let fixture = try SpoolFixture()
        let directory = try run(fixture, "input-Mic/run", commits: 3)
        _ = try SpoolRecovery.recover(directory: fixture.directory.url, bootSession: nil)
        #expect(PosixSpoolFileSystem().verificationMark(at: directory.appending(path: "0000.pcm")) == nil)
        #expect(SpoolRecovery.currentBootSession() != nil)
    }
}
