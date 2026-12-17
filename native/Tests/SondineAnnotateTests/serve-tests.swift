import Foundation
@testable import sondine_annotate
import SondineAnnotate
import Testing

/// `serve`'s exclusions (ADR 065, amended 2026-12-16): each capture starts its stream cold and
/// reads them then, so a private zone added during a call counts from the next capture.
@MainActor
struct ServeExclusionTests {
    private func config(_ ids: [String]) -> Data {
        let list = ids.map { "\"\($0)\"" }.joined(separator: ",")
        return Data(#"{"type":"config","folder":"\#(NSTemporaryDirectory())sondine-serve-test","excludedBundleIds":[\#(list)],"shortcut":null,"drawKey":null}"#.utf8)
    }

    @Test func aZoneAddedDuringTheCallReachesTheNextCapture() {
        let controller = ServeController(demo: false)
        controller.receive(config(["com.example.first"]))
        #expect(controller.exclusions.bundleIds == ["com.example.first"])
        controller.receive(config(["com.example.first", "org.example.Bank"]))
        #expect(controller.exclusions.bundleIds == ["com.example.first", "org.example.Bank"])
        #expect(controller.exclusions.excludes("app.sondine.annotate"))
    }
}
