import Foundation

// The annotation's wire (packages/protocol/src/annotate-messages.ts, ADR 065): main sends
// `config`, `call`, `heard` and `words` lines on stdin; the helper sends `ready`, the key's fate,
// an annotation's start, a `words-request`, and the annotation finished or failed on stdout. Objects are strict, as on the TypeScript side: an unknown
// field, a missing one or a value out of bounds rejects the line. Times are microseconds on the
// continuous clock (`AnnotateTime` converts the helper's nanoseconds); a transcript's times are
// milliseconds from the request's `fromUs`.

public enum AnnotateLimits {
    /// Longest line either way, newline excluded: a transcript of an hour, escaped.
    public static let lineMax = 4 * 1024 * 1024
    /// Longest path or name the wire carries, in code points.
    public static let pathMax = 1024
    /// Apps left out of the film at once.
    public static let excludedMax = 512
    /// Words and segments a `words` answer carries at most.
    public static let wordsMax = 100_000
    /// Words a `heard` line carries at most.
    public static let heardMax = 2_000
    /// Longest word or segment text, in code points.
    public static let timedTextMax = 10_000
    /// The largest whole number both sides read exactly (`Number.MAX_SAFE_INTEGER`, zod's `int()`).
    public static let integerMax: UInt64 = 9_007_199_254_740_991
}

/// The wire's microseconds from the helper's nanoseconds: a start rounds down and an end up, so
/// the span on the wire always holds the annotation.
public enum AnnotateTime {
    public static func startUs(_ ns: UInt64) -> UInt64 { ns / 1_000 }
    public static func endUs(_ ns: UInt64) -> UInt64 { ns / 1_000 + (ns % 1_000 == 0 ? 0 : 1) }
}

public enum AnnotateMessageError: Error, Equatable {
    case notAnObject
    case unknownFields([String])
    case invalid(String)
}

/// A word or a segment: ms from the request's `fromUs`.
public struct AnnotateTimed: Equatable, Sendable {
    public let t0: UInt64
    public let t1: UInt64
    public let text: String

    public init(t0: UInt64, t1: UInt64, text: String) {
        self.t0 = t0
        self.t1 = t1
        self.text = text
    }
}

/// What was said over an annotation, speakers' names in the text.
public struct AnnotateTranscript: Equatable, Sendable {
    public let segments: [AnnotateTimed]
    public let words: [AnnotateTimed]
    /// Word times were spread over their segment (a transcript without word times).
    public let estimated: Bool

    public init(segments: [AnnotateTimed], words: [AnnotateTimed], estimated: Bool) {
        self.segments = segments
        self.words = words
        self.estimated = estimated
    }

    /// As the finish takes it: the times are already the annotation's (ms from its start).
    public var transcriptData: TranscriptData {
        TranscriptData(
            source: "sondine",
            text: segments.map(\.text).joined(separator: " "),
            segments: segments.map { TranscriptSegment(t0: $0.t0, t1: $0.t1, text: $0.text) },
            words: words.map { WordTiming(t0: $0.t0, t1: $0.t1, text: $0.text) },
            estimated: estimated
        )
    }
}

/// The annotation key as Raccourcis keeps it, by what it types (« Control+Alt+Mod+A »: Mod is
/// ⌘): its modifiers, and the character the key types, which the helper finds on the current
/// layout.
public struct AnnotateShortcut: Equatable, Sendable {
    public let control: Bool
    public let option: Bool
    public let shift: Bool
    public let command: Bool
    /// Lowercased: the key is found by what it types.
    public let character: Character

    /// ⌃⌥⌘A, the key by default and the lab's.
    public static let standard = AnnotateShortcut(control: true, option: true, shift: false, command: true, character: "a")

    public init(control: Bool, option: Bool, shift: Bool, command: Bool, character: Character) {
        self.control = control
        self.option = option
        self.shift = shift
        self.command = command
        self.character = Character(String(character).lowercased())
    }

    /// From the wire's text, as the TypeScript side checks it (`^((Control|Alt|Shift|Mod)\+)+[^+\s]$`,
    /// at most 64 code points); nil when it is not one.
    public init?(_ text: String) {
        guard (1...64).contains(text.unicodeScalars.count) else { return nil }
        var parts = text.components(separatedBy: "+")
        guard parts.count >= 2, let last = parts.popLast(), last.unicodeScalars.count == 1,
              let scalar = last.unicodeScalars.first, !CharacterSet.whitespacesAndNewlines.contains(scalar)
        else { return nil }
        var control = false, option = false, shift = false, command = false
        for part in parts {
            switch part {
            case "Control": control = true
            case "Alt": option = true
            case "Shift": shift = true
            case "Mod": command = true
            default: return nil
            }
        }
        self.init(control: control, option: option, shift: shift, command: command, character: Character(last))
    }
}

