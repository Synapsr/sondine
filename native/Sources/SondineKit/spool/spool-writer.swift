import Foundation

/// Who wrote a track run's spool files (manifest header fields).
public struct SpoolIdentity: Sendable, Equatable {
    public var sessionId: UUID
    public var trackKey: String
    public var runId: UUID
    public var helperVersion: String

    public init(sessionId: UUID, trackKey: String, runId: UUID, helperVersion: String) {
        self.sessionId = sessionId
        self.trackKey = trackKey
        self.runId = runId
        self.helperVersion = helperVersion
    }
}

public struct SpoolConfiguration: Sendable, Equatable {
    /// Samples per commit: 2 s at 16 kHz (architecture §3).
    public var commitSamples = 32_000
    /// Run samples covered by one PCM file: 10 min at 16 kHz.
    public var rotationSamples: Int64 = 9_600_000
    public var syncMode = SpoolSyncMode.fsync
    /// While failed, retry after this many more samples arrived (10 s).
    public var retrySamples: Int64 = 160_000

    public init() {}
}

public enum SpoolFailure: Sendable, Equatable {
    case diskFull(String)
    case writeError(String)

    var gapReason: GapReason {
        switch self {
        case .diskFull: .diskFull
        case .writeError: .writeError
        }
    }
}

public enum SpoolWriterState: Sendable, Equatable {
    case writing
    /// Writing stopped; incoming samples are counted into a gap until a retry succeeds.
    case failed(SpoolFailure)
    case closed
}

/// A durable block, with the gaps recorded since the previous commit (the `commit` event).
public struct SpoolCommitEvent: Sendable, Equatable {
    /// PCM file relative to the spool root.
    public var file: String
    public var commit: ManifestCommit
    public var gaps: [ManifestGap]
}

public enum SpoolEvent: Sendable, Equatable {
    case fileOpened(file: String, header: ManifestHeader)
    case committed(SpoolCommitEvent)
    /// A gap made durable without a commit (at close, or when writing resumed).
    case gapRecorded(ManifestGap)
    /// Writing stopped (disk full or I/O error); samples from `lostFromSample` are not stored.
    /// Once per outage: retries that fail again stay silent.
    case failed(SpoolFailure, lostFromSample: Int64)
    /// A block was committed again; `gap` spans the whole outage (the manifest holds one gap
    /// record per failed attempt).
    case resumed(gap: ManifestGap)
}

/// Writes one track run to raw PCM16 16 kHz files with append-only JSON-lines manifests.
///
/// Commit protocol (architecture §3): write the block, sync the PCM file, append the commit
/// record (after any pending gap records), sync the manifest. Each PCM file covers
/// `rotationSamples` of run time and has its own manifest starting with a header.
///
/// Sample indices count time: lost samples (gaps) advance the index without bytes. A gap does
/// not commit: the audio pending is a list of segments, one per stretch between gaps, and a
/// commit is due once `commitSamples` of run time (audio and gaps) passed since the first
/// pending sample. It is a group commit: every segment's bytes in one PCM write and one sync,
/// then each segment's records (its gaps, its commit, its envelopes and regions, as a commit of
/// its own would write them) in one manifest write and one sync. A late drain catching up
/// through a full ring, a gap before every block, pays two syncs per 2 s of run time, not per
/// block (2026-12-28).
/// Not thread-safe: owned by the track's drain worker.
public final class SpoolWriter {
    public let root: URL
    public let runDirectory: String
    public let identity: SpoolIdentity
    public let configuration: SpoolConfiguration
    public private(set) var state = SpoolWriterState.writing
    public private(set) var epoch: UInt32
    /// Run index of the next sample to append.
    public private(set) var nextSampleIndex: Int64
    public private(set) var committedSamples: Int64 = 0

    private struct OpenFile {
        var sequence: Int64
        var name: String
        var startSample: Int64
        var data: SpoolFileHandle
        var manifest: SpoolFileHandle
        var dataLength: Int64 = 0
        var manifestLength: Int64 = 0
        var commits: Int64 = 0
        var endSample: Int64
    }

