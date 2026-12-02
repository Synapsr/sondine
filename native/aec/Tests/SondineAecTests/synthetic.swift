import Foundation

// Signals made by the test, never recorded: speech-like bursts (a voiced tone
// with harmonics, then noise) under syllable envelopes with pauses, a room
// between the speakers and the microphone, and the microphone's hiss.

let rate = 16_000

/// A small deterministic generator (xorshift).
struct Noise {
    private var state: UInt64
    init(seed: UInt64) { state = seed | 1 }
    mutating func next() -> Double {
        state ^= state << 13
        state ^= state >> 7
        state ^= state << 17
        return Double(state % 2_000_001) / 1_000_000 - 1
    }
}

/// A voice: syllables of 80 to 300 ms, pauses between, `level` its peak amplitude (full scale 1).
func voice(seed: UInt64, seconds: Double, pitch: Double, level: Double, active: (Int) -> Bool = { _ in true }) -> [Double] {
    var noise = Noise(seed: seed)
    let count = Int(seconds * Double(rate))
    var out = [Double](repeating: 0, count: count)
    var at = 0
    var phase = 0.0
    var low = 0.0
    while at < count {
        let length = Int((0.08 + 0.22 * (noise.next() + 1) / 2) * Double(rate))
        let gain = level * (0.6 + 0.4 * (noise.next() + 1) / 2)
        for i in 0..<length where at + i < count {
            guard active(at + i) else { continue }
            let shape = pow(sin(Double.pi * Double(i) / Double(length)), 2)
            phase += 2 * Double.pi * pitch / Double(rate)
            low += 0.3 * (noise.next() - low)
            let tone = sin(phase) + 0.5 * sin(2 * phase) + 0.25 * sin(3 * phase)
            out[at + i] = gain * shape * (0.7 * tone + 0.9 * low)
        }
        at += length + Int((0.03 + 0.15 * (noise.next() + 1) / 2) * Double(rate))
    }
    return out
}

/// What the microphone hears of the speakers: 15 ms of path, then 250 ms of decaying reflections, `gainDb` under the source.
func room(_ far: [Double], gainDb: Double, seed: UInt64 = 7) -> [Double] {
    var noise = Noise(seed: seed)
    let delay = 15 * rate / 1000
    let tail = 250 * rate / 1000
    // The direct path, then a reflection every 2 ms, dying away.
    var taps: [(lag: Int, gain: Double)] = [(delay, 1)]
    for k in stride(from: 32, to: tail, by: 32) {
        taps.append((delay + k, 0.5 * noise.next() * exp(-6.9 * Double(k) / Double(tail))))
    }
    let gain = pow(10, gainDb / 20)
    var out = [Double](repeating: 0, count: far.count)
    for (lag, h) in taps {
        for i in 0..<(far.count - lag) where far[i] != 0 { out[i + lag] += far[i] * h * gain }
    }
    return out
}

func hiss(count: Int, dbfs: Double, seed: UInt64 = 11) -> [Double] {
    var noise = Noise(seed: seed)
    let level = pow(10, dbfs / 20) * sqrt(3)
    return (0..<count).map { _ in noise.next() * level }
}

func pcm(_ signal: [Double]) -> [Int16] {
    signal.map { Int16(max(-32768, min(32767, ($0 * 32767).rounded()))) }
}

func add(_ a: [Double], _ b: [Double]) -> [Double] { zip(a, b).map { $0 + $1 } }

/// Mean power (full scale 1) of each 10 ms frame.
func framePowers(_ signal: [Int16]) -> [Double] {
    (0..<(signal.count / 160)).map { frame in
        var energy = 0.0
        for i in frame * 160..<(frame + 1) * 160 {
            let value = Double(signal[i]) / 32768
            energy += value * value
        }
        return energy / 160
    }
}

/// Mean power (full scale 1) of `signal` over the 10 ms frames `keep` selects.
func power(_ signal: [Int16], frames keep: (Int) -> Bool) -> Double {
    let powers = framePowers(signal)
    let kept = powers.indices.filter(keep)
    return kept.reduce(0) { $0 + powers[$1] } / Double(max(kept.count, 1))
}

func db(_ ratio: Double) -> Double { 10 * log10(ratio) }

/// Frames where `signal` is above `dbfs`.
func loudFrames(_ signal: [Double], over dbfs: Double) -> Set<Int> {
    var frames = Set<Int>()
    for frame in 0..<(signal.count / 160) {
        let energy = signal[frame * 160..<(frame + 1) * 160].reduce(0) { $0 + $1 * $1 } / 160
        if 10 * log10(energy + 1e-20) > dbfs { frames.insert(frame) }
    }
    return frames
}

/// Runs the canceller over whole frames.
func cancel(far: [Int16], near: [Int16]) throws -> [Int16] {
    let canceller = try EchoCancellerHandle()
    return try canceller.run(far: far, near: near)
}
