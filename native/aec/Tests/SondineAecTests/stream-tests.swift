import Foundation
@testable import SondineAec
import Testing

@Suite struct StreamTests {
    private func frames(_ count: Int) -> Data {
        var data = Data()
        for frame in 0..<count {
            let samples = (0..<(EchoCanceller.frameSamples * 2)).map { Int16(truncatingIfNeeded: (frame * 37 + $0 * 11) % 2000 - 1000) }
            samples.withUnsafeBytes { data.append(contentsOf: $0) }
        }
        return data
    }

    /// Frames split anywhere across reads come out whole, one output frame each.
    @Test func framesSurviveAnyReadSize() throws {
        let input = frames(25)
        for step in [1, 7, 640, 641, 5000] {
            var at = 0
            var output = Data()
            let summary = try cancelStream(
                canceller: try EchoCanceller(),
                read: { _ in
                    let end = min(at + step, input.count)
                    defer { at = end }
                    return input.subdata(in: at..<end)
                },
                write: { output.append($0) },
                clock: { 0 }
            )
            #expect(summary == StreamSummary(frames: 25, audioMs: 250, cpuMs: 0))
            #expect(output.count == 25 * Stream.outputFrameBytes)
        }
    }

    @Test func aTrailingPartialFrameIsAnError() throws {
        var sent = false
        #expect(throws: StreamError.partialFrame(3)) {
            try cancelStream(
                canceller: try EchoCanceller(),
                read: { _ in
                    if sent { return Data() }
                    sent = true
                    return self.frames(2) + Data([1, 2, 3])
                },
                write: { _ in }
            )
        }
    }

    /// The tool end to end: frames in on stdin, as many out on stdout, the summary on stderr.
    @Test func theToolCancelsAStream() throws {
        let tool = Bundle(for: Marker.self).bundleURL.deletingLastPathComponent().appendingPathComponent("sondine-aec")
        let version = try run(tool, ["version"], input: Data())
        #expect(String(decoding: version.out, as: UTF8.self).contains("\"tool\":\"sondine-aec\""))
        let result = try run(tool, ["cancel"], input: frames(50))
        #expect(result.status == 0)
        #expect(result.out.count == 50 * Stream.outputFrameBytes)
        let summary = try JSONDecoder().decode(StreamSummary.self, from: result.err)
        #expect(summary.frames == 50 && summary.audioMs == 500)
        #expect(try run(tool, ["cancel", "--filter-ms", "0"], input: Data()).status != 0)
    }

    private func run(_ tool: URL, _ arguments: [String], input: Data) throws -> (status: Int32, out: Data, err: Data) {
        let process = Process()
        process.executableURL = tool
        process.arguments = arguments
        let stdin = Pipe(), stdout = Pipe(), stderr = Pipe()
        process.standardInput = stdin
        process.standardOutput = stdout
        process.standardError = stderr
        try process.run()
        let writer = Thread { stdin.fileHandleForWriting.write(input); try? stdin.fileHandleForWriting.close() }
        writer.start()
        let out = stdout.fileHandleForReading.readDataToEndOfFile()
        let err = stderr.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        return (process.terminationStatus, out, err)
    }
}

private final class Marker {}
