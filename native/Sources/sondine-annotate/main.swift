import Darwin
import Foundation
import SondineAnnotate

// sondine-annotate: the film of an annotation (ADR 065), ported from Hex's Annotate (MIT).
//
// `probe` says whether this process may film the screen (a fresh process, as Hex asks, since
// macOS keeps an older answer in a running one); `request` asks macOS for Screen Recording;
// `film` films one capture of the display under the pointer into a folder, for the measures;
// `screenshot` times one `SCScreenshotManager` still; `lab` is the gesture whole on a fake call:
// ⌃⌥⌘A, the draw key, a heard phrase, the ink and its shapes, into the lab's folder; `serve` is the helper main runs during a recorded
// call, on the JSON-lines wire of packages/protocol (annotate-messages.ts). No microphone, no
// model, no network.

signal(SIGPIPE, SIG_IGN)
// Every file it writes is the user's alone (Hex's 0600 and 0700).
umask(0o077)

let usage = """
usage: sondine-annotate serve [--demo [--demo-plan key,stroke,...] [--demo-every <s>]]
       sondine-annotate probe
       sondine-annotate request
       sondine-annotate film --out <folder> [--seconds <s>] [--trigger-every <s>] [--quiet-ms <ms>]
                             [--exclude <bundle-id,...>]
       sondine-annotate screenshot [--times <n>]
       sondine-annotate lab --folder <folder> [--quiet-ms <ms>] [--draw-key <key>]
       sondine-annotate lab-demo --folder <folder> [--shot <png>]
       sondine-annotate keyframes --folder <film folder> --record <annotation-NNN.json> [--transcript <json>]
       sondine-annotate zoom --folder <film folder> --record <annotation-NNN.json> --at <moment|mark id>
                             [--span <s>] [--frames <n>] [--transcript <json>] --out <png>
"""

func emit(_ object: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]),
       let line = String(data: data, encoding: .utf8) {
        print(line)
        fflush(stdout)
    }
}

func fail(_ message: String, code: Int32 = 1) -> Never {
    FileHandle.standardError.write(Data("sondine-annotate: \(message)\n".utf8))
    exit(code)
}

let command = CommandLine.arguments.dropFirst().first ?? ""
let arguments = Array(CommandLine.arguments.dropFirst(2))

func option(_ name: String, in arguments: [String] = arguments) -> String? {
    guard let index = arguments.firstIndex(of: name), index + 1 < arguments.count else { return nil }
    return arguments[index + 1]
}

switch command {
case "serve":
    let plan = (option("--demo-plan") ?? "").split(separator: ",").map(String.init)
    let every = option("--demo-every").flatMap(Double.init) ?? 20
    MainActor.assumeIsolated { runServe(demo: arguments.contains("--demo"), demoPlan: plan, demoEvery: every) }
case "probe":
    Task {
        emit(["screen": await ScreenAccess.probe().rawValue])
        exit(0)
    }
    dispatchMain()
case "request":
    emit(["screen": ScreenAccess.request().rawValue])
case "film":
    guard let out = option("--out") else { fail("film needs --out", code: 64) }
    let seconds = option("--seconds").flatMap(Double.init) ?? 10
    let triggerEvery = option("--trigger-every").flatMap(Double.init)
    let quietMs = option("--quiet-ms").flatMap(UInt64.init) ?? FilmSchedule.quietMs
    let excluded = Set((option("--exclude") ?? "").split(separator: ",").map(String.init))
    runFilm(folder: URL(filePath: out), seconds: seconds, triggerEvery: triggerEvery, quietMs: quietMs, excluded: excluded)
case "screenshot":
    let times = option("--times").flatMap(Int.init) ?? 5
    Task {
        emit(["screenshotMs": await timeScreenshots(times)])
        exit(0)
    }
    dispatchMain()
case "lab":
    guard let folder = option("--folder") else { fail("lab needs --folder", code: 64) }
    let quietMs = option("--quiet-ms").flatMap(UInt64.init) ?? FilmSchedule.quietMs
    var drawKey: DrawKey? = .standard
    if let wire = option("--draw-key") {
        guard wire == "none" || DrawKey(wire: wire) != nil else { fail("--draw-key: control, shift, right-option, control+option, fn, none…", code: 64) }
        drawKey = DrawKey(wire: wire)
    }
    MainActor.assumeIsolated { runLab(folder: URL(filePath: folder), quietMs: quietMs, drawKey: drawKey) }
case "lab-demo":
    guard let folder = option("--folder") else { fail("lab-demo needs --folder", code: 64) }
    let shot = option("--shot").map { URL(filePath: $0) }
    MainActor.assumeIsolated { runLabDemo(folder: URL(filePath: folder), shot: shot) }
case "keyframes":
    guard let folder = option("--folder"), let record = option("--record") else { fail("keyframes needs --folder and --record", code: 64) }
    runKeyframes(folder: URL(filePath: folder), recordName: record, transcriptPath: option("--transcript"))
case "zoom":
    guard let folder = option("--folder"), let record = option("--record"), let at = option("--at"), let out = option("--out") else {
        fail("zoom needs --folder, --record, --at and --out", code: 64)
    }
    runZoom(
        folder: URL(filePath: folder), recordName: record, at: at,
        spanSeconds: option("--span").flatMap(Double.init) ?? 2, count: option("--frames").flatMap(Int.init) ?? 12,
        out: URL(filePath: out), transcriptPath: option("--transcript")
    )
case "help", "--help", "-h":
    print(usage)
default:
    print(usage)
    exit(64)
}
