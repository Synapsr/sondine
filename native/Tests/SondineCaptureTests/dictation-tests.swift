import Foundation
import Testing
@testable import SondineCapture

/// Dictation by Sondine on the fake HAL (ADR 056): the pre-roll, the live track and its tail in
/// the file, cancel, a pause or a hold (nothing reaches the spool), a stopped microphone opened
/// for the dictation alone, refused paths, one at a time, and the progress. Synthetic audio only.
@Suite(.serialized)
struct DictationTests {
    private static let mic = "BuiltInMicrophoneDevice"
    private static let micTrack = "input:BuiltInMicrophoneDevice"
    private static let id = "5d2e8f4a-1b3c-4d6e-9f70-8a9b0c1d2e3f"
    private static let other = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d"

    private struct Dictating {
        let harness: EngineHarness

        var directory: URL { harness.directory.url.appending(path: "run/dictation", directoryHint: .isDirectory) }
        func path(_ id: String = DictationTests.id) -> String { directory.appending(path: "\(id).pcm").path(percentEncoded: false) }

        func start(_ id: String = DictationTests.id, request: String = "d1") {
            harness.send(.dictationStart(id: request, dictationId: id, path: path(id)))
        }

        func samples(_ id: String = DictationTests.id) throws -> [Int16] {
            let data = try Data(contentsOf: URL(filePath: path(id)))
            return data.withUnsafeBytes { raw in raw.bindMemory(to: Int16.self).map { Int16(littleEndian: $0) } }
        }

        var started: [DictationStartedEvent] {
            harness.recorder.all.compactMap { if case .dictationStarted(let event) = $0 { event } else { nil } }
        }
        var progress: [DictationProgressEvent] {
            harness.recorder.all.compactMap { if case .dictationProgress(let event) = $0 { event } else { nil } }
        }
        var stopped: [DictationStoppedEvent] {
            harness.recorder.all.compactMap { if case .dictationStopped(let event) = $0 { event } else { nil } }
        }
        var listens: [ListenEvent] {
            harness.recorder.all.compactMap { if case .listen(let event) = $0 { event } else { nil } }
        }
        func errors(_ request: String) -> [ErrorEvent] { harness.recorder.errors.filter { $0.replyTo == request } }

        /// The samples written so far, as one tick says them.
        func progressAfterTick() -> [DictationProgressEvent] {
            harness.engine.dictationTickNow()
            return progress
        }

        /// Feeds 50 ms blocks until the dictation stops (at most `seconds`).
        func feedUntilStopped(seconds: Double, amplitude: Float, uid: String = DictationTests.mic, rate: Double = 48_000) {
            var left = seconds
            while stopped.isEmpty, left > 0 {
                harness.feedMicrophone(uid: uid, seconds: 0.05, rate: rate, amplitude: amplitude)
                left -= 0.05
            }
        }
    }

    // MARK: Priority (amended 2026-12-25)

    /// The QoS the engine's blocks ran at, from any thread.
    private final class QoSLog: @unchecked Sendable {
        private let lock = NSLock()
        private var entries: [(String, qos_class_t)] = []

        func add(_ what: String, _ qos: qos_class_t) { lock.withLock { entries.append((what, qos)) } }
        func of(_ what: String) -> [qos_class_t] { lock.withLock { entries.filter { $0.0 == what }.map(\.1) } }
    }

