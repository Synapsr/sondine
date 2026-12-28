import Darwin
import Foundation
import SondineKit
import Testing

/// The spool's group commit (2026-12-28): a gap no longer commits; the segments pending between
/// gaps are committed together once 2 s of run time passed, each as the commit record it had.
@Suite struct SpoolGroupCommitTests {
    static let region = ManifestRegion(
        regionId: UUID(uuidString: "5F4CAB96-7D8E-41CF-9065-BC9D3E4F5061")!, startSample: 1_500, endSample: 1_700,
        voicedSamples: 150, closeReason: .silence,
        speechProbability: SpeechProbabilityStats(mean: 0.8, max: 0.95), level: LevelStats(mean: -30, peak: -10)
    )

    /// A full block, then three segments between two ring overflows, committed together when
    /// the third makes 2 s (here 1,000 samples) of run time; the rest of the third at close.
    @discardableResult
    static func groupedRun(_ fixture: SpoolFixture, _ writer: SpoolWriter, until stop: Step = .end) -> [SpoolEvent] {
        var events = fixture.feed(writer, count: 1_000)
        guard stop != .beforeSegments else { return events }
        events += fixture.feed(writer, count: 300)
        writer.appendEnvelope([EnvelopeFrame(index: 6, db: -40), EnvelopeFrame(index: 7, db: -41)])
        events += writer.markGap(lostSamples: 200, reason: .ringOverflow)
        writer.appendRegion(region)
        events += fixture.feed(writer, count: 200)
        events += writer.markGap(lostSamples: 100, reason: .ringOverflow)
        guard stop != .beforeGroup else { return events }
        events += fixture.feed(writer, count: 300)
        guard stop != .afterGroup else { return events }
        return events + writer.close()
    }

    enum Step { case beforeSegments, beforeGroup, afterGroup, end }

    /// Every commit and gap of a run's manifests, which must cover `[0, end)` once.
    static func coverage(_ fixture: SpoolFixture, files: Int = 1) throws -> (spans: [(Int64, Int64)], end: Int64) {
        var spans: [(Int64, Int64)] = []
        for sequence in 0..<files {
            let records = try manifestRecords(fixture.manifest(sequence))
            spans += records.commits.map { ($0.sampleIndex, $0.endSample) } + records.gaps.map { ($0.fromSample, $0.toSample) }
        }
        spans.sort { $0.0 < $1.0 }
        var end: Int64 = 0
        for span in spans {
            #expect(span.0 == end, "a hole or an overlap at \(end): \(span)")
            end = max(end, span.1)
        }
        return (spans, end)
    }

