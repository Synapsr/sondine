import AppKit
import SondineDictation

// sondine-dictation: the dictation key, the paste, the sounds and the capsule
// (ADR 056).
//
// Main starts it while « Dicter avec Sondine » is on, writes its `config`
// and then what the capsule shows and the text to deliver on stdin
// (packages/protocol/src/dictation-messages.ts); it writes when a dictation
// starts, stops or is cancelled, and how its text went, on stdout. It has no
// model, no audio and no database, keeps nothing, and exits when stdin
// closes, so it never outlives main.

// A closed stdout is handled where it is written.
signal(SIGPIPE, SIG_IGN)

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let controller = DictationController()
readLines(
    from: .standardInput,
    maxLength: DictationLimits.lineMax,
    onLine: { line in DispatchQueue.main.async { MainActor.assumeIsolated { controller.receive(line) } } },
    onTooLong: { warn("line-too-long") },
    onEnd: { DispatchQueue.main.async { MainActor.assumeIsolated { controller.end() } } }
)
controller.begin()
app.run()