    @Test(arguments: ["stop", "cancel", "core gone", "microphone unplugged"])
    func aDictationRunsAtTheUsersPriorityOnlyWhileItLasts(end: String) throws {
        let harness = try EngineHarness { options in
            options.timers = true
            options.dictationTickMs = 20
        }
        let dictating = Dictating(harness: harness)
        let log = QoSLog()
        harness.engine.queue.sync { harness.engine.qosObserver = { log.add($0, $1) } }
        harness.start()
        harness.feedMicrophone(seconds: 0.6, amplitude: 0.01)
        dictating.start()
        // Its ticks, at the user's priority.
        let deadline = Date().addingTimeInterval(5)
        while log.of("tick").count < 3, Date() < deadline { Thread.sleep(forTimeInterval: 0.01) }
        #expect(log.of("tick").count >= 3)
        #expect(log.of("tick").allSatisfy { $0 == QOS_CLASS_USER_INTERACTIVE })
        #expect(log.of("dictation.start") == [QOS_CLASS_USER_INTERACTIVE])
        switch end {
        case "stop":
            harness.send(.dictationStop(id: "d2", dictationId: Self.id))
            dictating.feedUntilStopped(seconds: 3, amplitude: 0)
            #expect(log.of("dictation.stop") == [QOS_CLASS_USER_INTERACTIVE])
        case "cancel":
            harness.send(.dictationCancel(id: "d2", dictationId: Self.id))
        case "core gone":
            harness.engine.clientDisconnected()
            harness.settle()
        default:
            harness.hal.removeDevice(uid: Self.mic)
            harness.settle()
        }
        #expect(!dictating.stopped.isEmpty)
        #expect(harness.engine.queue.sync { harness.engine.dictation == nil })
        // Nothing of it runs any more, and the next request is the queue's own.
        let ticks = log.of("tick").count
        Thread.sleep(forTimeInterval: 0.1)
        #expect(log.of("tick").count == ticks)
        harness.send(.snapshot(id: "s1"))
        #expect(log.of("snapshot") == [QOS_CLASS_UTILITY])
    }

    // MARK: While Sondine listens

    @Test func thePreRollThenTheLiveTrackAndASilentTailAreWhatTheSpoolGot() throws {
        let harness = try EngineHarness()
        let dictating = Dictating(harness: harness)
        harness.start()
        harness.feedMicrophone(seconds: 1, amplitude: 0.01)
        let spooled = try #require(harness.engine.mic?.processor.nextSampleIndex)
        #expect(harness.engine.mic?.processor.preRoll?.count == 8_000)

        dictating.start()
        #expect(harness.recorder.acks("d1") == 1)
        let started = try #require(dictating.started.first)
        #expect(started == DictationStartedEvent(dictationId: Self.id, trackKey: Self.micTrack, preRollSamples: 8_000, isPrivate: false))
        // While Sondine listens, the dictation is a listen span of Sondine, from its pre-roll.
        let active = try #require(dictating.listens.first)
        #expect(active.listenId == Self.id && active.bundleId == "app.sondine" && active.via == .app && active.state == .active)
        let preRollStart = try #require(harness.engine.mic?.processor.clockPoint(sample: spooled - 8_000))
        #expect(active.at == preRollStart)
        // Started, the listen span, then the ack.
        let order = harness.recorder.all.compactMap { event -> String? in
            switch event {
            case .dictationStarted: "started"
            case .listen: "listen"
            case .ack(let ack) where ack.replyTo == "d1": "ack"
            default: nil
            }
        }
        #expect(order == ["started", "listen", "ack"])
        let attributes = try FileManager.default.attributesOfItem(atPath: dictating.path())
        #expect((attributes[.posixPermissions] as? Int) == 0o600)

        harness.feedMicrophone(seconds: 0.5, amplitude: 0.01)
        harness.send(.dictationStop(id: "d2", dictationId: Self.id))
        #expect(harness.recorder.acks("d2") == 1)
        #expect(dictating.stopped.isEmpty)
        let atStop = try #require(dictating.progressAfterTick().last).samples
        dictating.feedUntilStopped(seconds: 2, amplitude: 0)
        let stopped = try #require(dictating.stopped.first)
        #expect(stopped.reason == .stop)
        #expect(!stopped.isPrivate)
        #expect(!stopped.speechHeard)
        // 200 ms of silence after the stop, to the next 10 ms frame.
        #expect((3_200..<3_360).contains(stopped.samples - atStop))
        let ended = try #require(dictating.listens.last)
        #expect(ended.state == .ended && ended.listenId == Self.id)
        #expect(ended.at.continuousNs.value > active.at.continuousNs.value)

        harness.engine.stop()
        let file = try dictating.samples()
        #expect(Int64(file.count) == stopped.samples)
        // The spool kept everything, the dictation's samples included, unchanged.
        let spool = try AppTapsTests.pcm(root: harness.directory.url.appending(path: "spool", directoryHint: .isDirectory), trackKey: Self.micTrack)
        let from = Int(spooled) - 8_000
        #expect(spool.count >= from + file.count)
        let expected = spool[from..<(from + file.count)].map { Int16(($0 * 32_768).rounded()) }
        #expect(file == expected)
        #expect(harness.recorder.trackCloses.filter { $0.trackKey == Self.micTrack }.allSatisfy { $0.reason == .shutdown })
    }