    @Test func aGapDoesNotCommitAndTheGroupKeepsEachSegmentsRecords() throws {
        let fixture = try SpoolFixture()
        let fileSystem = FaultInjectingFileSystem()
        var syncs = 0
        fileSystem.syncFault = { _ in
            syncs += 1
            return nil
        }
        let writer = try fixture.writer(commitSamples: 1_000, fileSystem: fileSystem)
        var events = Self.groupedRun(fixture, writer, until: .beforeGroup)
        // Two segments and two gaps pending, 1,800 of run time: nothing more committed.
        #expect(events.commits.map(\.commit.sampleIndex) == [0])
        let before = syncs
        events = fixture.feed(writer, count: 300)
        // One PCM sync, one manifest sync for three commit records.
        #expect(syncs - before == 2)
        let gapA = ManifestGap(reason: .ringOverflow, fromSample: 1_300, toSample: 1_500)
        let gapB = ManifestGap(reason: .ringOverflow, fromSample: 1_700, toSample: 1_800)
        #expect(events.commits.map(\.commit.sampleIndex) == [1_000, 1_500, 1_800])
        #expect(events.commits.map(\.commit.sampleCount) == [300, 200, 200])
        #expect(events.commits.map(\.commit.seq) == [1, 2, 3])
        #expect(events.commits.map(\.gaps) == [[], [gapA], [gapB]])
        _ = writer.close()

        let records = try manifestRecords(fixture.manifest(0))
        let commits = records.commits
        #expect(records == [
            records[0],
            .commit(commits[0]),
            .commit(commits[1]), .envelope(ManifestEnvelope(sampleIndex: 960, values: [-40, -41])),
            .gap(gapA), .commit(commits[2]), .region(Self.region),
            .gap(gapB), .commit(commits[3]),
            .commit(commits[4]),
        ])
        #expect(commits.last.map { [$0.sampleIndex, $0.sampleCount] } == [2_000, 100])
        let data = try fixture.data(fixture.pcm(0))
        for commit in commits {
            #expect(CRC32.checksum(Data(data[Int(commit.blockOffset)..<Int(commit.committedOffset)])) == commit.crc32)
        }
        let stored = data.withUnsafeBytes { Array($0.bindMemory(to: Int16.self)) }
        let expected = SpoolFixture.samples(from: 0, count: 1_300) + SpoolFixture.samples(from: 1_500, count: 200)
            + SpoolFixture.samples(from: 1_800, count: 300)
        #expect(stored == expected)
        // Each commit's clock is its first sample's.
        let tps = fixture.clock.timebase.ticksPerSecond
        for commit in commits {
            let seconds = Double(commit.at.hostTicks.value - fixture.clock.hostTicks) / tps
            #expect(abs(seconds - Double(commit.sampleIndex) / 16_000) < 1e-6)
        }
        #expect(try Self.coverage(fixture).end == 2_100)
        #expect(try SpoolRecovery.recover(directory: fixture.directory.url).files.map(\.status) == [.intact])
    }

    /// Durability: a commit is due after 2 s of run time, gaps included, never 2 s of audio.
    @Test func aCommitIsDueAfterACommitOfRunTimeGapsIncluded() throws {
        let fixture = try SpoolFixture()
        let writer = try fixture.writer(commitSamples: 1_000)
        var events = fixture.feed(writer, count: 300)
        events += writer.markGap(lostSamples: 200, reason: .ringOverflow)
        events += fixture.feed(writer, count: 300)
        #expect(events.commits.isEmpty)
        // The gap brings the oldest pending sample to 1,000 of run time: due at once.
        events = writer.markGap(lostSamples: 300, reason: .stall)
        #expect(events.commits.map(\.commit.sampleIndex) == [0, 500])
        // A long gap commits what is pending without waiting for more audio.
        events = fixture.feed(writer, count: 100) + writer.markGap(lostSamples: 50_000, reason: .stall)
        #expect(events.commits.map(\.commit.sampleIndex) == [1_100])
        _ = writer.close()
        #expect(try Self.coverage(fixture).end == 51_200)
    }

    enum Flush: CaseIterable { case pause, epoch, close }

    /// What commits today (a pause or shutdown's `commit`, an epoch, a close) commits every segment.
    @Test(arguments: Flush.allCases)
    func everyFlushCommitsEverySegment(flush: Flush) throws {
        let fixture = try SpoolFixture()
        let writer = try fixture.writer(commitSamples: 32_000)
        fixture.feed(writer, count: 300)
        _ = writer.markGap(lostSamples: 200, reason: .ringOverflow)
        fixture.feed(writer, count: 300)
        _ = writer.markGap(lostSamples: 200, reason: .ringOverflow)
        fixture.feed(writer, count: 300)
        let events = switch flush {
        case .pause: writer.commit()
        case .epoch: writer.beginEpoch(2)
        case .close: writer.close()
        }
        #expect(events.commits.map(\.commit.sampleIndex) == [0, 500, 1_000])
        #expect(events.commits.allSatisfy { $0.commit.epoch == 1 })
        #expect(writer.committedSamples == 900)
        if flush != .close { _ = writer.close() }
        #expect(try Self.coverage(fixture).end == 1_300)
    }

    /// A group never spans two files: it is cut at the file's end, and the rest goes to the next.
    @Test func rotationCutsAGroupAtTheFilesEnd() throws {
        let fixture = try SpoolFixture()
        let writer = try fixture.writer(commitSamples: 1_000, rotationSamples: 1_500)
        fixture.feed(writer, count: 600)
        _ = writer.markGap(lostSamples: 200, reason: .ringOverflow)
        fixture.feed(writer, count: 600)
        fixture.feed(writer, count: 400)
        _ = writer.close()
        let first = try manifestRecords(fixture.manifest(0)).commits
        #expect(first.map { [$0.sampleIndex, $0.endSample] } == [[0, 600], [800, 1_000], [1_000, 1_500]])
        let second = try manifestRecords(fixture.manifest(1))
        #expect(second.header?.startSample == 1_500)
        #expect(second.commits.map { [$0.sampleIndex, $0.endSample] } == [[1_500, 1_800]])
        #expect(try Self.coverage(fixture, files: 2).end == 1_800)
    }

    // MARK: Crashes

    /// The real file system; at the operation `crash` picks, a write keeps the prefix it says
    /// and the spool as it is then is copied (what a killed process leaves), then the call fails.
    final class CrashingFileSystem: SpoolFileSystem {
        enum Operation { case write(path: String, count: Int), sync(path: String) }
        let base = PosixSpoolFileSystem()
        let root: URL
        let image: URL
        var crash: ((Operation) -> Int?)?
        private(set) var crashed = false

        init(root: URL, image: URL) {
            self.root = root
            self.image = image
        }

        private func snapshot() throws {
            crashed = true
            crash = nil
            try FileManager.default.copyItem(at: root, to: image)
            throw SpoolIOError.failed(operation: "crash", path: root.path(percentEncoded: false), errno: EIO)
        }

        func createDirectory(at url: URL) throws { try base.createDirectory(at: url) }
        func createFile(at url: URL) throws -> SpoolFileHandle { try base.createFile(at: url) }
        func openFile(at url: URL) throws -> SpoolFileHandle { try base.openFile(at: url) }
        func write(_ bytes: UnsafeRawBufferPointer, to handle: SpoolFileHandle, at offset: Int64) throws {
            if let keep = crash?(.write(path: handle.path, count: bytes.count)) {
                try base.write(UnsafeRawBufferPointer(rebasing: bytes[..<keep]), to: handle, at: offset)
                try snapshot()
            }
            try base.write(bytes, to: handle, at: offset)
        }
        func sync(_ handle: SpoolFileHandle, mode: SpoolSyncMode) throws {
            if crash?(.sync(path: handle.path)) != nil { try snapshot() }
            try base.sync(handle, mode: mode)
        }
        func truncate(_ handle: SpoolFileHandle, to length: Int64) throws { try base.truncate(handle, to: length) }
        func size(of handle: SpoolFileHandle) throws -> Int64 { try base.size(of: handle) }
        func read(_ handle: SpoolFileHandle, at offset: Int64, count: Int) throws -> [UInt8] { try base.read(handle, at: offset, count: count) }
        func close(_ handle: SpoolFileHandle) { base.close(handle) }
        func syncDirectory(at url: URL) throws { try base.syncDirectory(at: url) }
        func contentsOfDirectory(at url: URL) throws -> [URL] { try base.contentsOfDirectory(at: url) }
        func fileExists(at url: URL) -> Bool { base.fileExists(at: url) }
        func isDirectory(at url: URL) -> Bool { base.isDirectory(at: url) }
    }

    /// The spool a crash at `point` of the group commit leaves, recovered, against the run
    /// without a crash: complete commits kept and verified, the PCM file cut at the last one,
    /// the gaps written before the crash kept, and the loss after them recorded once.
    private func checkCrash(
        at point: @escaping (CrashingFileSystem.Operation) -> Int?, rotation: Int64 = 9_600_000, file: Int = 0, atClose: Bool = false
    ) throws {
        let reference = try SpoolFixture()
        Self.groupedRun(reference, try reference.writer(commitSamples: 1_000, rotationSamples: rotation), until: atClose ? .end : .afterGroup)
        let full = try manifestRecords(reference.manifest(file))

        let fixture = try SpoolFixture()
        let imageRoot = fixture.directory.url.appending(path: "image", directoryHint: .isDirectory)
        let spool = fixture.directory.url.appending(path: "spool", directoryHint: .isDirectory)
        let fileSystem = CrashingFileSystem(root: spool, image: imageRoot)
        var configuration = SpoolConfiguration()
        configuration.commitSamples = 1_000
        configuration.rotationSamples = rotation
        let writer = try SpoolWriter(root: spool, identity: fixture.identity, epoch: 1, configuration: configuration, fileSystem: fileSystem, clock: fixture.clock)
        Self.groupedRun(fixture, writer, until: atClose ? .afterGroup : .beforeGroup)
        fileSystem.crash = point
        _ = atClose ? writer.close() : fixture.feed(writer, count: 300)
        #expect(fileSystem.crashed)
        withExtendedLifetime(writer) {}

        let run = imageRoot.appending(path: SpoolFixture.runPath)
        let manifest = run.appending(path: String(format: "%04d.jsonl", file))
        let pcm = run.appending(path: String(format: "%04d.pcm", file))
        let report = try SpoolRecovery.recover(directory: imageRoot)
        #expect(try SpoolRecovery.recover(directory: imageRoot).files.allSatisfy { $0.status == .intact })
        let records = try manifestRecords(manifest)
        let data = try Data(contentsOf: pcm)
        let commits = records.commits
        // A prefix of the commits the run wrote, each verified.
        #expect(commits == Array(full.commits.prefix(commits.count)))
        for commit in commits {
            #expect(CRC32.checksum(Data(data[Int(commit.blockOffset)..<Int(commit.committedOffset)])) == commit.crc32)
        }
        #expect(Int64(data.count) == (commits.last?.committedOffset ?? 0))
        // The writer's gaps kept are the first ones it wrote; recovery's loss follows them.
        let gaps = records.gaps.filter { $0.reason != .recoveryTruncated }
        #expect(gaps == Array(full.gaps.prefix(gaps.count)))
        let recordedEnd = ([records.header?.startSample ?? 0] + commits.map(\.endSample) + gaps.map(\.toSample)).max() ?? 0
        let loss = records.gaps.filter { $0.reason == .recoveryTruncated }
        #expect(loss.count <= 1)
        if let loss = loss.first {
            #expect(loss.fromSample == recordedEnd)
            #expect(report.files.first { $0.manifest.hasSuffix(String(format: "%04d.jsonl", file)) }?.gap == loss)
        }
    }

    @Test func aCrashAfterTheGroupsPcmWriteKeepsTheEarlierCommits() throws {
        // The PCM bytes written, not synced: the sync is where the process dies.
        try checkCrash { if case .sync(let path) = $0, path.hasSuffix(".pcm") { 0 } else { nil } }
    }

    @Test func aCrashAfterTheGroupsPcmSyncKeepsTheEarlierCommits() throws {
        try checkCrash { if case .write(let path, _) = $0, path.hasSuffix(".jsonl") { 0 } else { nil } }
    }

    /// Killed at every byte of the group's manifest records.
    @Test func aCrashInTheGroupsManifestRecordsKeepsTheCompleteCommits() throws {
        let reference = try SpoolFixture()
        Self.groupedRun(reference, try reference.writer(commitSamples: 1_000), until: .afterGroup)
        let before = try SpoolFixture()
        Self.groupedRun(before, try before.writer(commitSamples: 1_000), until: .beforeGroup)
        let length = try reference.data(reference.manifest(0)).count - before.data(before.manifest(0)).count
        #expect(length > 200)
        for keep in 0...length {
            try checkCrash { if case .write(let path, _) = $0, path.hasSuffix(".jsonl") { keep } else { nil } }
        }
    }

    /// Segments across a file's end: the first file's part is complete, and a crash in the
    /// second file's group (its records after its header) is recovered there.
    @Test func aCrashInTheSecondFileOfARotatingGroup() throws {
        // Files of 1,600 samples: the second segment (1,500 to 1,700) is cut at 1,600; its rest
        // and the third (1,800 to 2,100) are committed together in the second file at close.
        for keep in [0, 40, 200, 400] {
            var writes = 0
            try checkCrash(at: { operation in
                guard case .write(let path, let count) = operation, path.hasSuffix("0001.jsonl") else { return nil }
                writes += 1
                return writes == 2 ? min(keep, count) : nil
            }, rotation: 1_600, file: 1, atClose: true)
            let reference = try SpoolFixture()
            Self.groupedRun(reference, try reference.writer(commitSamples: 1_000, rotationSamples: 1_600))
            #expect(try manifestRecords(reference.manifest(0)).commits.map(\.endSample) == [1_000, 1_300, 1_600])
            #expect(try manifestRecords(reference.manifest(1)).commits.map(\.sampleIndex) == [1_600, 1_800])
        }
    }

    // MARK: Failures in a group

    @Test(arguments: [false, true])
    func aDiskFullInAGroupStartsTheOutageAtItsFirstSegment(gapBefore: Bool) throws {
        let fixture = try SpoolFixture()
        let fileSystem = FaultInjectingFileSystem()
        let writer = try fixture.writer(commitSamples: 1_000, retrySamples: 1_600, fileSystem: fileSystem)
        fixture.feed(writer, count: 1_000)
        if gapBefore { _ = writer.markGap(lostSamples: 100, reason: .stall) }
        let first = writer.nextSampleIndex
        fixture.feed(writer, count: 300)
        _ = writer.markGap(lostSamples: 200, reason: .ringOverflow)
        fixture.feed(writer, count: 200)
        _ = writer.markGap(lostSamples: 100, reason: .ringOverflow)
        var full = true
        fileSystem.writeFault = { handle, _ in full && handle.path.hasSuffix(".pcm") ? .noSpace(operation: "write", path: handle.path) : nil }
        let failing = fixture.feed(writer, count: 600)
        #expect(failing.commits.isEmpty)
        #expect(failing.contains { if case .failed(.diskFull, first) = $0 { true } else { false } })
        #expect(writer.committedSamples == 1_000)
        #expect(try fixture.data(fixture.pcm(0)).count == 2_000)

        full = false
        let resumed = fixture.feed(writer, count: 1_600) + fixture.feed(writer, count: 1_000)
        let outage = try #require(resumed.compactMap { if case .resumed(let gap) = $0 { gap } else { nil } }.first)
        #expect(outage.fromSample == first)
        let commit = try #require(resumed.commits.first)
        // The gap before the group, then the outage: the group's own gaps are inside it.
        let reported = commit.gaps
        #expect(reported.first?.fromSample == (gapBefore ? 1_000 : first))
        #expect(reported.last?.toSample == commit.commit.sampleIndex)
        _ = writer.close()
        let records = try manifestRecords(fixture.manifest(0))
        #expect(!records.gaps.contains { $0.reason == .ringOverflow })
        _ = try Self.coverage(fixture)
        #expect(try SpoolRecovery.recover(directory: fixture.directory.url).files.map(\.status) == [.intact])
    }

    @Test func anIOErrorInTheGroupsManifestRecordsCommitsNothing() throws {
        let fixture = try SpoolFixture()
        let fileSystem = FaultInjectingFileSystem()
        fileSystem.tearFailedWrites = true
        let writer = try fixture.writer(commitSamples: 1_000, retrySamples: 1_600, fileSystem: fileSystem)
        Self.groupedRun(fixture, writer, until: .beforeGroup)
        let manifestPath = fixture.manifest(0).path(percentEncoded: false)
        var failing = true
        fileSystem.writeFault = { handle, _ in
            failing && handle.path == manifestPath ? .failed(operation: "write", path: handle.path, errno: EIO) : nil
        }
        let events = fixture.feed(writer, count: 300)
        #expect(events.commits.isEmpty)
        #expect(events.contains { if case .failed(.writeError, 1_000) = $0 { true } else { false } })
        // Cut back to the last commit, the torn half of the records too.
        #expect(try fixture.data(fixture.pcm(0)).count == 2_000)
        #expect(try manifestRecords(fixture.manifest(0)).commits.count == 1)

        failing = false
        let resumed = fixture.feed(writer, count: 1_600) + fixture.feed(writer, count: 1_000)
        #expect(resumed.contains { if case .resumed(let gap) = $0 { gap.fromSample == 1_000 } else { false } })
        _ = writer.close()
        _ = try Self.coverage(fixture)
        #expect(try SpoolRecovery.recover(directory: fixture.directory.url).files.map(\.status) == [.intact])
    }

    // MARK: Holds (ADR 029)

    /// A hold silences every pending sample from its start, across segments, and the envelope
    /// frames with them, wherever it starts: before a gap, at either edge of one, inside a
    /// segment, after the last sample.
    @Test(arguments: [(Int64(300), Int64(900)), (600, 600), (700, 600), (800, 600), (1_000, 400), (1_400, 0)])
    func aHoldSilencesEverySegmentFromItsStart(from: Int64, silenced: Int64) throws {
        let fixture = try SpoolFixture()
        let writer = try fixture.writer()
        fixture.feed(writer, count: 600)
        writer.appendEnvelope((0..<3).map { EnvelopeFrame(index: Int64($0), db: -30) })
        _ = writer.markGap(lostSamples: 200, reason: .ringOverflow)
        // Frames between the gap and the next samples belong to the next commit.
        writer.appendEnvelope((5..<8).map { EnvelopeFrame(index: Int64($0), db: -30) })
        fixture.feed(writer, count: 600)
        #expect(writer.silencePending(from: from) == silenced)
        _ = writer.close()

        let stored = try fixture.data(fixture.pcm(0)).withUnsafeBytes { Array($0.bindMemory(to: Int16.self)) }
        let indices = Array(0..<600) + Array(800..<1_400)
        for (offset, index) in indices.enumerated() {
            let original = SpoolFixture.samples(from: index, count: 1)[0]
            #expect(stored[offset] == (Int64(index) >= from ? 0 : original), "sample \(index)")
        }
        let frames = try manifestRecords(fixture.manifest(0)).envelopes.flatMap { envelope in
            envelope.values.enumerated().map { (envelope.sampleIndex / 160 + Int64($0.offset), $0.element) }
        }
        #expect(frames.map(\.0) == [0, 1, 2, 5, 6, 7])
        for (index, db) in frames {
            #expect(db == ((index + 1) * 160 > from ? -120 : -30), "frame \(index)")
        }
    }

    // MARK: The wire (core reads it unchanged)

    /// `packages/protocol/fixtures/spool/grouped-commit.jsonl`: the run above's manifest, as the
    /// writer writes it, which core's import reads (`spool-reconciler.test.ts`).
    @Test(.enabled(if: Paths.hasProtocolFixtures, "packages/protocol/fixtures is missing"))
    func theGroupedManifestIsTheFixtureCoreImports() throws {
        let fixture = try SpoolFixture()
        Self.groupedRun(fixture, try fixture.writer(commitSamples: 1_000))
        let written = try fixture.data(fixture.manifest(0))
        let path = Paths.protocolFixtures.appending(path: "spool/grouped-commit.jsonl")
        if ProcessInfo.processInfo.environment["SONDINE_WRITE_FIXTURES"] == "1" { try written.write(to: path) }
        #expect(try Data(contentsOf: path) == written)
    }
}
