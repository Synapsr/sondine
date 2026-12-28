import Foundation
import SondineKit
import Testing
@testable import SondineCapture

/// The microphone's ring overflowing after a wake or under load (2026-12-28, ADR 004 « Group
/// commit »). Time is driven by hand: the IO delivers its blocks on a virtual clock, the drain
/// runs every 256 ms of it, and each `fsync` of the spool costs virtual time, during which the
/// IO goes on. Prints the sound lost per phase. Opt-in (`SONDINE_BENCH_RING=1`;
/// `SONDINE_BENCH_RING_SYNC_MS`, `SONDINE_BENCH_RING_READ_MS`).
@Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["SONDINE_BENCH_RING"] == "1"))
struct RingOverflowBench {
    /// The IO's callbacks on the virtual clock: one block of `frames` every `frames / rate`.
    final class VirtualIO: @unchecked Sendable {
        let harness: EngineHarness
        let rate: Double
        let frames: Int
        var nextNs: UInt64
        var blockNs: UInt64 { UInt64(Double(frames) / rate * 1e9) }
        var delivered = 0

        init(harness: EngineHarness, rate: Double, frames: Int) {
            self.harness = harness
            self.rate = rate
            self.frames = frames
            nextNs = harness.clock.nanoseconds
        }

        /// Every callback due until `target`, then the clock at `target`.
        func run(until target: UInt64) {
            let samples = EngineHarness.noise(frames: frames, amplitude: 0.01)
            while nextNs + blockNs <= target {
                move(to: nextNs + blockNs)
                harness.hal.deliver(toDevice: "BuiltInMicrophoneDevice", interleaved: samples, channels: 1, hostTicks: nextNs)
                nextNs += blockNs
                delivered += 1
            }
            move(to: target)
        }

        func move(to ns: UInt64) {
            let now = harness.clock.nanoseconds
            if ns > now { harness.clock.advance(seconds: Double(ns - now) / 1e9) }
        }
    }

    /// The spool's file system, whose syncs cost virtual time (no real `fsync`).
    final class ChargingFileSystem: SpoolFileSystem {
        let base = PosixSpoolFileSystem()
        var io: VirtualIO?
        var syncNs: UInt64 = 2_000_000
        var syncs = 0

        func createDirectory(at url: URL) throws { try base.createDirectory(at: url) }
        func createFile(at url: URL) throws -> SpoolFileHandle { try base.createFile(at: url) }
        func openFile(at url: URL) throws -> SpoolFileHandle { try base.openFile(at: url) }
        func write(_ bytes: UnsafeRawBufferPointer, to handle: SpoolFileHandle, at offset: Int64) throws {
            try base.write(bytes, to: handle, at: offset)
        }
        func sync(_ handle: SpoolFileHandle, mode: SpoolSyncMode) throws {
            syncs += 1
            guard let io else { return }
            io.run(until: io.harness.clock.nanoseconds + syncNs)
        }
        func truncate(_ handle: SpoolFileHandle, to length: Int64) throws { try base.truncate(handle, to: length) }
        func size(of handle: SpoolFileHandle) throws -> Int64 { try base.size(of: handle) }
        func read(_ handle: SpoolFileHandle, at offset: Int64, count: Int) throws -> [UInt8] { try base.read(handle, at: offset, count: count) }
        func close(_ handle: SpoolFileHandle) { base.close(handle) }
        func syncDirectory(at url: URL) throws {}
        func contentsOfDirectory(at url: URL) throws -> [URL] { try base.contentsOfDirectory(at: url) }
        func fileExists(at url: URL) -> Bool { base.fileExists(at: url) }
        func isDirectory(at url: URL) -> Bool { base.isDirectory(at: url) }
    }

