import Foundation
@testable import SondineAec
import Testing

/// The canceller over whole arrays, frame by frame.
struct EchoCancellerHandle {
    let canceller: EchoCanceller
    init() throws { canceller = try EchoCanceller() }
    func run(far: [Int16], near: [Int16]) throws -> [Int16] {
        let n = EchoCanceller.frameSamples
        var out = [Int16](repeating: 0, count: near.count / n * n)
        for start in stride(from: 0, to: out.count, by: n) {
            try far.withUnsafeBufferPointer { f in
                try near.withUnsafeBufferPointer { m in
                    try out.withUnsafeMutableBufferPointer { o in
                        try canceller.process(far: f.baseAddress! + start, near: m.baseAddress! + start, out: o.baseAddress! + start)
                    }
                }
            }
        }
        return out
    }
}

@Suite struct CancellerTests {
    // A call on the speakers: the far voice at a call app's level, its leak
    // 29 dB under it through a room, the user's voice and hiss on a quiet
    // built-in microphone (ADR 054's measures).
    private let seconds = 30.0
    private var count: Int { Int(seconds * Double(rate)) }

    /// The first 8 s let the filter converge; only what follows is judged.
    private func judged(_ frame: Int) -> Bool { frame >= 800 }

    @Test func takesTheFarVoiceOutOfTheMicrophone() throws {
        let far = voice(seed: 1, seconds: seconds, pitch: 140, level: 0.25)
        let leak = room(far, gainDb: -29)
        let near = add(leak, hiss(count: count, dbfs: -66))
        let out = try cancel(far: pcm(far), near: pcm(near))
        let farFrames = loudFrames(far, over: -40)
        let before = power(pcm(near), frames: { judged($0) && farFrames.contains($0) })
        let after = power(out, frames: { judged($0) && farFrames.contains($0) })
        // From the leak alone to the hiss, near enough.
        #expect(db(after / before) < -15)
    }

    @Test func leavesTheUserAloneAsTheyAre() throws {
        let user = voice(seed: 2, seconds: seconds, pitch: 210, level: 0.01)
        let near = add(user, hiss(count: count, dbfs: -66))
        let out = try cancel(far: [Int16](repeating: 0, count: count), near: pcm(near))
        let frames = loudFrames(user, over: -60)
        let change = db(power(out, frames: { judged($0) && frames.contains($0) }) / power(pcm(near), frames: { judged($0) && frames.contains($0) }))
        #expect(abs(change) < 1)
    }

    @Test func keepsTheUserOverTheFarVoice() throws {
        // Turns of 4 s, the user's every other one overlapping the far voice by 1.5 s.
        let turn = 4 * rate
        let farOn: (Int) -> Bool = { ($0 / turn) % 2 == 0 }
        let userOn: (Int) -> Bool = { ($0 / turn) % 2 == 1 || ($0 % turn >= turn - 3 * rate / 2 && ($0 / turn) % 4 == 2) }
        let far = voice(seed: 3, seconds: seconds, pitch: 130, level: 0.25, active: farOn)
        let user = voice(seed: 4, seconds: seconds, pitch: 220, level: 0.012, active: userOn)
        let leak = room(far, gainDb: -29)
        let near = add(add(user, leak), hiss(count: count, dbfs: -66))
        let out = try cancel(far: pcm(far), near: pcm(near))
        // Where the user is 7 dB or more over the leak.
        let userFrames = loudFrames(user, over: -60).filter { frame in
            let range = frame * 160..<(frame + 1) * 160
            let u = range.reduce(0) { $0 + user[$1] * user[$1] }
            let l = range.reduce(0) { $0 + leak[$1] * leak[$1] }
            return judged(frame) && u > 5 * l
        }
        let kept = db(power(out, frames: { userFrames.contains($0) }) / power(pcm(user), frames: { userFrames.contains($0) }))
        #expect(userFrames.count > 300)
        #expect(kept > -3)
        // Over the far voice too: the double-talk frames lose under 6 dB, nearly all of them.
        let doubleTalk = userFrames.filter { farOn($0 * 160) }
        let outPowers = framePowers(out)
        let userPowers = framePowers(pcm(user))
        let damaged = doubleTalk.filter { outPowers[$0] < userPowers[$0] / 4 }
        #expect(doubleTalk.count > 50)
        #expect(Double(damaged.count) / Double(doubleTalk.count) < 0.3)
    }
}