    private let fileSystem: any SpoolFileSystem
    private let clock: any HostClock
    private let directory: URL
    private var file: OpenFile?
    private var nextSequence: Int64 = 0
    /// Files of `nextSequence` created by an `ensureFile` that then failed.
    private var unfinishedFiles: Set<String> = []
    /// What a commit record carries before and after it: the gaps written ahead of it, the gaps
    /// its event reports, and the envelope frames and regions written after it.
    private struct Records {
        /// Gaps not yet written to a manifest.
        var gaps: [ManifestGap] = []
        /// Gaps since the previous commit, reported with the next commit event (a retry's outage
        /// gap is written by the retry, and only reported here).
        var reportedGaps: [ManifestGap] = []
        var envelope: [EnvelopeFrame] = []
        var regions: [ManifestRegion] = []

        var isEmpty: Bool { gaps.isEmpty && envelope.isEmpty && regions.isEmpty }
    }

    /// Contiguous samples not committed yet, with the records of their commit.
    private struct Segment {
        var start: Int64
        var samples: [Int16] = []
        var anchors: [(offset: Int, hostTicks: UInt64)] = []
        var records: Records
        var end: Int64 { start + Int64(samples.count) }
    }

    /// Pending audio, oldest first; segments are separated by gaps.
    private var segments: [Segment] = []
    /// The records of the segment that starts after the last one (or the next one, when none is
    /// pending): what arrived since the last gap, or since the last segment was committed whole.
    private var next = Records()
    /// No gap since the last segment's samples: appends extend it, and envelope frames and
    /// regions go to its commit.
    private var lastOpen = false
    private var failedFromSample: Int64 = 0
    /// First sample and reason of the current outage: set by its first failure, cleared by the
    /// first block committed after it. A retry that only stores its gap record does not end it.
    private var outage: (fromSample: Int64, reason: GapReason)?
    private var samplesSinceRetry: Int64 = 0

    public init(
        root: URL,
        identity: SpoolIdentity,
        epoch: UInt32,
        runDirectory: String? = nil,
        startSample: Int64 = 0,
        configuration: SpoolConfiguration = SpoolConfiguration(),
        fileSystem: any SpoolFileSystem = PosixSpoolFileSystem(),
        clock: any HostClock = MachHostClock()
    ) throws {
        precondition(configuration.commitSamples > 0 && configuration.rotationSamples > 0, "spool sizes must be positive")
        let runDirectory = runDirectory
            ?? SpoolLayout.runDirectory(trackKey: identity.trackKey, runId: identity.runId.uuidString.lowercased())
        try ManifestValidation.spoolPath(runDirectory)
        self.root = root
        self.identity = identity
        self.epoch = epoch
        self.runDirectory = runDirectory
        self.configuration = configuration
        self.fileSystem = fileSystem
        self.clock = clock
        nextSampleIndex = startSample
        directory = root.appending(path: self.runDirectory, directoryHint: .isDirectory)
        try fileSystem.createDirectory(at: directory)
        // Each new directory entry is durable only once its parent is synced (root up to the run's parent).
        var parent = root
        try fileSystem.syncDirectory(at: parent)
        for component in self.runDirectory.split(separator: "/").dropLast() {
            parent = parent.appending(path: String(component), directoryHint: .isDirectory)
            try fileSystem.syncDirectory(at: parent)
        }
    }

    deinit {
        if let file {
            fileSystem.close(file.data)
            fileSystem.close(file.manifest)
        }
    }

    /// Appends PCM16 samples whose first sample was captured at `hostTicks`.
    public func append(_ samples: UnsafeBufferPointer<Int16>, firstSampleHostTicks hostTicks: UInt64) -> [SpoolEvent] {
        guard !samples.isEmpty else { return [] }
        var events: [SpoolEvent] = []
        switch state {
        case .closed:
            return []
        case .failed:
            samplesSinceRetry += Int64(samples.count)
            // The gap ends before these samples, so a successful retry stores them.
            if samplesSinceRetry >= configuration.retrySamples { events = retry() }
            guard state == .writing else {
                nextSampleIndex += Int64(samples.count)
                return events
            }
        case .writing:
            break
        }
        if !hasOpenSegment {
            segments.append(Segment(start: nextSampleIndex, records: next))
            next = Records()
            lastOpen = true
        }
        let last = segments.count - 1
        segments[last].anchors.append((segments[last].samples.count, hostTicks))
        segments[last].samples.append(contentsOf: samples)
        nextSampleIndex += Int64(samples.count)
        return events + commitDue()
    }