    /// The engine's clock: while `charging`, each reading costs `perReadNs` of virtual time (the
    /// drain reads it a few times per block), during which the IO goes on: a starved or
    /// paged-out drain.
    final class ChargingClock: HostClock, @unchecked Sendable {
        let base: ManualClock
        var io: VirtualIO?
        var perReadNs: UInt64 = 0
        var charging = false
        var reads = 0
        init(base: ManualClock) { self.base = base }
        var timebase: HostTimebase { base.timebase }
        func anchor() -> ClockAnchor {
            if charging, perReadNs > 0, let io {
                reads += 1
                io.run(until: base.nanoseconds + perReadNs)
            }
            return base.anchor()
        }
    }

    struct Phase {
        var name: String
        var seconds: Double
        var syncMs: Double
        var drains = true
        /// Virtual time per clock reading in the drain (CPU starvation, page faults).
        var readMs = 0.0
    }

    struct Result {
        var gaps: [GapSpan]
        var syncsByPhase: [Int]
        var phaseStartSample: [Int64]
    }

    static func simulate(rate: Double, frames: Int, phases: [Phase]) throws -> Result {
        let fileSystem = ChargingFileSystem()
        var charging: ChargingClock?
        let harness = try EngineHarness(
            hal: .macBook(rate: rate), configure: { $0.ringSeconds = 10 }, makeFileSystem: { fileSystem },
            wrapClock: { clock in
                let wrapped = ChargingClock(base: clock)
                charging = wrapped
                return wrapped
            }
        )
        harness.start()
        let io = VirtualIO(harness: harness, rate: rate, frames: frames)
        fileSystem.io = io
        let clock = try #require(charging)
        clock.io = io
        let runStart = harness.clock.nanoseconds
        var nextDrain = runStart + 256_000_000
        var syncs: [Int] = []
        var starts: [Int64] = []
        for phase in phases {
            starts.append(Int64(Double(harness.clock.nanoseconds - runStart) / 1e9 * 16_000))
            fileSystem.syncNs = UInt64(phase.syncMs * 1e6)
            clock.perReadNs = UInt64(phase.readMs * 1e6)
            let before = fileSystem.syncs
            let end = harness.clock.nanoseconds + UInt64(phase.seconds * 1e9)
            while harness.clock.nanoseconds < end {
                if !phase.drains {
                    io.run(until: end)
                    nextDrain = end
                    break
                }
                io.run(until: max(nextDrain, harness.clock.nanoseconds))
                clock.charging = true
                harness.engine.drainNow()
                clock.charging = false
                // A repeating dispatch timer that fired late fires once, as soon as it can.
                nextDrain = max(harness.clock.nanoseconds, nextDrain + 256_000_000)
            }
            syncs.append(fileSystem.syncs - before)
            print("ring-bench-phase \(phase.name): \(clock.reads) clock readings charged, \(io.delivered) blocks delivered")
        }
        fileSystem.io = nil
        clock.io = nil
        harness.engine.stop()
        let gaps = harness.recorder.all.flatMap { event -> [GapSpan] in
            if case .commit(let commit) = event { commit.gaps } else { [] }
        }
        return Result(gaps: gaps, syncsByPhase: syncs, phaseStartSample: starts)
    }

    static func describe(_ result: Result, phases: [Phase]) -> String {
        var lines: [String] = []
        for (index, phase) in phases.enumerated() {
            let from = result.phaseStartSample[index]
            let to = index + 1 < phases.count ? result.phaseStartSample[index + 1] : .max
            let gaps = result.gaps.filter { $0.reason == .ringOverflow && $0.fromSample >= from && $0.fromSample < to }
            let lengths = gaps.map { Double($0.toSample - $0.fromSample) / 16 }.sorted()
            let kept = zip(gaps, gaps.dropFirst()).map { Double($1.fromSample - $0.toSample) / 16 }.sorted()
            let lost = lengths.reduce(0, +) / 1_000
            let median = lengths.isEmpty ? 0 : lengths[lengths.count / 2]
            let keptMedian = kept.isEmpty ? 0 : kept[kept.count / 2]
            lines.append(String(
                format: "  %@ (%.0f s, sync %.0f ms): %d gaps, %.1f s lost, median gap %.0f ms, longest %.0f ms, median kept between gaps %.0f ms, %d syncs",
                phase.name, phase.seconds, phase.syncMs, gaps.count, lost, median, lengths.last ?? 0, keptMedian, result.syncsByPhase[index]
            ))
        }
        return lines.joined(separator: "\n")
    }