    @Test func speechAfterTheStopExtendsTheTailTo600Ms() throws {
        let harness = try EngineHarness()
        let dictating = Dictating(harness: harness)
        harness.start()
        harness.feedMicrophone(seconds: 1, amplitude: 0.001)
        dictating.start()
        harness.feedMicrophone(seconds: 0.3, amplitude: 0.001)
        harness.send(.dictationStop(id: "d2", dictationId: Self.id))
        let atStop = try #require(dictating.progressAfterTick().last).samples
        dictating.feedUntilStopped(seconds: 2, amplitude: 0.2)
        let stopped = try #require(dictating.stopped.first)
        #expect(stopped.speechHeard)
        #expect(stopped.samples - atStop == 9_600)
        #expect(try dictating.samples().count == Int(stopped.samples))
        harness.engine.stop()
    }

    @Test func aStartInTheTailEndsItThereAndTheTwoFilesJoinWithoutOverlap() throws {
        // The second press came while the first was in its tail (amended 2026-12-25): the first
        // ends at once, the second starts, and between the two files nothing is twice or lost.
        let harness = try EngineHarness()
        let dictating = Dictating(harness: harness)
        harness.start()
        harness.feedMicrophone(seconds: 1, amplitude: 0.01)
        let spooled = try #require(harness.engine.mic?.processor.nextSampleIndex)
        dictating.start()
        harness.feedMicrophone(seconds: 0.5, amplitude: 0.2)
        harness.send(.dictationStop(id: "d2", dictationId: Self.id))
        // Speech goes on into the tail: 300 ms of it, the tail not over.
        harness.feedMicrophone(seconds: 0.3, amplitude: 0.2)
        #expect(dictating.stopped.isEmpty)
        dictating.start(Self.other, request: "d3")
        #expect(harness.recorder.acks("d3") == 1)
        let first = try #require(dictating.stopped.first)
        #expect(first.dictationId == Self.id && first.reason == .stop)
        let second = try #require(dictating.started.last)
        #expect(second.dictationId == Self.other)
        // The first said it ended before the second said it started.
        let order = harness.recorder.all.compactMap { event -> String? in
            switch event {
            case .dictationStopped(let event): "stopped \(event.dictationId)"
            case .dictationStarted(let event): "started \(event.dictationId)"
            default: nil
            }
        }
        #expect(order == ["started \(Self.id)", "stopped \(Self.id)", "started \(Self.other)"])
        // It kept the shortest tail; the second took the rest of it as its pre-roll.
        #expect(second.preRollSamples > 0 && second.preRollSamples < 8_000)
        harness.feedMicrophone(seconds: 0.4, amplitude: 0.2)
        harness.send(.dictationStop(id: "d4", dictationId: Self.other))
        dictating.feedUntilStopped(seconds: 2, amplitude: 0)
        harness.engine.stop()
        let a = try dictating.samples()
        let b = try dictating.samples(Self.other)
        #expect(Int64(a.count) == first.samples)
        // Both files, end to end, are the spool from the first's pre-roll on.
        let spool = try AppTapsTests.pcm(root: harness.directory.url.appending(path: "spool", directoryHint: .isDirectory), trackKey: Self.micTrack)
        let from = Int(spooled) - 8_000
        let joined = a + b
        #expect(spool.count >= from + joined.count)
        #expect(joined == spool[from..<(from + joined.count)].map { Int16(($0 * 32_768).rounded()) })
        // Their listen spans meet: the first ends where the second begins.
        let firstEnd = try #require(dictating.listens.last { $0.listenId == Self.id && $0.state == .ended })
        let secondStart = try #require(dictating.listens.first { $0.listenId == Self.other && $0.state == .active })
        #expect(firstEnd.at == secondStart.at)
    }

