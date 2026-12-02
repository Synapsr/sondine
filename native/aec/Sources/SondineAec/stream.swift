import Foundation

// The tool's stream (ADR 055): core writes frames on stdin, each 160 samples
// of the far end (the call's tap) then 160 of the microphone, PCM16
// little-endian; the tool writes 160 samples of the cancelled microphone per
// frame on stdout. Audio never travels as JSON: only the final summary on
// stderr is.

public enum Stream {
    /// Bytes of one input frame: far then near.
    public static let inputFrameBytes = EchoCanceller.frameSamples * 2 * 2
    public static let outputFrameBytes = EchoCanceller.frameSamples * 2
}

public struct StreamSummary: Codable, Equatable, Sendable {
    public let frames: Int
    public let audioMs: Int
    public let cpuMs: Int
}

/// Cancels every whole frame `read` gives until it returns empty, writing each output frame;
/// a trailing partial frame is an error.
public func cancelStream(
    canceller: EchoCanceller,
    read: (Int) throws -> Data,
    write: (Data) throws -> Void,
    clock: () -> UInt64 = { clock_gettime_nsec_np(CLOCK_PROCESS_CPUTIME_ID) }
) throws -> StreamSummary {
    let n = EchoCanceller.frameSamples
    var pending = Data()
    var frames = 0
    let started = clock()
    var far = [Int16](repeating: 0, count: n)
    var near = [Int16](repeating: 0, count: n)
    var out = [Int16](repeating: 0, count: n)
    // About 1 s of frames per write.
    var batch = Data(capacity: Stream.outputFrameBytes * 100)
    while true {
        let chunk = try read(Stream.inputFrameBytes * 100)
        if chunk.isEmpty { break }
        pending.append(chunk)
        var offset = pending.startIndex
        while pending.endIndex - offset >= Stream.inputFrameBytes {
            pending.withUnsafeBytes { raw in
                let base = raw.baseAddress!.advanced(by: offset - pending.startIndex)
                far.withUnsafeMutableBytes { $0.copyMemory(from: UnsafeRawBufferPointer(start: base, count: n * 2)) }
                near.withUnsafeMutableBytes { $0.copyMemory(from: UnsafeRawBufferPointer(start: base.advanced(by: n * 2), count: n * 2)) }
            }
            try far.withUnsafeBufferPointer { f in
                try near.withUnsafeBufferPointer { m in
                    try out.withUnsafeMutableBufferPointer { o in
                        try canceller.process(far: f.baseAddress!, near: m.baseAddress!, out: o.baseAddress!)
                    }
                }
            }
            out.withUnsafeBytes { batch.append(contentsOf: $0) }
            frames += 1
            offset += Stream.inputFrameBytes
            if batch.count >= Stream.outputFrameBytes * 100 {
                try write(batch)
                batch.removeAll(keepingCapacity: true)
            }
        }
        pending = Data(pending[offset...])
    }
    if !batch.isEmpty { try write(batch) }
    if !pending.isEmpty { throw StreamError.partialFrame(pending.count) }
    let cpuMs = Int((clock() - started) / 1_000_000)
    return StreamSummary(frames: frames, audioMs: frames * 10, cpuMs: cpuMs)
}

public enum StreamError: Error, Equatable {
    case partialFrame(Int)
}
