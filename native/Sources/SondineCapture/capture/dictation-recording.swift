import Darwin
import Foundation
import SondineKit

/// The last `capacity` samples pushed, oldest first (the microphone's pre-roll, ADR 056): one
/// fixed buffer, written by the drain worker, never allocated again.
struct PCM16Ring {
    private var storage: [Int16]
    private var start = 0
    private(set) var count = 0

    init(capacity: Int) {
        storage = [Int16](repeating: 0, count: capacity)
    }

    var capacity: Int { storage.count }

    mutating func append(_ samples: UnsafeBufferPointer<Int16>) {
        let capacity = storage.count
        guard let source = samples.baseAddress, !samples.isEmpty, capacity > 0 else { return }
        if samples.count >= capacity {
            storage.withUnsafeMutableBufferPointer { $0.baseAddress!.update(from: source + samples.count - capacity, count: capacity) }
            start = 0
            count = capacity
            return
        }
        let end = (start + count) % capacity
        storage.withUnsafeMutableBufferPointer { buffer in
            let destination = buffer.baseAddress!
            let first = min(samples.count, capacity - end)
            (destination + end).update(from: source, count: first)
            if first < samples.count { destination.update(from: source + first, count: samples.count - first) }
        }
        let total = count + samples.count
        if total > capacity {
            start = (start + total - capacity) % capacity
            count = capacity
        } else {
            count = total
        }
    }

    /// What it holds, oldest first.
    var contents: [Int16] {
        let capacity = storage.count
        guard count > 0 else { return [] }
        let head = min(count, capacity - start)
        return Array(storage[start..<(start + head)]) + Array(storage[0..<(count - head)])
    }

    mutating func removeAll() {
        start = 0
        count = 0
    }
}

/// A dictation's file: PCM16 little-endian mono 16 kHz, created new with mode 0600, written in
/// one `write` per drain from the drain worker, never synced (core reads it as it grows and
/// deletes it once the text is delivered).
final class DictationFile {
    struct FileError: Error, CustomStringConvertible {
        let description: String
    }

    private var fd: Int32
    private var pending: [Int16] = []

    /// Creates `name` in `directory`; refuses a file that exists or a symbolic link.
    init(directory: String, name: String) throws {
        let path = directory + "/" + name
        let descriptor = open(path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard descriptor >= 0 else { throw FileError(description: "cannot create the dictation file: \(String(cString: strerror(errno)))") }
        // The umask cannot widen it, only narrow it; make it exact.
        fchmod(descriptor, 0o600)
        fd = descriptor
        pending.reserveCapacity(4_096)
    }

    deinit { close() }

    func append(_ samples: UnsafeBufferPointer<Int16>) {
        pending.append(contentsOf: samples)
    }

    /// Writes what was appended since the last flush.
    func flush() throws {
        guard fd >= 0, !pending.isEmpty else { return }
        try pending.withUnsafeBytes { bytes in
            var offset = 0
            while offset < bytes.count {
                let written = write(fd, bytes.baseAddress! + offset, bytes.count - offset)
                if written < 0 {
                    if errno == EINTR { continue }
                    throw FileError(description: "cannot write the dictation file: \(String(cString: strerror(errno)))")
                }
                offset += written
            }
        }
        pending.removeAll(keepingCapacity: true)
    }

    /// Cuts the file to its first `samples`, written or not.
    func truncate(toSamples samples: Int64) throws {
        try flush()
        guard fd >= 0 else { return }
        let bytes = off_t(samples * 2)
        guard ftruncate(fd, bytes) == 0, lseek(fd, bytes, SEEK_SET) >= 0 else {
            throw FileError(description: "cannot cut the dictation file: \(String(cString: strerror(errno)))")
        }
    }

    func close() {
        guard fd >= 0 else { return }
        Darwin.close(fd)
        fd = -1
    }
}

/// One dictation (ADR 056), confined to the engine queue: where its audio comes from, its file,
/// its energy gate and level, and its tail. Samples reach it from the drain worker only.
final class DictationRecording {
    enum Source {
        /// The helper's own microphone track: live (its spool goes on) or muted for a pause or
        /// a hold (its input is discarded but resampled for the dictation).
        case track(TrackProcessor)
        /// The microphone opened for the dictation alone, as the voice read does (ADR 034).
        case recorder(VoiceReadRecorder, deviceUid: String)
    }

    /// 16 kHz samples.
    static let minimumTail: Int64 = 3_200
    static let maximumTail: Int64 = 9_600
    /// The capture pipeline's gate with a short hangover: `speech` follows the voice closely
    /// enough to end a tail 100 ms after the last word.
    static let gateParameters: EnergyGateParameters = {
        var parameters = EnergyGateParameters()
        parameters.hangoverMs = 100
        return parameters
    }()