    @Test func aStartWhileOneStillRecordsIsRefused() throws {
        let harness = try EngineHarness()
        let dictating = Dictating(harness: harness)
        harness.start()
        harness.feedMicrophone(seconds: 0.6, amplitude: 0.01)
        dictating.start()
        harness.feedMicrophone(seconds: 0.3, amplitude: 0.2)
        dictating.start(Self.other, request: "d2")
        #expect(dictating.errors("d2").first?.code == .requestRejected)
        #expect(dictating.stopped.isEmpty)
        #expect(harness.engine.queue.sync { harness.engine.dictation?.id } == Self.id)
        harness.engine.stop()
    }

    @Test func cancelClosesAtOnceBeforeItsAck() throws {
        let harness = try EngineHarness()
        let dictating = Dictating(harness: harness)
        harness.start()
        harness.feedMicrophone(seconds: 0.5)
        dictating.start()
        harness.feedMicrophone(seconds: 0.3)
        harness.send(.dictationCancel(id: "d3", dictationId: Self.id))
        let stopped = try #require(dictating.stopped.first)
        #expect(stopped.reason == .cancel)
        let ackIndex = try #require(harness.recorder.all.firstIndex { if case .ack(let ack) = $0 { ack.replyTo == "d3" } else { false } })
        let stoppedIndex = try #require(harness.recorder.all.firstIndex { if case .dictationStopped = $0 { true } else { false } })
        #expect(stoppedIndex < ackIndex)
        let written = try dictating.samples().count
        #expect(Int64(written) == stopped.samples)
        harness.feedMicrophone(seconds: 0.5)
        #expect(try dictating.samples().count == written)
        #expect(dictating.listens.last?.state == .ended)
        // Over: another stop or cancel is refused.
        harness.send(.dictationStop(id: "d4", dictationId: Self.id))
        #expect(dictating.errors("d4").first?.code == .requestRejected)
        harness.engine.stop()
    }

    // MARK: During a pause or a hold

    @Test func duringAPauseTheMicrophoneOpensForTheDictationAloneAndNothingIsSpooled() throws {
        let harness = try EngineHarness()
        let dictating = Dictating(harness: harness)
        harness.start()
        harness.feedMicrophone(seconds: 1, amplitude: 0.01)
        harness.send(.pause(id: "p", scope: .microphone))
        #expect(harness.hal.inputMuted)
        harness.recorder.clear()

        dictating.start()
        #expect(dictating.started.first == DictationStartedEvent(dictationId: Self.id, trackKey: Self.micTrack, preRollSamples: 0, isPrivate: true))
        #expect(!harness.hal.inputMuted)
        #expect(harness.engine.state.microphoneMuted)
        harness.feedMicrophone(seconds: 0.2, amplitude: 0.001)
        harness.feedMicrophone(seconds: 0.8, amplitude: 0.2)
        harness.send(.dictationStop(id: "d2", dictationId: Self.id))
        dictating.feedUntilStopped(seconds: 2, amplitude: 0)
        let stopped = try #require(dictating.stopped.first)
        #expect(stopped.reason == .stop)
        #expect(stopped.isPrivate)
        #expect(dictating.progress.allSatisfy { $0.isPrivate })
        // A pause, no zone's hold: core keeps it from its own file (amended 2026-12-10).
        #expect(!stopped.held)
        #expect(dictating.progress.allSatisfy { !$0.held })
        #expect(stopped.speechHeard)
        #expect(stopped.samples > 15_000)
        #expect(try dictating.samples().count == Int(stopped.samples))
        // Muted again; no run, region, commit or listen span came of it.
        #expect(harness.hal.inputMuted)
        #expect(harness.recorder.trackOpens.isEmpty)
        #expect(harness.recorder.regionOpens.isEmpty)
        #expect(!harness.recorder.all.contains { if case .commit = $0 { true } else { false } })
        #expect(dictating.listens.isEmpty)
        harness.engine.stop()
        let spool = try AppTapsTests.pcm(root: harness.directory.url.appending(path: "spool", directoryHint: .isDirectory), trackKey: Self.micTrack)
        #expect(spool.count <= 16_000)
    }