    public func append(_ samples: [Int16], firstSampleHostTicks hostTicks: UInt64) -> [SpoolEvent] {
        samples.withUnsafeBufferPointer { append($0, firstSampleHostTicks: hostTicks) }
    }

    /// Converts Float32 samples (clamped, NaN-guarded) and appends them.
    public func append(floats samples: [Float], firstSampleHostTicks hostTicks: UInt64) -> (events: [SpoolEvent], stats: PCM16ConversionStats) {
        let converted = PCM16.convert(samples)
        return (append(converted.samples, firstSampleHostTicks: hostTicks), converted.stats)
    }

    /// Envelope frames are written with the next commit. While writing is failed they are
    /// dropped with the audio they describe.
    public func appendEnvelope(_ frames: [EnvelopeFrame]) {
        guard state == .writing else { return }
        if hasOpenSegment { segments[segments.count - 1].records.envelope += frames } else { next.envelope += frames }
    }

    /// Closed regions are written to the manifest of the file current at the next commit.
    public func appendRegion(_ region: ManifestRegion) {
        guard state != .closed else { return }
        if hasOpenSegment { segments[segments.count - 1].records.regions.append(region) } else { next.regions.append(region) }
    }

    /// Records `lostSamples` missing samples at the current position. The pending audio stays
    /// pending (a gap is no reason to commit), unless the run time it adds makes a commit due.
    public func markGap(lostSamples: Int64, reason: GapReason) -> [SpoolEvent] {
        guard lostSamples > 0, state != .closed else { return [] }
        var events: [SpoolEvent] = []
        if state == .writing {
            let gap = ManifestGap(reason: reason, fromSample: nextSampleIndex, toSample: nextSampleIndex + lostSamples)
            next.gaps.append(gap)
            next.reportedGaps.append(gap)
            lastOpen = false
        }
        nextSampleIndex += lostSamples
        if case .failed = state {
            samplesSinceRetry += lostSamples
            if samplesSinceRetry >= configuration.retrySamples { events += retry() }
        }
        return events + commitDue()
    }

    /// Replaces the samples not committed yet from `sampleIndex` on with digital silence, and
    /// their envelope frames with the floor: what a hold drops (ADR 029). Committed samples
    /// stay. Returns how many samples were silenced.
    @discardableResult
    public func silencePending(from sampleIndex: Int64) -> Int64 {
        guard state == .writing, !segments.isEmpty else { return 0 }
        var silenced: Int64 = 0
        for index in segments.indices {
            let count = segments[index].samples.count
            let first = Int(max(0, min(Int64(count), sampleIndex - segments[index].start)))
            guard first < count else { continue }
            for sample in first..<count { segments[index].samples[sample] = 0 }
            silenced += Int64(count - first)
        }
        // Frames pending with every segment's commit, and with the next one.
        func silence(_ frames: inout [EnvelopeFrame]) {
            let frame = Int64(LogEnergyEnvelope.frameSamples)
            for index in frames.indices where (frames[index].index + 1) * frame > sampleIndex {
                frames[index].db = LogEnergyEnvelope.floorDb
            }
        }
        for index in segments.indices { silence(&segments[index].records.envelope) }
        silence(&next.envelope)
        return silenced
    }

    /// Commits pending audio, then switches the epoch for later commits.
    public func beginEpoch(_ newEpoch: UInt32) -> [SpoolEvent] {
        let events = flushPending()
        epoch = newEpoch
        return events
    }

    /// Commits everything pending now (pause, shutdown, or a time-based flush).
    public func commit() -> [SpoolEvent] {
        flushPending()
    }

