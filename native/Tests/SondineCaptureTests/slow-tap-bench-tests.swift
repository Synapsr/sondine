import Foundation
import Testing
@testable import SondineCapture

/// ADR 056's known limit (amended 2026-12-25): a tap built on the engine queue while a dictation
/// starts or stops. The queue is serial, so a dictation's request waits for the call under way,
/// whatever its priority. Opt-in (`SONDINE_BENCH_TAP=1`); `SONDINE_BENCH_TAP_SECONDS` (2.5) and
/// `SONDINE_BENCH_TAP_TRIALS` (10). Prints how long a `dictation.start` and a `dictation.stop`
/// waited for their ack, the tap's rebuild begun 50 ms before each.
@Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["SONDINE_BENCH_TAP"] == "1"))
struct SlowTapBench {
    private static let path = "run/dictation"

    @Test func aDictationWaitsBehindASlowTap() throws {
        let env = ProcessInfo.processInfo.environment
        let seconds = Double(env["SONDINE_BENCH_TAP_SECONDS"] ?? "") ?? 2.5
        let trials = Int(env["SONDINE_BENCH_TAP_TRIALS"] ?? "") ?? 10
        let harness = try EngineHarness()
        _ = harness.hal.addProcess(pid: getpid(), bundleID: "app.sondine.audio")
        _ = harness.hal.addProcess(pid: 4_120, bundleID: "app.sondine.desktop")
        harness.start()
        harness.feedSystem(seconds: 0.5, amplitude: 0.01)
        harness.feedMicrophone(seconds: 0.6, amplitude: 0.01)
        // Each exclusion change rebuilds the tap (its in-place update fails), and the build is slow.
        harness.hal.fail("updateProcessTap")
        harness.hal.delay("createProcessTap", by: seconds)
        let directory = harness.directory.url.appending(path: Self.path, directoryHint: .isDirectory)
        var request = 0
        var excluded = false
        func rebuild() {
            excluded.toggle()
            request += 1
            harness.engine.handle(.excludePids(id: "x\(request)", pids: excluded ? [4_120] : []))
            Thread.sleep(forTimeInterval: 0.05)
        }
        func waitAck(_ id: String) -> Double {
            let start = DispatchTime.now().uptimeNanoseconds
            while harness.recorder.acks(id) == 0 && harness.recorder.errors.allSatisfy({ $0.replyTo != id }) {
                Thread.sleep(forTimeInterval: 0.001)
            }
            return Double(DispatchTime.now().uptimeNanoseconds - start) / 1e6
        }
        var starts: [Double] = []
        var stops: [Double] = []
        for trial in 0..<trials {
            let id = UUID().uuidString.lowercased()
            let file = directory.appending(path: "\(id).pcm").path(percentEncoded: false)
            rebuild()
            harness.engine.handle(.dictationStart(id: "s\(trial)", dictationId: id, path: file))
            starts.append(waitAck("s\(trial)"))
            harness.engine.sync()
            rebuild()
            harness.engine.handle(.dictationStop(id: "t\(trial)", dictationId: id))
            stops.append(waitAck("t\(trial)"))
            harness.engine.handle(.dictationCancel(id: "c\(trial)", dictationId: id))
            harness.engine.sync()
        }
        let say = { (values: [Double]) in
            let sorted = values.sorted()
            return String(format: "median %.0f ms, worst %.0f ms", sorted[sorted.count / 2], sorted.last ?? 0)
        }
        print("slow-tap \(seconds) s, \(trials) trials: start->ack \(say(starts)); stop->ack \(say(stops))")
        #expect(starts.count == trials)
        harness.engine.stop()
    }
}