    @Test func aPauseDuringADictationEndsTheSpoolNotTheDictation() throws {
        let harness = try EngineHarness()
        let dictating = Dictating(harness: harness)
        harness.start()
        harness.feedMicrophone(seconds: 1)
        dictating.start()
        harness.feedMicrophone(seconds: 0.5)
        #expect(dictating.progressAfterTick().last?.isPrivate == false)
        harness.send(.pause(id: "p", scope: .microphone))
        // The run ends; the microphone stays open for the dictation.
        #expect(harness.recorder.trackCloses.last?.reason == .paused)
        #expect(!harness.hal.inputMuted)
        let spooled = harness.recorder.trackCloses.last?.endSample ?? 0
        // The listen span ends at the pause, with the last sample the spool got.
        let ended = try #require(dictating.listens.last)
        #expect(ended.state == .ended)
        let close = try #require(harness.recorder.trackCloses.last)
        #expect(ended.at.continuousNs.value <= close.at.continuousNs.value)
        // Private from the pause on, for good.
        harness.feedMicrophone(seconds: 0.5)
        #expect(dictating.progressAfterTick().last?.isPrivate == true)
        harness.send(.dictationStop(id: "d2", dictationId: Self.id))
        dictating.feedUntilStopped(seconds: 2, amplitude: 0)
        let stopped = try #require(dictating.stopped.first)
        #expect(stopped.reason == .stop)
        #expect(stopped.isPrivate)
        #expect(stopped.samples > 8_000 + spooled - 16_000 + 8_000)
        #expect(harness.hal.inputMuted)
        #expect(dictating.listens.count == 2)
        harness.engine.stop()
    }

    @Test func aResumeBeforeTheStopLeavesTheDictationPrivateAndItsListenSpanEnded() throws {
        let harness = try EngineHarness()
        let dictating = Dictating(harness: harness)
        harness.start()
        harness.feedMicrophone(seconds: 1)
        dictating.start()
        harness.feedMicrophone(seconds: 0.5)
        harness.send(.pause(id: "p", scope: .microphone))
        harness.feedMicrophone(seconds: 0.5)
        let ended = try #require(dictating.listens.last)
        #expect(ended.state == .ended)
        // Listening again while the dictation goes on: the spool takes the microphone again,
        // the dictation stays private and its span stays where the pause put it.
        harness.send(.resume(id: "r", scope: .microphone))
        harness.feedMicrophone(seconds: 0.5)
        #expect(harness.engine.state.microphoneRunId != nil)
        #expect(dictating.progressAfterTick().last?.isPrivate == true)
        harness.send(.snapshot(id: "s"))
        #expect(!harness.recorder.all.contains { if case .listen(let event) = $0 { event.replyTo == "s" } else { false } })
        harness.send(.dictationStop(id: "d2", dictationId: Self.id))
        dictating.feedUntilStopped(seconds: 2, amplitude: 0)
        let stopped = try #require(dictating.stopped.first)
        #expect(stopped.isPrivate)
        #expect(dictating.listens.count == 2)
        #expect(dictating.listens.last == ended)
        harness.engine.stop()
    }

    @Test func aHoldDuringADictationMakesItPrivateAndEndsItsSpanAtTheCut() throws {
        let zoom = AppBundle(bundleId: "us.zoom.xos", name: "Zoom")
        let harness = try EngineHarness(introspection: FixtureIntrospection(rows: [7_001: .init(app: zoom)]))
        let dictating = Dictating(harness: harness)
        var config = CaptureConfig()
        config.excludedBundleIds = ["us.zoom.xos"]
        harness.start(config)
        harness.feedMicrophone(seconds: 1)
        dictating.start()
        harness.feedMicrophone(seconds: 0.5)
        let zoomProcess = harness.hal.addProcess(pid: 7_001, bundleID: "us.zoom.xos")
        harness.settle()
        harness.hal.setProcessIO(zoomProcess, input: true, output: false, inputDevices: [Self.mic], outputDevices: [])
        harness.settle()
        #expect(harness.engine.state.heldMicrophone)
        #expect(harness.recorder.trackCloses.last?.reason == .held)
        let ended = try #require(dictating.listens.last)
        #expect(ended.state == .ended)
        let close = try #require(harness.recorder.trackCloses.last)
        #expect(ended.at.continuousNs.value <= close.at.continuousNs.value)
        harness.feedMicrophone(seconds: 0.5)
        #expect(dictating.progressAfterTick().last?.isPrivate == true)
        // Held by a zone: said, so core keeps nothing of it, even during a pause.
        #expect(dictating.progress.last?.held == true)
        harness.send(.dictationStop(id: "d2", dictationId: Self.id))
        dictating.feedUntilStopped(seconds: 2, amplitude: 0)
        #expect(dictating.stopped.first?.isPrivate == true)
        #expect(dictating.stopped.first?.held == true)
        #expect(dictating.listens.count == 2)
        harness.engine.stop()
    }

