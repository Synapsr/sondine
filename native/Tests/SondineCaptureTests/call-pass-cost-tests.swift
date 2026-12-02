import Foundation
import SondineKit
import Testing
@testable import SondineCapture

/// The cost of one call pass (`updateCalls`: calls, listeners, call-follow) on a busy Mac, the
/// always-on path's share of ADR 061: 100 audio processes in 34 apps, a third playing, a tenth
/// listening, one Discord call. The apps that listen do not play, so the calls are the same under
/// the rule before ADR 061 and after: the difference is the rule's own. It runs on every process
/// catalog change.
@Suite struct CallPassCostTests {
    @Test func aCallPassOnABusyMacStaysUnderAMillisecond() throws {
        var rows: [Int32: FixtureIntrospection.Row] = [:]
        for index in 0..<100 {
            let app = index < 4 ? AppBundle(bundleId: "com.hnc.Discord", name: "Discord")
                : index % 10 == 0 ? AppBundle(bundleId: "com.example.listener\(index)", name: "Listener \(index)")
                : AppBundle(bundleId: "com.example.app\(index % 25)", name: "App \(index % 25)")
            rows[Int32(7_000 + index)] = .init(app: app)
        }
        let harness = try EngineHarness(introspection: FixtureIntrospection(rows: rows))
        harness.start()
        for index in 0..<100 {
            let process = harness.hal.addProcess(pid: Int32(7_000 + index), bundleID: rows[Int32(7_000 + index)]?.app?.bundleId)
            let input = index % 10 == 0, output = index % 3 == 0 && (!input || index < 4)
            harness.hal.setProcessIO(process, input: input, output: output,
                                     inputDevices: input ? ["BuiltInMicrophoneDevice"] : [],
                                     outputDevices: output ? ["BuiltInSpeakerDevice"] : [])
        }
        harness.settle()
        let calls = harness.recorder.all.compactMap { event -> CallEvent? in if case .call(let call) = event { call } else { nil } }
        #expect(calls.map(\.bundleId) == ["com.hnc.Discord"])
        let passes = 2_000
        var samples: [Double] = []
        for _ in 0..<5 {
            let start = DispatchTime.now().uptimeNanoseconds
            harness.engine.queue.sync { for _ in 0..<passes { harness.engine.updateCalls() } }
            samples.append(Double(DispatchTime.now().uptimeNanoseconds - start) / Double(passes) / 1_000)
        }
        let median = samples.sorted()[samples.count / 2]
        print("call-pass-cost: median \(String(format: "%.1f", median)) µs per pass (100 processes; runs \(samples.map { String(format: "%.1f", $0) }))")
        #expect(median < 1_000)
    }
}