    let id: String
    let trackKey: String
    /// Private from the start: a pause, a hold or the microphone off (`dictation.started`).
    let startedPrivate: Bool
    /// Private now: from the start, or since a pause or a hold began while it recorded. Never
    /// back to false.
    private(set) var isPrivate: Bool
    /// A private zone's hold kept the microphone at some point since it began. Never back to
    /// false: such a dictation is never kept, even during a pause.
    var held = false
    let source: Source
    /// The file's path, removed when core goes away while it records.
    let path: String
    let startedNs: UInt64
    private let file: DictationFile
    private(set) var samples: Int64 = 0
    private(set) var speechHeard = false
    var speechNow: Bool { gate.isOpen }
    var preRollSamples = 0
    /// This dictation unmuted the process input (a pause or a hold): muted again at its end.
    var unmutedInput = false
    /// The `listen` span of a dictation that is not private: from its first sample, to the
    /// last one that also reached the spool.
    var listenStart: ClockPoint?
    var listenEnd: ClockPoint?
    /// `dictation.stop` came, or the longest dictation was reached: the samples written then,
    /// and when.
    private(set) var stopRequested: (samples: Int64, ns: UInt64)?
    /// The helper started the tail itself, at the longest dictation.
    private(set) var reachedLimit = false
    /// The tail is complete: nothing more is written.
    private(set) var tailDone = false
    /// Samples that came once the tail was complete, not written: the newest of the microphone's
    /// pre-roll that this file does not hold.
    private(set) var skipped: Int64 = 0
    var timer: DispatchSourceTimer?

    private var gate = EnergyGate(parameters: DictationRecording.gateParameters)
    private var frameIndex: Int64 = 0
    private var frameFill = 0
    private var frameSquares: Float = 0
    private var levelSquares: Double = 0
    private var levelCount = 0

    init(id: String, trackKey: String, isPrivate: Bool, source: Source, file: DictationFile, path: String, startedNs: UInt64) {
        self.id = id
        self.trackKey = trackKey
        startedPrivate = isPrivate
        self.isPrivate = isPrivate
        self.source = source
        self.file = file
        self.path = path
        self.startedNs = startedNs
    }

    /// A pause or a hold began while it records: private for good, its `listen` span over.
    func becomePrivate() {
        isPrivate = true
        listenStart = nil
        listenEnd = nil
    }

    func reads(_ processor: TrackProcessor) -> Bool {
        if case .track(let own) = source { own === processor } else { false }
    }

    /// Writes samples, 10 ms frame by frame so the tail ends where it should.
    func append(_ view: UnsafeBufferPointer<Int16>) {
        guard let base = view.baseAddress else { return }
        var offset = 0
        defer { skipped += Int64(view.count - offset) }
        while offset < view.count, !tailDone {
            let take = min(LogEnergyEnvelope.frameSamples - frameFill, view.count - offset)
            let piece = UnsafeBufferPointer(start: base + offset, count: take)
            file.append(piece)
            for value in piece {
                let sample = Float(value) / PCM16.scale
                frameSquares += sample * sample
            }
            samples += Int64(take)
            frameFill += take
            offset += take
            if frameFill == LogEnergyEnvelope.frameSamples { endFrame() }
        }
    }

    private func endFrame() {
        let meanSquare = frameSquares / Float(LogEnergyEnvelope.frameSamples)
        let db = meanSquare > 0 ? max(LogEnergyEnvelope.floorDb, min(0, 10 * log10f(meanSquare))) : LogEnergyEnvelope.floorDb
        _ = gate.process(EnvelopeFrame(index: frameIndex, db: db))
        if gate.isOpen { speechHeard = true }
        levelSquares += Double(frameSquares)
        levelCount += LogEnergyEnvelope.frameSamples
        frameIndex += 1
        frameFill = 0
        frameSquares = 0
        if let stop = stopRequested {
            let tail = samples - stop.samples
            if tail >= Self.maximumTail || (tail >= Self.minimumTail && !gate.isOpen) { tailDone = true }
        }
    }

    /// Starts the tail; `limit` when the helper ends it at the longest dictation.
    func requestStop(nowNs: UInt64, limit: Bool = false) {
        guard stopRequested == nil else { return }
        stopRequested = (samples, nowNs)
        reachedLimit = limit
    }

    /// Gives the newest `count` samples of its tail to the next dictation, which takes them as
    /// its pre-roll: the file ends where the next one begins, nothing in both.
    func giveBack(_ count: Int64) throws {
        guard count > 0, let stop = stopRequested, samples - count >= stop.samples else { return }
        try file.truncate(toSamples: samples - count)
        samples -= count
    }

    /// RMS of the samples written since the last call, 0 to 1.
    func takeLevel() -> Double {
        defer {
            levelSquares = 0
            levelCount = 0
        }
        guard levelCount > 0 else { return 0 }
        return min(1, (levelSquares / Double(levelCount)).squareRoot())
    }

    func flush() throws { try file.flush() }

    func close() {
        try? file.flush()
        file.close()
    }
}