public enum AnnotateCommand: Equatable, Sendable {
    /// Where the film goes, the apps the film leaves out, the annotation key and the draw key
    /// (nil: none).
    case config(folder: String, excludedBundleIds: [String], shortcut: AnnotateShortcut?, drawKey: DrawKey?)
    /// The recorded call, by its episode; nil when none is.
    case call(episodeId: UInt64?)
    /// What the live model just read on the call's microphone, in time order, on the continuous
    /// clock: the helper looks for a pointing phrase.
    case heard(words: [PointingPhrase.Word])
    /// Answers a `words-request`.
    case words(request: UInt64, transcript: AnnotateTranscript)
    /// A call's annotation forgotten, by its start (µs on the continuous clock): all it holds of it
    /// goes.
    case forget(startUs: UInt64)

    public static func decode(line: Data) throws -> AnnotateCommand {
        let object = try Fields(try json(line))
        switch try object.string("type") {
        case "config":
            try object.only(["type", "folder", "excludedBundleIds", "shortcut", "drawKey"])
            let ids = try object.array("excludedBundleIds")
            guard ids.count <= AnnotateLimits.excludedMax else { throw AnnotateMessageError.invalid("excludedBundleIds") }
            return .config(
                folder: try object.text("folder", min: 1, max: AnnotateLimits.pathMax),
                excludedBundleIds: try ids.map { value in
                    guard let id = value as? String, isBundleId(id) else { throw AnnotateMessageError.invalid("excludedBundleIds") }
                    return id
                },
                shortcut: try object.nullable("shortcut") { fields in
                    guard let shortcut = AnnotateShortcut(try fields.string("shortcut")) else {
                        throw AnnotateMessageError.invalid("shortcut")
                    }
                    return shortcut
                },
                drawKey: try object.nullable("drawKey") { fields in
                    guard let key = DrawKey(wire: try fields.string("drawKey")) else { throw AnnotateMessageError.invalid("drawKey") }
                    return key
                }
            )
        case "call":
            try object.only(["type", "episodeId"])
            return .call(episodeId: try object.nullable("episodeId") { try $0.positive("episodeId") })
        case "forget":
            try object.only(["type", "startUs"])
            return .forget(startUs: try object.whole("startUs"))
        case "heard":
            try object.only(["type", "words"])
            let values = try object.array("words")
            guard values.count <= AnnotateLimits.heardMax else { throw AnnotateMessageError.invalid("words") }
            return .heard(words: try values.map { value in
                let item = try Fields(value)
                try item.only(["startUs", "endUs", "text"])
                return PointingPhrase.Word(
                    startUs: try item.whole("startUs"), endUs: try item.whole("endUs"),
                    text: try item.text("text", min: 0, max: AnnotateLimits.timedTextMax)
                )
            })
        case "words":
            try object.only(["type", "request", "transcript"])
            return .words(request: try object.positive("request"), transcript: try transcript(object.child("transcript")))
        default:
            throw AnnotateMessageError.invalid("type")
        }
    }

    private static func transcript(_ object: Fields) throws -> AnnotateTranscript {
        try object.only(["segments", "words", "estimated"])
        return AnnotateTranscript(
            segments: try timed(object, "segments"),
            words: try timed(object, "words"),
            estimated: try object.bool("estimated")
        )
    }

    private static func timed(_ object: Fields, _ key: String) throws -> [AnnotateTimed] {
        let values = try object.array(key)
        guard values.count <= AnnotateLimits.wordsMax else { throw AnnotateMessageError.invalid(key) }
        return try values.map { value in
            let item = try Fields(value)
            try item.only(["t0", "t1", "text"])
            return AnnotateTimed(
                t0: try item.whole("t0"),
                t1: try item.whole("t1"),
                text: try item.text("text", min: 0, max: AnnotateLimits.timedTextMax)
            )
        }
    }
}

public enum AnnotateKeyStatus: String, Sendable {
    case ok, taken, refused
}


public enum AnnotateFailure: String, Sendable {
    /// Screen Recording refused.
    case screen
    /// No room on the disk.
    case disk
    /// The film stopped.
    case film
    /// No keyframes were made.
    case finish
}

/// What a `trace` line says happened: events and times, never a word or an image.
public enum AnnotateTraceEvent: String, Sendable {
    case captureStart = "capture-start"
    case streamStart = "stream-start"
    case captureEnd = "capture-end"
    case piece
    case noFilm = "no-film"
    case phraseHeard = "phrase-heard"
    case captureDropped = "capture-dropped"
    case drawKey = "draw-key"
}