    /// A 12 s stall (the drain held up) fills the ring; then each `fsync` costs `syncMs`.
    @Test func aLateDrainCatchesUpOrNot() throws {
        let env = ProcessInfo.processInfo.environment
        let costs = (env["SONDINE_BENCH_RING_SYNC_MS"] ?? "2,10,20,25,40,60,100,150").split(separator: ",").compactMap { Double($0) }
        for (rate, frames) in [(96_000.0, 4_096), (48_000.0, 4_096)] {
            for cost in costs {
                let phases = [
                    Phase(name: "before", seconds: 5, syncMs: 2),
                    Phase(name: "stall", seconds: 12, syncMs: 2, drains: false),
                    Phase(name: "slow disk", seconds: 120, syncMs: cost),
                    Phase(name: "after", seconds: 30, syncMs: 2),
                ]
                let result = try Self.simulate(rate: rate, frames: frames, phases: phases)
                print("ring-bench \(Int(rate)) Hz, \(frames)-frame blocks, sync \(Int(cost)) ms:\n" + Self.describe(result, phases: phases))
            }
        }
    }

    /// No stall: only the slow disk. Does a slow fsync alone start the loop?
    @Test func aSlowDiskAloneOverflowsOrNot() throws {
        for cost in [100.0, 300.0, 600.0, 1_000.0, 2_000.0] {
            let phases = [
                Phase(name: "before", seconds: 5, syncMs: 2),
                Phase(name: "slow disk", seconds: 120, syncMs: cost),
                Phase(name: "after", seconds: 30, syncMs: 2),
            ]
            let result = try Self.simulate(rate: 96_000, frames: 4_096, phases: phases)
            print("ring-bench-nostall 96000 Hz, sync \(Int(cost)) ms:\n" + Self.describe(result, phases: phases))
        }
    }

    /// The ring filled while the disk was very slow (1.5 s a sync), then each sync costs
    /// `syncMs`: does the drain get back to real time?
    @Test func aRingFilledByAVerySlowDiskStaysFullOrNot() throws {
        let env = ProcessInfo.processInfo.environment
        let costs = (env["SONDINE_BENCH_RING_SYNC_MS"] ?? "2,10,15,20,25,40,60,80,100,150").split(separator: ",").compactMap { Double($0) }
        for (rate, frames) in [(96_000.0, 4_096), (48_000.0, 4_096)] {
            for cost in costs {
                let phases = [
                    Phase(name: "before", seconds: 5, syncMs: 2),
                    Phase(name: "very slow disk", seconds: 30, syncMs: 1_500),
                    Phase(name: "slow disk", seconds: 120, syncMs: cost),
                    Phase(name: "after", seconds: 60, syncMs: 2),
                ]
                let result = try Self.simulate(rate: rate, frames: frames, phases: phases)
                print("ring-bench-filled \(Int(rate)) Hz, sync \(Int(cost)) ms:\n" + Self.describe(result, phases: phases))
            }
        }
    }