    @Test func aStoppedBluetoothMicrophoneIsOpenedForTheDictationAndClosedAfter() throws {
        let harness = try EngineHarness()
        let dictating = Dictating(harness: harness)
        harness.hal.addDevice(uid: "airpods", name: "AirPods Pro", transport: "blue", input: 1, output: 2, rate: 24_000)
        harness.start()
        harness.send(.pinInput(id: "pin", deviceUid: "airpods", allowBluetooth: true))
        harness.feedMicrophone(uid: "airpods", seconds: 0.5, rate: 24_000)
        harness.send(.pause(id: "p", scope: .microphone))
        #expect(!harness.hal.startedIOProcs.contains { $0.inputOnly })
        harness.recorder.clear()

        dictating.start()
        #expect(dictating.started.first == DictationStartedEvent(dictationId: Self.id, trackKey: "input:airpods", preRollSamples: 0, isPrivate: true))
        #expect(harness.hal.startedIOProcs.filter(\.inputOnly).count == 1)
        harness.feedMicrophone(uid: "airpods", seconds: 0.5, rate: 24_000)
        harness.engine.dictationTickNow()
        #expect((dictating.progress.last?.samples ?? 0) > 7_000)
        harness.send(.dictationStop(id: "d2", dictationId: Self.id))
        dictating.feedUntilStopped(seconds: 2, amplitude: 0, uid: "airpods", rate: 24_000)
        #expect(dictating.stopped.first?.reason == .stop)
        #expect(!harness.hal.startedIOProcs.contains { $0.inputOnly })
        #expect(harness.recorder.trackOpens.isEmpty)
        harness.engine.stop()
    }

    // MARK: Devices

    @Test func aMicrophoneThatGoesAwayEndsTheDictation() throws {
        let harness = try EngineHarness()
        let dictating = Dictating(harness: harness)
        harness.hal.addDevice(uid: "usb-mic", name: "USB Microphone", transport: "usb ", input: 1, output: 0)
        harness.hal.setDefault(.input, uid: "usb-mic")
        harness.start()
        harness.feedMicrophone(uid: "usb-mic", seconds: 0.5)
        dictating.start()
        #expect(dictating.started.first?.trackKey == "input:usb-mic")
        harness.feedMicrophone(uid: "usb-mic", seconds: 0.3)
        harness.hal.removeDevice(uid: "usb-mic")
        harness.settle()
        let stopped = try #require(dictating.stopped.first)
        #expect(stopped.reason == .deviceLost)
        #expect(stopped.samples > 8_000)
        #expect(dictating.listens.last?.state == .ended)
        harness.engine.stop()
    }

    @Test func withoutAMicrophoneTheDictationStopsAtOnceAndNoFileIsMade() throws {
        let harness = try EngineHarness()
        let dictating = Dictating(harness: harness)
        harness.hal.removeDevice(uid: Self.mic)
        harness.start()
        dictating.start()
        #expect(dictating.started.isEmpty)
        #expect(dictating.stopped == [DictationStoppedEvent(dictationId: Self.id, samples: 0, speechHeard: false, reason: .noMicrophone, isPrivate: true)])
        #expect(harness.recorder.acks("d1") == 1)
        #expect(!FileManager.default.fileExists(atPath: dictating.path()))
        harness.engine.stop()
    }

    // MARK: Requests