    /// Commits what is pending, writes trailing gaps and records, and closes the files.
    public func close() -> [SpoolEvent] {
        guard state != .closed else { return [] }
        var events: [SpoolEvent] = []
        switch state {
        case .writing:
            events += flushPending()
            if state == .writing, !next.isEmpty {
                let gaps = next.gaps
                do {
                    try ensureFile(for: nextSampleIndex, events: &events)
                    try appendRecords(gaps.map(ManifestRecord.gap) + Self.trailingRecords(next))
                    next = Records()
                    events += gaps.map(SpoolEvent.gapRecorded)
                } catch {
                    events.append(.failed(Self.failure(from: error), lostFromSample: nextSampleIndex))
                }
            }
        case .failed:
            events += retry()
        case .closed:
            break
        }
        if let file {
            fileSystem.close(file.data)
            fileSystem.close(file.manifest)
            self.file = nil
        }
        state = .closed
        return events
    }

    // MARK: Private

    private func relative(_ name: String) -> String { "\(runDirectory)/\(name)" }

    private var hasOpenSegment: Bool { lastOpen && !segments.isEmpty }

    /// The run sample a commit starting at `start` covers up to: the commit size of run time,
    /// cut at the current file's end.
    private func commitEnd(from start: Int64) -> Int64 {
        var limit = Int64(configuration.commitSamples)
        if let file, start < file.endSample {
            limit = min(limit, file.endSample - start)
        }
        return start + limit
    }

    /// Commits while the first pending sample is a commit's worth of run time old.
    private func commitDue() -> [SpoolEvent] {
        var events: [SpoolEvent] = []
        while state == .writing, let first = segments.first, nextSampleIndex >= commitEnd(from: first.start) {
            events += commitGroup(through: commitEnd(from: first.start))
        }
        return events
    }

    private func flushPending() -> [SpoolEvent] {
        var events: [SpoolEvent] = []
        while state == .writing, let first = segments.first {
            events += commitGroup(through: commitEnd(from: first.start))
        }
        return events
    }

    private func ensureFile(for sample: Int64, events: inout [SpoolEvent]) throws {
        if let current = file, sample < current.endSample { return }
        if let current = file {
            fileSystem.close(current.data)
            fileSystem.close(current.manifest)
            file = nil
        }
        let sequence = nextSequence
        let name = SpoolLayout.fileName(sequence: sequence)
        let manifestURL = directory.appending(path: SpoolLayout.manifestName(sequence: sequence))
        let header = ManifestHeader(
            sessionId: identity.sessionId,
            trackKey: identity.trackKey,
            runId: identity.runId,
            epoch: epoch,
            file: name,
            sequence: sequence,
            startSample: sample,
            timebase: clock.timebase,
            anchor: clock.anchor(),
            helperVersion: identity.helperVersion
        )
        let headerLine = try ManifestRecord.header(header).encodedLine()
        // The manifest exists before its PCM file, so a PCM file is never orphaned.
        let manifest = try createOrReuse(manifestURL)
        let data: SpoolFileHandle
        do {
            try headerLine.withUnsafeBytes { try fileSystem.write($0, to: manifest, at: 0) }
            try fileSystem.sync(manifest, mode: configuration.syncMode)
            data = try createOrReuse(directory.appending(path: name))
            do {
                try fileSystem.syncDirectory(at: directory)
            } catch {
                fileSystem.close(data)
                throw error
            }
        } catch {
            fileSystem.close(manifest)
            throw error
        }
        unfinishedFiles.removeAll()
        nextSequence += 1
        file = OpenFile(
            sequence: sequence,
            name: name,
            startSample: sample,
            data: data,
            manifest: manifest,
            manifestLength: Int64(headerLine.count),
            endSample: sample + configuration.rotationSamples
        )
        events.append(.fileOpened(file: relative(name), header: header))
    }

    /// Creates a file of the next sequence, or empties the one a failed `ensureFile` left behind,
    /// so a retry keeps the same name instead of failing on the existing file.
    private func createOrReuse(_ url: URL) throws -> SpoolFileHandle {
        let path = url.path(percentEncoded: false)
        guard unfinishedFiles.contains(path) else {
            let handle = try fileSystem.createFile(at: url)
            unfinishedFiles.insert(path)
            return handle
        }
        let handle = try fileSystem.openFile(at: url)
        do {
            try fileSystem.truncate(handle, to: 0)
        } catch {
            fileSystem.close(handle)
            throw error
        }
        return handle
    }