/// A trace's detail: a capture's trigger, why it ended, or why it has no film.
public enum AnnotateTraceDetail: String, Sendable {
    case key, stroke, phrase, quiet, end, screen, film
    case pressSeen = "press-seen"
    case inkStarted = "ink-started"
    case refusedClick = "refused-click"
    case refusedDrag = "refused-drag"
    case refusedScroll = "refused-scroll"
    case refusedTyping = "refused-typing"
    case postedKeystroke = "posted-keystroke"
    case refusedChord = "refused-chord"
    case tooShort = "too-short"
}

public enum AnnotateEvent: Equatable, Sendable {
    /// Running, waiting for its `config`; whether it may film the screen now.
    case ready(screen: ScreenAccess)
    /// After each `call` with an episode: the key's fate.
    case key(AnnotateKeyStatus)
    /// A capture began (the key, a stroke, a pointing phrase), filmed from `startUs`.
    case started(annotation: String, episodeId: UInt64, startUs: UInt64)
    /// What was said between two times, for the keyframes; answered by `words`.
    case wordsRequest(request: UInt64, annotation: String, episodeId: UInt64, fromUs: UInt64, toUs: UInt64)
    /// Its folder holds `annotation.json`, `frames/` and the sheet.
    case finished(annotation: String, episodeId: UInt64, startUs: UInt64, endUs: UInt64, final: Bool)
    case failed(AnnotateFailure, annotation: String?)
    /// Once the call ended: its last revision is coming, or none will.
    case lastRevision(coming: Bool)
    /// For the local diagnostics only.
    case trace(AnnotateTraceEvent, detail: AnnotateTraceDetail?, ms: UInt64?)

    /// One JSON line, newline included.
    public func encodedLine() -> Data {
        let object: [String: Any] = switch self {
        case let .ready(screen): ["type": "ready", "screen": screen.rawValue]
        case let .key(status): ["type": "key", "status": status.rawValue]
        case let .started(annotation, episodeId, startUs):
            ["type": "started", "annotation": annotation, "episodeId": NSNumber(value: episodeId), "startUs": NSNumber(value: startUs)]
        case let .wordsRequest(request, annotation, episodeId, fromUs, toUs):
            [
                "type": "words-request", "request": NSNumber(value: request), "annotation": annotation,
                "episodeId": NSNumber(value: episodeId), "fromUs": NSNumber(value: fromUs), "toUs": NSNumber(value: toUs),
            ]
        case let .finished(annotation, episodeId, startUs, endUs, final):
            [
                "type": "finished", "annotation": annotation, "episodeId": NSNumber(value: episodeId),
                "startUs": NSNumber(value: startUs), "endUs": NSNumber(value: endUs), "final": final,
            ]
        case let .failed(reason, annotation): ["type": "failed", "reason": reason.rawValue, "annotation": annotation ?? NSNull()]
        case let .lastRevision(coming): ["type": "last-revision", "coming": coming]
        case let .trace(event, detail, ms):
            ["type": "trace", "event": event.rawValue, "detail": detail?.rawValue ?? NSNull(), "ms": ms.map { NSNumber(value: $0) } ?? NSNull()]
        }
        // Only strings, numbers, booleans and null: serialization cannot fail.
        var line = (try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys, .withoutEscapingSlashes])) ?? Data()
        line.append(0x0A)
        return line
    }

    /// For the fixtures: main is the side that reads these.
    public static func decode(line: Data) throws -> AnnotateEvent {
        let object = try Fields(try json(line))
        switch try object.string("type") {
        case "ready":
            try object.only(["type", "screen"])
            return .ready(screen: try object.oneOf("screen", ScreenAccess.init(rawValue:)))
        case "key":
            try object.only(["type", "status"])
            return .key(try object.oneOf("status", AnnotateKeyStatus.init(rawValue:)))
        case "started":
            try object.only(["type", "annotation", "episodeId", "startUs"])
            return .started(
                annotation: try object.annotation("annotation"), episodeId: try object.positive("episodeId"),
                startUs: try object.whole("startUs")
            )
        case "words-request":
            try object.only(["type", "request", "annotation", "episodeId", "fromUs", "toUs"])
            return .wordsRequest(
                request: try object.positive("request"), annotation: try object.annotation("annotation"),
                episodeId: try object.positive("episodeId"), fromUs: try object.whole("fromUs"), toUs: try object.whole("toUs")
            )
        case "finished":
            try object.only(["type", "annotation", "episodeId", "startUs", "endUs", "final"])
            return .finished(
                annotation: try object.annotation("annotation"), episodeId: try object.positive("episodeId"),
                startUs: try object.whole("startUs"), endUs: try object.whole("endUs"), final: try object.bool("final")
            )
        case "trace":
            try object.only(["type", "event", "detail", "ms"])
            return .trace(
                try object.oneOf("event", AnnotateTraceEvent.init(rawValue:)),
                detail: try object.nullable("detail") { try $0.oneOf("detail", AnnotateTraceDetail.init(rawValue:)) },
                ms: try object.nullable("ms") { try $0.whole("ms") }
            )
        case "last-revision":
            try object.only(["type", "coming"])
            return .lastRevision(coming: try object.bool("coming"))
        case "failed":
            try object.only(["type", "reason", "annotation"])
            return .failed(
                try object.oneOf("reason", AnnotateFailure.init(rawValue:)),
                annotation: try object.nullable("annotation") { try $0.annotation("annotation") }
            )
        default:
            throw AnnotateMessageError.invalid("type")
        }
    }
}