    @Test func pathsOutsideTheDictationDirectoryAreRefused() throws {
        let harness = try EngineHarness()
        let dictating = Dictating(harness: harness)
        harness.start()
        let root = harness.directory.url.path(percentEncoded: false)
        let outside = [
            root + "spool/a.pcm",
            root + "run/a.pcm",
            "/tmp/a.pcm",
            root + "run/dictation/sub/a.pcm",
        ]
        for (index, path) in outside.enumerated() {
            harness.send(.dictationStart(id: "o\(index)", dictationId: Self.id, path: path))
            #expect(dictating.errors("o\(index)").first?.code == .requestRejected, "\(path)")
        }
        // A symbolic link out of the directory.
        try FileManager.default.createSymbolicLink(atPath: dictating.directory.appending(path: "link").path(percentEncoded: false), withDestinationPath: root + "spool")
        harness.send(.dictationStart(id: "l", dictationId: Self.id, path: dictating.directory.appending(path: "link/a.pcm").path(percentEncoded: false)))
        #expect(dictating.errors("l").first?.code == .requestRejected)
        // A file that exists is never written over.
        FileManager.default.createFile(atPath: dictating.path(), contents: Data([1, 2]))
        dictating.start(request: "x")
        #expect(dictating.errors("x").first?.code == .requestRejected)
        #expect(try Data(contentsOf: URL(filePath: dictating.path())) == Data([1, 2]))
        #expect(dictating.started.isEmpty)
        // The directory is the helper's: 0700.
        let attributes = try FileManager.default.attributesOfItem(atPath: dictating.directory.path(percentEncoded: false))
        #expect((attributes[.posixPermissions] as? Int) == 0o700)
        // Relative or dotted paths never reach the engine.
        for line in [
            #"{"type":"dictation.start","id":"r","dictationId":"\#(Self.id)","path":"run/dictation/a.pcm"}"#,
            #"{"type":"dictation.start","id":"r","dictationId":"\#(Self.id)","path":"/x/run/dictation/../a.pcm"}"#,
        ] {
            guard case .failure(let failure) = ControlMessage.decode(line: Data(line.utf8)) else {
                Issue.record("accepted \(line)")
                continue
            }
            #expect(failure.code == .requestInvalid)
        }
        harness.engine.stop()
    }