    /// Commits the pending samples before run sample `end` (cut at the current file's end), each
    /// segment as its own commit record, in one PCM write and sync and one manifest write and
    /// sync. A segment across the end is split there; the rest stays pending.
    private func commitGroup(through end: Int64) -> [SpoolEvent] {
        var events: [SpoolEvent] = []
        guard let first = segments.first else { return events }
        do {
            try ensureFile(for: first.start, events: &events)
        } catch {
            return events + fail(error)
        }
        guard let current = file else { return events }
        let end = min(end, current.endSample)
        var bytes = Data()
        var parts: [(count: Int, commit: ManifestCommit)] = []
        var records: [ManifestRecord] = []
        for segment in segments where segment.start < end {
            let count = Int(min(segment.end, end) - segment.start)
            let block = segment.samples.prefix(count).withUnsafeBytes { Data($0) }
            let ticks = Self.hostTicks(segment, atOffset: 0, timebase: clock.timebase)
            let commit = ManifestCommit(
                seq: current.commits + Int64(parts.count),
                epoch: epoch,
                committedOffset: current.dataLength + Int64(bytes.count + block.count),
                sampleIndex: segment.start,
                sampleCount: Int64(count),
                crc32: CRC32.checksum(block),
                at: ManifestClockPoint(hostTicks: ticks, continuousNs: clock.continuousNanoseconds(forHostTicks: ticks))
            )
            bytes.append(block)
            parts.append((count, commit))
            records += segment.records.gaps.map(ManifestRecord.gap) + [.commit(commit)] + Self.trailingRecords(segment.records)
        }
        let offset = current.dataLength
        do {
            try bytes.withUnsafeBytes { try fileSystem.write($0, to: current.data, at: offset) }
            try fileSystem.sync(current.data, mode: configuration.syncMode)
        } catch {
            try? fileSystem.truncate(current.data, to: offset)
            return events + fail(error)
        }
        do {
            try appendRecords(records)
        } catch {
            // Nothing is committed: cut the blocks so the file ends at the last commit.
            try? fileSystem.truncate(current.data, to: offset)
            return events + fail(error)
        }
        // `appendRecords` advanced the manifest length on `file`; update it in place.
        file?.dataLength = offset + Int64(bytes.count)
        file?.commits += Int64(parts.count)
        if let outage {
            self.outage = nil
            events.append(.resumed(gap: ManifestGap(reason: outage.reason, fromSample: outage.fromSample, toSample: first.start)))
        }
        for (index, part) in parts.enumerated() {
            committedSamples += Int64(part.count)
            events.append(.committed(SpoolCommitEvent(file: relative(current.name), commit: part.commit, gaps: segments[index].records.reportedGaps)))
        }
        // The last part may be cut: its rest starts a segment with nothing to write before it.
        let cut = parts.count - 1
        if parts[cut].count < segments[cut].samples.count {
            segments[cut] = Self.remainder(of: segments[cut], after: parts[cut].count, timebase: clock.timebase)
            segments.removeFirst(cut)
        } else {
            segments.removeFirst(parts.count)
        }
        return events
    }

    /// Envelope runs (contiguous, at most 6000 frames each) and closed regions.
    private static func trailingRecords(_ pending: Records) -> [ManifestRecord] {
        var records: [ManifestRecord] = []
        var run: [Float] = []
        var runStart: Int64 = 0
        var previous: Int64?
        func flush() {
            guard !run.isEmpty else { return }
            records.append(.envelope(ManifestEnvelope(sampleIndex: runStart * Int64(LogEnergyEnvelope.frameSamples), values: run)))
            run.removeAll()
        }
        for frame in pending.envelope {
            if previous.map({ frame.index != $0 + 1 }) ?? true || run.count == SpoolFormat.maxEnvelopeFrames {
                flush()
                runStart = frame.index
            }
            run.append(max(LogEnergyEnvelope.floorDb, min(0, frame.db)))
            previous = frame.index
        }
        flush()
        return records + pending.regions.map(ManifestRecord.region)
    }