/// An annotation's name as the wire takes it (`AnnotationName`): plain segments under the
/// config folder, no `.` or `..`, 1 to 1024 code points.
public func isAnnotationName(_ value: String) -> Bool {
    guard (1...AnnotateLimits.pathMax).contains(value.unicodeScalars.count),
          value.range(of: #"\A[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*\z"#, options: .regularExpression) != nil
    else { return false }
    return !value.split(separator: "/", omittingEmptySubsequences: false).contains { $0 == "." || $0 == ".." }
}

/// A bundle ID as the wire takes it (`BundleId`).
public func isBundleId(_ value: String) -> Bool {
    value.range(of: #"\A[A-Za-z0-9][A-Za-z0-9_.-]{0,254}\z"#, options: .regularExpression) != nil
}

private func json(_ line: Data) throws -> Any {
    guard line.count <= AnnotateLimits.lineMax else { throw AnnotateMessageError.invalid("line") }
    do {
        return try JSONSerialization.jsonObject(with: line)
    } catch {
        throw AnnotateMessageError.notAnObject
    }
}

/// A JSON object read field by field, every field required.
private struct Fields {
    let object: [String: Any]

    init(_ value: Any) throws {
        guard let object = value as? [String: Any] else { throw AnnotateMessageError.notAnObject }
        self.object = object
    }

    func only(_ keys: Set<String>) throws {
        let unknown = object.keys.filter { !keys.contains($0) }.sorted()
        guard unknown.isEmpty else { throw AnnotateMessageError.unknownFields(unknown) }
    }

    func value(_ key: String) throws -> Any {
        guard let value = object[key] else { throw AnnotateMessageError.invalid(key) }
        return value
    }

    func child(_ key: String) throws -> Fields {
        try Fields(value(key))
    }

    func string(_ key: String) throws -> String {
        guard let value = try value(key) as? String else { throw AnnotateMessageError.invalid(key) }
        return value
    }

    func oneOf<T>(_ key: String, _ make: (String) -> T?) throws -> T {
        guard let value = make(try string(key)) else { throw AnnotateMessageError.invalid(key) }
        return value
    }

    /// Length in code points, as zod counts it, so both sides agree on the bounds.
    func text(_ key: String, min: Int, max: Int) throws -> String {
        let value = try string(key)
        guard (min...max).contains(value.unicodeScalars.count) else { throw AnnotateMessageError.invalid(key) }
        return value
    }

    func annotation(_ key: String) throws -> String {
        let value = try string(key)
        guard isAnnotationName(value) else { throw AnnotateMessageError.invalid(key) }
        return value
    }

    /// A whole number from 0 to `AnnotateLimits.integerMax`, never a boolean.
    func whole(_ key: String) throws -> UInt64 {
        guard let number = try value(key) as? NSNumber,
              CFGetTypeID(number) != CFBooleanGetTypeID(),
              let value = Int64(exactly: number.doubleValue),
              value >= 0, UInt64(value) <= AnnotateLimits.integerMax
        else { throw AnnotateMessageError.invalid(key) }
        return UInt64(value)
    }

    /// A whole number from 1.
    func positive(_ key: String) throws -> UInt64 {
        let value = try whole(key)
        guard value >= 1 else { throw AnnotateMessageError.invalid(key) }
        return value
    }

    /// A JSON boolean, never a number.
    func bool(_ key: String) throws -> Bool {
        guard let number = try value(key) as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else {
            throw AnnotateMessageError.invalid(key)
        }
        return number.boolValue
    }

    func array(_ key: String) throws -> [Any] {
        guard let value = try value(key) as? [Any] else { throw AnnotateMessageError.invalid(key) }
        return value
    }

    /// A field that must be present, null or a value.
    func nullable<T>(_ key: String, _ read: (Fields) throws -> T) throws -> T? {
        if try value(key) is NSNull { return nil }
        return try read(self)
    }
}