    @Test func oneDictationAtATime() throws {
        let harness = try EngineHarness()
        let dictating = Dictating(harness: harness)
        harness.start()
        harness.feedMicrophone(seconds: 0.5)
        dictating.start()
        dictating.start(Self.other, request: "d2")
        #expect(dictating.errors("d2").first?.code == .requestRejected)
        #expect(!FileManager.default.fileExists(atPath: dictating.path(Self.other)))
        harness.send(.dictationStop(id: "d3", dictationId: Self.other))
        #expect(dictating.errors("d3").first?.code == .requestRejected)
        harness.send(.dictationCancel(id: "d4", dictationId: Self.id))
        dictating.start(Self.other, request: "d5")
        #expect(harness.recorder.acks("d5") == 1)
        #expect(dictating.started.map(\.dictationId) == [Self.id, Self.other])
        harness.engine.stop()
        // The helper stopping ends the dictation.
        #expect(dictating.stopped.last == DictationStoppedEvent(
            dictationId: Self.other, samples: dictating.stopped.last?.samples ?? 0, speechHeard: false, reason: .error, isPrivate: false
        ))
    }

    @Test func aSnapshotReplaysTheDictationAndItsListenSpan() throws {
        let harness = try EngineHarness()
        let dictating = Dictating(harness: harness)
        harness.start()
        harness.feedMicrophone(seconds: 1)
        dictating.start()
        harness.send(.snapshot(id: "s"))
        let replayed = harness.recorder.all.filter { $0.replyTo == "s" }
        #expect(replayed.contains { if case .dictationStarted(let event) = $0 { event.dictationId == Self.id && event.preRollSamples == 8_000 } else { false } })
        #expect(replayed.contains { if case .listen(let event) = $0 { event.listenId == Self.id && event.state == .active } else { false } })
        harness.engine.stop()
    }

    // MARK: The longest dictation

    @Test func theLongestDictationIs600SecondsAsTheProtocolSays() {
        // packages/protocol: DICTATION_MAX_SECONDS.
        #expect(CaptureOptions().dictationMaxSeconds == 600)
    }

    @Test func aDictationThatReachesTheLimitEndsOnItsOwnAfterItsTail() throws {
        let harness = try EngineHarness { $0.dictationMaxSeconds = 1 }
        let dictating = Dictating(harness: harness)
        harness.start()
        harness.feedMicrophone(seconds: 0.5)
        dictating.start()
        // The tenth tick reaches 1 s: the tail starts.
        for _ in 0..<10 {
            harness.feedMicrophone(seconds: 0.1)
            harness.engine.dictationTickNow()
        }
        #expect(dictating.stopped.isEmpty)
        let atLimit = try #require(dictating.progress.last).samples
        dictating.feedUntilStopped(seconds: 2, amplitude: 0)
        let stopped = try #require(dictating.stopped.first)
        #expect(stopped.reason == .limit)
        // Its 200 ms tail, to the next 10 ms frame.
        #expect((3_200..<3_360).contains(stopped.samples - atLimit))
        // Core's stop after the limit changes nothing.
        harness.send(.dictationStop(id: "late", dictationId: Self.id))
        #expect(dictating.stopped.count == 1)
        harness.engine.stop()
    }

    @Test func aStopBeforeTheLimitIsAStop() throws {
        let harness = try EngineHarness { $0.dictationMaxSeconds = 1 }
        let dictating = Dictating(harness: harness)
        harness.start()
        harness.feedMicrophone(seconds: 0.5)
        dictating.start()
        harness.feedMicrophone(seconds: 0.5)
        harness.send(.dictationStop(id: "d2", dictationId: Self.id))
        for _ in 0..<20 where dictating.stopped.isEmpty {
            harness.feedMicrophone(seconds: 0.1, amplitude: 0)
            harness.engine.dictationTickNow()
        }
        #expect(dictating.stopped.first?.reason == .stop)
        harness.engine.stop()
    }

    // MARK: Core goes away

    @Test func coreGoneCancelsTheDictationAndRemovesItsFile() throws {
        let harness = try EngineHarness()
        let dictating = Dictating(harness: harness)
        harness.start()
        harness.feedMicrophone(seconds: 0.5)
        dictating.start()
        harness.feedMicrophone(seconds: 0.3)
        #expect(FileManager.default.fileExists(atPath: dictating.path()))
        harness.engine.clientDisconnected()
        harness.settle()
        #expect(dictating.stopped.first?.reason == .cancel)
        #expect(!FileManager.default.fileExists(atPath: dictating.path()))
        #expect(dictating.listens.last?.state == .ended)
        // The microphone goes on for the spool.
        #expect(harness.engine.state.microphoneRunId != nil)
        harness.engine.stop()
    }

    // MARK: Progress

    @Test func eachTickSaysTheSamplesTheLevelAndSpeech() throws {
        let harness = try EngineHarness()
        let dictating = Dictating(harness: harness)
        harness.start()
        harness.feedMicrophone(seconds: 1, amplitude: 0.001)
        dictating.start()
        harness.engine.dictationTickNow()
        harness.feedMicrophone(seconds: 0.1, amplitude: 0.001)
        harness.engine.dictationTickNow()
        harness.feedMicrophone(seconds: 0.1, amplitude: 0.3)
        harness.engine.dictationTickNow()
        harness.engine.dictationTickNow()
        let progress = dictating.progress
        #expect(progress.count == 4)
        #expect(progress.allSatisfy { $0.dictationId == Self.id })
        #expect(progress[0].samples >= 8_000)
        #expect(progress[1].samples > progress[0].samples)
        #expect(!progress[1].speech && progress[1].level < 0.01)
        // White noise of RMS 0.17 keeps about 0.1 once resampled to 16 kHz (half its band goes).
        #expect(progress[2].speech && progress[2].level > 0.05, "\(progress)")
        // Nothing new: the same count, no level.
        #expect(progress[3].samples == progress[2].samples && progress[3].level == 0)
        harness.engine.stop()
    }

    @Test func progressComesEvery100MsOnItsOwn() throws {
        let harness = try EngineHarness { $0.timers = true }
        let dictating = Dictating(harness: harness)
        harness.start()
        dictating.start()
        Thread.sleep(forTimeInterval: 1.05)
        harness.send(.dictationCancel(id: "c", dictationId: Self.id))
        // About ten; a busy Mac may delay a few.
        #expect((5...12).contains(dictating.progress.count), "\(dictating.progress.count) progress events in 1 s")
        harness.engine.stop()
    }
}