    private func appendRecords(_ records: [ManifestRecord]) throws {
        guard var current = file, !records.isEmpty else { return }
        var bytes = Data()
        for record in records { bytes.append(try record.encodedLine()) }
        let offset = current.manifestLength
        do {
            try bytes.withUnsafeBytes { try fileSystem.write($0, to: current.manifest, at: offset) }
            try fileSystem.sync(current.manifest, mode: configuration.syncMode)
        } catch {
            // Drop a partial line so the next append starts on a line boundary.
            try? fileSystem.truncate(current.manifest, to: offset)
            throw error
        }
        current.manifestLength += Int64(bytes.count)
        file = current
    }

    /// The samples of `segment` after its first `count`, anchored to their host time.
    private static func remainder(of segment: Segment, after count: Int, timebase: HostTimebase) -> Segment {
        var rest = Segment(start: segment.start + Int64(count), records: Records())
        rest.samples = Array(segment.samples[count...])
        rest.anchors = segment.anchors.filter { $0.offset > count }.map { ($0.offset - count, $0.hostTicks) }
        if rest.anchors.first?.offset != 0 {
            rest.anchors.insert((0, hostTicks(segment, atOffset: count, timebase: timebase)), at: 0)
        }
        return rest
    }

    /// Host time of a segment's sample, from the latest append anchor at or before it.
    private static func hostTicks(_ segment: Segment, atOffset offset: Int, timebase: HostTimebase) -> UInt64 {
        guard let anchor = segment.anchors.last(where: { $0.offset <= offset }) else { return 0 }
        let seconds = Double(offset - anchor.offset) / Double(SpoolFormat.sampleRate)
        return anchor.hostTicks &+ UInt64(max(0, timebase.ticks(fromSeconds: seconds)))
    }

    private func fail(_ error: any Error) -> [SpoolEvent] {
        let failure = Self.failure(from: error)
        state = .failed(failure)
        failedFromSample = segments.first?.start ?? nextSampleIndex
        // Every pending sample is lost from the first segment on. The gaps before it stay to be
        // written; the later ones are inside the outage, whose own gap covers them. Envelope
        // frames and regions stay pending, as they did.
        var kept = Records()
        if let first = segments.first {
            kept.gaps = first.records.gaps
            kept.reportedGaps = first.records.reportedGaps
        } else {
            kept.gaps = next.gaps
            kept.reportedGaps = next.reportedGaps
        }
        for segment in segments {
            kept.envelope += segment.records.envelope
            kept.regions += segment.records.regions
        }
        kept.envelope += next.envelope
        kept.regions += next.regions
        segments.removeAll()
        next = kept
        lastOpen = false
        samplesSinceRetry = 0
        // Only an outage's first failure is reported; a retry that fails again continues it.
        guard outage == nil else { return [] }
        outage = (failedFromSample, failure.gapReason)
        return [.failed(failure, lostFromSample: failedFromSample)]
    }

    /// Tries to make the failure gap durable; on success writing resumes with the next append,
    /// and the next committed block reports the outage as `resumed`.
    private func retry() -> [SpoolEvent] {
        guard case .failed(let failure) = state else { return [] }
        samplesSinceRetry = 0
        guard nextSampleIndex > failedFromSample else {
            state = .writing
            return []
        }
        let gap = ManifestGap(reason: failure.gapReason, fromSample: failedFromSample, toSample: nextSampleIndex)
        var events: [SpoolEvent] = []
        do {
            try ensureFile(for: nextSampleIndex, events: &events)
            try appendRecords((next.gaps + [gap]).map(ManifestRecord.gap))
        } catch {
            return events
        }
        next.gaps.removeAll()
        next.reportedGaps.append(gap)
        state = .writing
        return events
    }

    private static func failure(from error: any Error) -> SpoolFailure {
        if let io = error as? SpoolIOError, io.isNoSpace { return .diskFull(io.description) }
        return .writeError(String(describing: error))
    }
}