    /// The drain starved (each clock reading in it costs 25 ms: some 100 ms or more a block)
    /// for 30 s, then only the disk is slow (`syncMs` a sync): does it get back to real time?
    @Test func aStarvedDrainThenASlowDisk() throws {
        let env = ProcessInfo.processInfo.environment
        let readMs = Double(env["SONDINE_BENCH_RING_READ_MS"] ?? "") ?? 60
        let costs = (env["SONDINE_BENCH_RING_SYNC_MS"] ?? "2,10,15,20,25,40,60,80,100,150").split(separator: ",").compactMap { Double($0) }
        for (rate, frames) in [(96_000.0, 4_096), (48_000.0, 4_096)] {
            for cost in costs {
                let phases = [
                    Phase(name: "before", seconds: 5, syncMs: 2),
                    Phase(name: "starved", seconds: 30, syncMs: 2, readMs: readMs),
                    Phase(name: "slow disk", seconds: 120, syncMs: cost),
                    Phase(name: "after", seconds: 60, syncMs: 2),
                ]
                let result = try Self.simulate(rate: rate, frames: frames, phases: phases)
                print("ring-bench-starved \(Int(rate)) Hz, sync \(Int(cost)) ms:\n" + Self.describe(result, phases: phases))
            }
        }
    }

    /// The real file system (the scratch directory on the system disk) and real CPU: the
    /// drain's cost per 4,096-frame block at 96 kHz, as it is (a commit every 2 s) and latched
    /// (a ring gap before every block, so a commit every block).
    @Test func whatABlockCostsOnThisMac() throws {
        final class TimingFileSystem: SpoolFileSystem {
            let base = PosixSpoolFileSystem()
            var syncNs: [UInt64] = []
            func createDirectory(at url: URL) throws { try base.createDirectory(at: url) }
            func createFile(at url: URL) throws -> SpoolFileHandle { try base.createFile(at: url) }
            func openFile(at url: URL) throws -> SpoolFileHandle { try base.openFile(at: url) }
            func write(_ bytes: UnsafeRawBufferPointer, to handle: SpoolFileHandle, at offset: Int64) throws {
                try base.write(bytes, to: handle, at: offset)
            }
            func sync(_ handle: SpoolFileHandle, mode: SpoolSyncMode) throws {
                let start = clock_gettime_nsec_np(CLOCK_UPTIME_RAW)
                try base.sync(handle, mode: mode)
                syncNs.append(clock_gettime_nsec_np(CLOCK_UPTIME_RAW) - start)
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
        func percentile(_ values: [Double], _ p: Double) -> Double {
            let sorted = values.sorted()
            return sorted.isEmpty ? 0 : sorted[min(sorted.count - 1, Int(Double(sorted.count) * p))]
        }
        for latched in [false, true] {
            let fileSystem = TimingFileSystem()
            let harness = try EngineHarness(hal: .macBook(rate: 96_000), configure: { $0.ringSeconds = 10 }, makeFileSystem: { fileSystem })
            harness.start()
            let blockSeconds = 4_096.0 / 96_000
            let samples = EngineHarness.noise(frames: 4_096, amplitude: 0.01)
            var drains: [Double] = []
            for _ in 0..<700 {
                let before = fileSystem.syncNs.count
                let start = clock_gettime_nsec_np(CLOCK_UPTIME_RAW)
                harness.hal.deliver(toDevice: "BuiltInMicrophoneDevice", interleaved: samples, channels: 1, hostTicks: harness.clock.nanoseconds)
                // Latched: 128 ms missing before each block (a gap, which goes through the same
                // `markGap` as a ring overflow's), so each drained block forces a commit.
                harness.clock.advance(seconds: latched ? 4 * blockSeconds : blockSeconds)
                harness.engine.drainNow()
                let total = Double(clock_gettime_nsec_np(CLOCK_UPTIME_RAW) - start)
                let synced = fileSystem.syncNs[before...].reduce(0, +)
                drains.append((total - Double(synced)) / 1e6)
            }
            harness.engine.stop()
            let syncs = fileSystem.syncNs.map { Double($0) / 1e6 }
            print(String(
                format: "ring-bench-real %@: drain without syncs per block median %.3f ms, p99 %.3f ms; %d syncs (%.2f per block), median %.2f ms, p99 %.2f ms",
                latched ? "latched" : "as it is", percentile(drains, 0.5), percentile(drains, 0.99), syncs.count,
                Double(syncs.count) / Double(drains.count), percentile(syncs, 0.5), percentile(syncs, 0.99)
            ))
        }
    }
}
