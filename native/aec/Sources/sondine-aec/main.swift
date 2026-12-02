import Foundation
import SondineAec

// sondine-aec version
// sondine-aec cancel [--filter-ms 250]
//
// Takes the far voice of a call out of its microphone (ADR 055). `cancel`
// reads frames on stdin (160 samples of the call's tap, then 160 of the
// microphone, PCM16 LE, 16 kHz) and writes 160 samples of the cancelled
// microphone per frame on stdout; at the end, one line of JSON on stderr
// (frames, audio and CPU time). No file, no network. It runs at background
// quality of service: one call, once, after it ended.

let toolVersion = "1"

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

let arguments = Array(CommandLine.arguments.dropFirst())
switch arguments.first {
case "version":
    let answer: [String: String] = ["tool": "sondine-aec", "version": toolVersion, "library": EchoCanceller.library]
    let data = try JSONSerialization.data(withJSONObject: answer, options: [.sortedKeys])
    FileHandle.standardOutput.write(data + Data("\n".utf8))
case "cancel":
    var filterMs = EchoCanceller.defaultFilterMs
    if let at = arguments.firstIndex(of: "--filter-ms") {
        guard at + 1 < arguments.count, let value = Int(arguments[at + 1]), (4...1000).contains(value) else {
            fail("--filter-ms takes 4 to 1000")
        }
        filterMs = value
    }
    pthread_set_qos_class_self_np(QOS_CLASS_BACKGROUND, 0)
    do {
        let canceller = try EchoCanceller(filterMs: filterMs)
        let input = FileHandle.standardInput
        let output = FileHandle.standardOutput
        let summary = try cancelStream(
            canceller: canceller,
            read: { try input.read(upToCount: $0) ?? Data() },
            write: { try output.write(contentsOf: $0) }
        )
        let line = try JSONEncoder().encode(summary)
        FileHandle.standardError.write(line + Data("\n".utf8))
    } catch {
        fail("sondine-aec: \(error)")
    }
default:
    fail("usage: sondine-aec version | sondine-aec cancel [--filter-ms N]")
}
