import AppKit
import AVFoundation

/// The start, stop and cancel sounds (ADR 056): macOS's own « Tink », « Pop »
/// and « Funk », decoded once and played through an output engine of the
/// helper's own. `NSSound` started the output device at each sound: 91 ms
/// (median, 170 ms p90) before its first sample, with the main thread, and
/// so the key's tap and the capsule, blocked meanwhile.
///
/// The engine runs only around a press: `warm` starts it, off the main
/// thread, as one key alone goes down, so the device is awake when the
/// 300 ms are reached and the start sound is out within one buffer. It stays
/// open while the press is held or the dictation records, so the stop sound
/// is as quick, and `rest` closes it `keepWarm` after the gesture came back
/// to rest. At rest the output is closed: no audio thread, no timer. Only
/// the output is touched, never the microphone.
final class FeedbackSounds: @unchecked Sendable {
    enum Sound: String, CaseIterable {
        case start = "Tink"
        case stop = "Pop"
        case cancel = "Funk"
    }

    /// How long the output stays open after the last sound or press.
    static let keepWarm: TimeInterval = 3
    /// A sound taken back fades over this, in `fadeSteps`, never cut (a click).
    static let fadeLength: TimeInterval = 0.03
    static let fadeSteps = 10

    // Everything below is touched on `queue` only.
    private let queue = DispatchQueue(label: "sondine-dictation.sounds", qos: .userInteractive)
    private let engine = AVAudioEngine()
    private var voices: [Sound: (player: AVAudioPlayerNode, buffer: AVAudioPCMBuffer)] = [:]
    private var loaded = false
    private var cooling: DispatchWorkItem?
    /// Bumped by each sound played: a fade of an earlier one stops there.
    private var generation = 0

    /// Opens the output ahead of a sound that may come.
    func warm() {
        queue.async { [self] in
            cooling?.cancel()
            cooling = nil
            _ = start()
        }
    }

    /// Nothing more is coming soon: the output closes `keepWarm` from now.
    func rest() {
        queue.async { [self] in scheduleCooling() }
    }

    func play(_ sound: Sound) {
        queue.async { [self] in
            cooling?.cancel()
            cooling = nil
            guard start(), let voice = voices[sound] else {
                // No engine (no output device, a file macOS moved): the old way.
                DispatchQueue.main.async { NSSound(named: NSSound.Name(sound.rawValue))?.play() }
                return
            }
            generation += 1
            voice.player.stop()
            voice.player.volume = 1
            voice.player.scheduleBuffer(voice.buffer, at: nil)
            voice.player.play()
        }
    }

    /// Takes a sound back (Fn's early start sound, the press spoiled): its
    /// volume falls to nothing over `fadeLength`, then it stops. A sound
    /// played meanwhile (a double tap's) is left alone.
    func fade(_ sound: Sound) {
        queue.async { [self] in
            guard let voice = voices[sound], voice.player.isPlaying else { return }
            let fading = generation
            for step in 1...Self.fadeSteps {
                let at = Self.fadeLength * Double(step) / Double(Self.fadeSteps)
                queue.asyncAfter(deadline: .now() + at) { [self] in
                    guard generation == fading, let voice = voices[sound] else { return }
                    voice.player.volume = Float(Self.fadeSteps - step) / Float(Self.fadeSteps)
                    if step == Self.fadeSteps {
                        voice.player.stop()
                        voice.player.volume = 1
                    }
                }
            }
        }
    }

    /// Main is gone.
    func close() {
        queue.sync { [self] in
            cooling?.cancel()
            cooling = nil
            engine.stop()
        }
    }

    private func start() -> Bool {
        load()
        guard !voices.isEmpty else { return false }
        if engine.isRunning { return true }
        do {
            try engine.start()
            return true
        } catch {
            warn("sounds-unavailable")
            return false
        }
    }

    private func load() {
        guard !loaded else { return }
        loaded = true
        for sound in Sound.allCases {
            let url = URL(fileURLWithPath: "/System/Library/Sounds/\(sound.rawValue).aiff")
            guard
                let file = try? AVAudioFile(forReading: url),
                let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)),
                (try? file.read(into: buffer)) != nil
            else { continue }
            let player = AVAudioPlayerNode()
            engine.attach(player)
            engine.connect(player, to: engine.mainMixerNode, format: buffer.format)
            voices[sound] = (player, buffer)
        }
        if voices.count != Sound.allCases.count { warn("sounds-missing") }
        engine.prepare()
    }

    private func scheduleCooling() {
        cooling?.cancel()
        let item = DispatchWorkItem { [self] in
            cooling = nil
            engine.stop()
        }
        cooling = item
        queue.asyncAfter(deadline: .now() + Self.keepWarm, execute: item)
    }
}
