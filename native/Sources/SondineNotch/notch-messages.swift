import Foundation

// The notch's wire (packages/protocol/src/notch-messages.ts, ADR 025, ADR 036,
// ADR 053): main sends `show` and `flash` lines on stdin, the helper sends
// what the user clicked, dropped or pasted on stdout. Objects are strict, as
// on the TypeScript side: an unknown field, a missing one or a value out of
// bounds rejects the line.

public enum NotchLimits {
    public static let labelMax = 200
    public static let peopleMax = 4
    public static let monogramMax = 16
    public static let iconMax = 24 * 1024
    public static let callKeyMax = 64
    public static let cardActionsMax = 2
    public static let lineMax = 64 * 1024
    /** Most files one drop gives; the others are counted in `more`. */
    public static let dropFilesMax = 20
    public static let dropPathMax = 1024
    public static let dropLinkMax = 4096
}

public enum NotchMessageError: Error, Equatable {
    case notAnObject
    case unknownFields([String])
    case invalid(String)
}

/// A person the call may be with; a click opens her page in the app.
public struct NotchPerson: Equatable, Sendable {
    public let personId: Int
    public let label: String
    /// Her initial, beside the notch.
    public let monogram: String

    public init(personId: Int, label: String, monogram: String) {
        self.personId = personId
        self.label = label
        self.monogram = monogram
    }
}

/// The recording of the call going on, and its buttons.
public struct NotchEpisode: Equatable, Sendable {
    public let episodeId: Int
    public let open: String
    public let end: String
}

/// The call's annotation while it films or waits paused (ADR 065): Hex's capsule controls, in the island.
public struct NotchAnnotation: Equatable, Sendable {
    public enum State: String, Sendable {
        case filming, paused
    }

    public let state: State
    /// When it began, in ms since the epoch: the island counts the time from it.
    public let since: Int
    /// The pen is on: clicks go to the ink.
    public let pen: Bool
    /// « Annotation », said with the time for VoiceOver.
    public let title: String
    /// « En pause ».
    public let pause: String
    /// « Crayon », the pen's button for VoiceOver.
    public let penLabel: String
    /// « Supprimer l’annotation », ✕ for VoiceOver.
    public let discard: String
    /// « Supprimer ? », what ✕ becomes for a moment.
    public let confirm: String

    public var began: Date { Date(timeIntervalSince1970: Double(since) / 1_000) }
}

/// The call going on, with its switch.
public struct NotchCall: Equatable, Sendable {
    public let callId: String
    public let title: String
    public let detail: String
    /// The app's icon, a PNG.
    public let icon: Data?
    public let monogram: String
    public let on: Bool
    public let toggle: String
    /// It has just started: the island says it.
    public let announce: Bool
    public let episode: NotchEpisode?
    public let mute: String
    /// « Prévenez votre interlocuteur », while Sondine may record the call.
    public let consent: String?
    /// The annotation filming or paused, over the call.
    public let annotation: NotchAnnotation?
}

public struct NotchCardAction: Equatable, Sendable {
    public enum Kind: String, Sendable {
        case openEpisode = "open-episode"
        case endEpisode = "end-episode"
        case resume
    }

    public let kind: Kind
    public let label: String
    /// Present but for `resume`.
    public let episodeId: Int?
}

/// Something said once: a call that ended, a forgotten pause.
public struct NotchCard: Equatable, Sendable {
    public let key: String
    public let title: String
    public let detail: String
    public let icon: Data?
    public let monogram: String?
    public let actions: [NotchCardAction]
}

public struct NotchDismiss: Equatable, Sendable {
    public let label: String
    public let callId: Int
}

/// The island takes files and ⌘V for the call's conversation (ADR 053): its words.
public struct NotchContext: Equatable, Sendable {
    /// « Déposez des fichiers ou ⌘V ».
    public let hint: String
    /// « Relâchez pour ajouter à la conversation », while a file is dragged over it.
    public let release: String
    /// « Ajout à la conversation… », until main says how it went.
    public let adding: String

    public init(hint: String, release: String, adding: String) {
        self.hint = hint
        self.release = release
        self.adding = adding
    }
}

public struct NotchShow: Equatable, Sendable {
    public let view: Int
    public let call: NotchCall?
    public let people: [NotchPerson]
    public let dismiss: NotchDismiss?
    public let card: NotchCard?
    /// Resting the pointer on the island opens it; otherwise a click does.
    public let openOnHover: Bool
    /// Files and ⌘V go to the call's conversation; nil when nothing would take them.
    public let context: NotchContext?
}

/// How a drop or a ⌘V went, said a moment in the island.
public struct NotchFlash: Equatable, Sendable {
    public let text: String
    /// Something was added.
    public let ok: Bool

    public init(text: String, ok: Bool) {
        self.text = text
        self.ok = ok
    }
}

public enum NotchCommand: Equatable, Sendable {
    case show(NotchShow)
    /// The answer to the drop or ⌘V the helper numbered `request`.
    case flash(request: Int, NotchFlash)

    public static func decode(line: Data) throws -> NotchCommand {
        let object = try Fields(try json(line))
        switch try object.string("type") {
        case "show": return .show(try show(object))
        case "flash":
            try object.only(["type", "request", "text", "ok"])
            return .flash(request: try object.id("request"), NotchFlash(text: try object.label("text"), ok: try object.bool("ok")))
        default: throw NotchMessageError.invalid("type")
        }
    }

    private static func show(_ object: Fields) throws -> NotchShow {
        try object.only(["type", "view", "call", "people", "dismiss", "card", "openOnHover", "context"])
        let people = try object.array("people").map(person)
        guard people.count <= NotchLimits.peopleMax else { throw NotchMessageError.invalid("people") }
        return NotchShow(
            view: try object.id("view"),
            call: try object.nullable("call") { try call($0.child("call")) },
            people: people,
            dismiss: try object.nullable("dismiss") {
                let dismiss = try $0.child("dismiss")
                try dismiss.only(["label", "callId"])
                return NotchDismiss(label: try dismiss.label("label"), callId: try dismiss.id("callId"))
            },
            card: try object.nullable("card") { try card($0.child("card")) },
            openOnHover: try object.bool("openOnHover"),
            context: try object.nullable("context") {
                let context = try $0.child("context")
                try context.only(["hint", "release", "adding"])
                return NotchContext(
                    hint: try context.label("hint"), release: try context.label("release"), adding: try context.label("adding"))
            }
        )
    }

    private static func call(_ object: Fields) throws -> NotchCall {
        try object.only(["callId", "title", "detail", "icon", "monogram", "on", "toggle", "announce", "episode", "mute", "consent", "annotation"])
        return NotchCall(
            callId: try object.text("callId", max: NotchLimits.callKeyMax),
            title: try object.label("title"),
            detail: try object.label("detail"),
            icon: try object.icon(),
            monogram: try object.text("monogram", max: NotchLimits.monogramMax),
            on: try object.bool("on"),
            toggle: try object.label("toggle"),
            announce: try object.bool("announce"),
            episode: try object.nullable("episode") {
                let episode = try $0.child("episode")
                try episode.only(["episodeId", "open", "end"])
                return NotchEpisode(
                    episodeId: try episode.id("episodeId"), open: try episode.label("open"), end: try episode.label("end"))
            },
            mute: try object.label("mute"),
            consent: try object.nullable("consent") { try $0.label("consent") },
            annotation: try object.nullable("annotation") { try annotation($0.child("annotation")) }
        )
    }

    private static func annotation(_ object: Fields) throws -> NotchAnnotation {
        try object.only(["state", "since", "pen", "title", "pause", "penLabel", "discard", "confirm"])
        guard let state = NotchAnnotation.State(rawValue: try object.string("state")) else {
            throw NotchMessageError.invalid("state")
        }
        return NotchAnnotation(
            state: state,
            since: try object.count("since"),
            pen: try object.bool("pen"),
            title: try object.label("title"),
            pause: try object.label("pause"),
            penLabel: try object.label("penLabel"),
            discard: try object.label("discard"),
            confirm: try object.label("confirm")
        )
    }

    private static func card(_ object: Fields) throws -> NotchCard {
        try object.only(["key", "title", "detail", "icon", "monogram", "actions"])
        let actions = try object.array("actions").map { value in
            let action = try Fields(value)
            try action.only(["action", "label", "episodeId"])
            guard let kind = NotchCardAction.Kind(rawValue: try action.string("action")) else {
                throw NotchMessageError.invalid("action")
            }
            return NotchCardAction(
                kind: kind,
                label: try action.label("label"),
                episodeId: try action.nullable("episodeId") { try $0.id("episodeId") }
            )
        }
        guard actions.count <= NotchLimits.cardActionsMax else { throw NotchMessageError.invalid("actions") }
        return NotchCard(
            key: try object.text("key", max: NotchLimits.callKeyMax),
            title: try object.label("title"),
            detail: try object.label("detail"),
            icon: try object.icon(),
            monogram: try object.nullable("monogram") { try $0.text("monogram", max: NotchLimits.monogramMax) },
            actions: actions
        )
    }

    private static func person(_ value: Any) throws -> NotchPerson {
        let object = try Fields(value)
        try object.only(["personId", "label", "monogram"])
        return NotchPerson(
            personId: try object.id("personId"),
            label: try object.label("label"),
            monogram: try object.text("monogram", max: NotchLimits.monogramMax)
        )
    }
}

public enum NotchEvent: Equatable, Sendable {
    /// Shown beside the notch of a screen.
    case ready
    /// No screen has a notch: the helper exits.
    case noNotch
    case openPerson(view: Int, personId: Int)
    case openEpisode(view: Int, episodeId: Int)
    case dismiss(view: Int, callId: Int)
    case toggle(view: Int, callId: String, on: Bool)
    case mute(view: Int, callId: String)
    case endEpisode(view: Int, episodeId: Int)
    case resume(view: Int)
    /// The annotation's pen: what it asks for.
    case annotationPen(view: Int, on: Bool)
    /// « Supprimer ? » clicked: the annotation is thrown away.
    case annotationDiscard(view: Int)
    /// The card has had its time, or was answered.
    case done(view: Int, key: String)
    /// Dropped on the island: files by their paths, at most 20 (`more` counts the
    /// others), or a link dragged from a browser. `NotchDrop` makes it.
    case drop(view: Int, request: Int, paths: [String], link: String?, more: Int)
    /// ⌘V while the pointer rests on the island.
    case paste(view: Int, request: Int)

    /// One JSON line, newline included.
    public func encodedLine() -> Data {
        let object: [String: Any] = switch self {
        case .ready: ["type": "ready"]
        case .noNotch: ["type": "no-notch"]
        case let .openPerson(view, personId): ["type": "open-person", "view": view, "personId": personId]
        case let .openEpisode(view, episodeId): ["type": "open-episode", "view": view, "episodeId": episodeId]
        case let .dismiss(view, callId): ["type": "dismiss", "view": view, "callId": callId]
        case let .toggle(view, callId, on): ["type": "toggle", "view": view, "callId": callId, "on": on]
        case let .mute(view, callId): ["type": "mute", "view": view, "callId": callId]
        case let .endEpisode(view, episodeId): ["type": "end-episode", "view": view, "episodeId": episodeId]
        case let .resume(view): ["type": "resume", "view": view]
        case let .annotationPen(view, on): ["type": "annotation-pen", "view": view, "on": on]
        case let .annotationDiscard(view): ["type": "annotation-discard", "view": view]
        case let .done(view, key): ["type": "done", "view": view, "key": key]
        case let .drop(view, request, paths, link, more):
            ["type": "drop", "view": view, "request": request, "paths": paths, "link": link ?? NSNull(), "more": more]
        case let .paste(view, request): ["type": "paste", "view": view, "request": request]
        }
        // Only strings, integers, booleans, null and arrays of strings: serialization cannot fail.
        var line = (try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys, .withoutEscapingSlashes])) ?? Data()
        line.append(0x0A)
        return line
    }

    /// For the fixtures: main is the side that reads these.
    public static func decode(line: Data) throws -> NotchEvent {
        let object = try Fields(try json(line))
        switch try object.string("type") {
        case "ready":
            try object.only(["type"])
            return .ready
        case "no-notch":
            try object.only(["type"])
            return .noNotch
        case "open-person":
            try object.only(["type", "view", "personId"])
            return .openPerson(view: try object.id("view"), personId: try object.id("personId"))
        case "open-episode":
            try object.only(["type", "view", "episodeId"])
            return .openEpisode(view: try object.id("view"), episodeId: try object.id("episodeId"))
        case "dismiss":
            try object.only(["type", "view", "callId"])
            return .dismiss(view: try object.id("view"), callId: try object.id("callId"))
        case "toggle":
            try object.only(["type", "view", "callId", "on"])
            return .toggle(
                view: try object.id("view"),
                callId: try object.text("callId", max: NotchLimits.callKeyMax),
                on: try object.bool("on")
            )
        case "mute":
            try object.only(["type", "view", "callId"])
            return .mute(view: try object.id("view"), callId: try object.text("callId", max: NotchLimits.callKeyMax))
        case "end-episode":
            try object.only(["type", "view", "episodeId"])
            return .endEpisode(view: try object.id("view"), episodeId: try object.id("episodeId"))
        case "resume":
            try object.only(["type", "view"])
            return .resume(view: try object.id("view"))
        case "annotation-pen":
            try object.only(["type", "view", "on"])
            return .annotationPen(view: try object.id("view"), on: try object.bool("on"))
        case "annotation-discard":
            try object.only(["type", "view"])
            return .annotationDiscard(view: try object.id("view"))
        case "done":
            try object.only(["type", "view", "key"])
            return .done(view: try object.id("view"), key: try object.text("key", max: NotchLimits.callKeyMax))
        case "drop":
            try object.only(["type", "view", "request", "paths", "link", "more"])
            let paths = try object.array("paths").map { value in
                guard let path = value as? String, NotchDrop.isPath(path) else { throw NotchMessageError.invalid("paths") }
                return path
            }
            guard paths.count <= NotchLimits.dropFilesMax else { throw NotchMessageError.invalid("paths") }
            let link = try object.nullable("link") { fields in
                let link = try fields.string("link")
                guard NotchDrop.isLink(link) else { throw NotchMessageError.invalid("link") }
                return link
            }
            let more = try object.count("more")
            return .drop(view: try object.id("view"), request: try object.id("request"), paths: paths, link: link, more: more)
        case "paste":
            try object.only(["type", "view", "request"])
            return .paste(view: try object.id("view"), request: try object.id("request"))
        default:
            throw NotchMessageError.invalid("type")
        }
    }
}

private func json(_ line: Data) throws -> Any {
    guard line.count <= NotchLimits.lineMax else { throw NotchMessageError.invalid("line") }
    do {
        return try JSONSerialization.jsonObject(with: line)
    } catch {
        throw NotchMessageError.notAnObject
    }
}

/// A JSON object read field by field, every field required.
private struct Fields {
    let object: [String: Any]

    init(_ value: Any) throws {
        guard let object = value as? [String: Any] else { throw NotchMessageError.notAnObject }
        self.object = object
    }

    func only(_ keys: Set<String>) throws {
        let unknown = object.keys.filter { !keys.contains($0) }.sorted()
        guard unknown.isEmpty else { throw NotchMessageError.unknownFields(unknown) }
    }

    func value(_ key: String) throws -> Any {
        guard let value = object[key] else { throw NotchMessageError.invalid(key) }
        return value
    }

    /// A field that holds an object.
    func child(_ key: String) throws -> Fields {
        try Fields(value(key))
    }

    /// `icon`: a PNG in base64, or null.
    func icon() throws -> Data? {
        try nullable("icon") {
            let text = try $0.text("icon", max: NotchLimits.iconMax)
            guard let data = Data(base64Encoded: text) else { throw NotchMessageError.invalid("icon") }
            return data
        }
    }

    func string(_ key: String) throws -> String {
        guard let value = try value(key) as? String else { throw NotchMessageError.invalid(key) }
        return value
    }

    /// Length in code points, as zod counts it, so both sides agree on the bounds.
    func text(_ key: String, max: Int) throws -> String {
        let value = try string(key)
        guard (1...max).contains(value.unicodeScalars.count) else { throw NotchMessageError.invalid(key) }
        return value
    }

    func label(_ key: String) throws -> String {
        try text(key, max: NotchLimits.labelMax)
    }

    /// A positive integer: a JSON number with no fraction, never a boolean.
    func id(_ key: String) throws -> Int {
        guard let number = try value(key) as? NSNumber,
              CFGetTypeID(number) != CFBooleanGetTypeID(),
              let value = Int(exactly: number.doubleValue),
              number.doubleValue == Double(value),
              value >= 1, value <= 9_007_199_254_740_991
        else { throw NotchMessageError.invalid(key) }
        return value
    }

    /// A whole number from 0, never a boolean.
    func count(_ key: String) throws -> Int {
        guard let number = try value(key) as? NSNumber,
              CFGetTypeID(number) != CFBooleanGetTypeID(),
              let value = Int(exactly: number.doubleValue),
              value >= 0, value <= 9_007_199_254_740_991
        else { throw NotchMessageError.invalid(key) }
        return value
    }

    /// A JSON boolean, never a number.
    func bool(_ key: String) throws -> Bool {
        guard let number = try value(key) as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else {
            throw NotchMessageError.invalid(key)
        }
        return number.boolValue
    }

    func array(_ key: String) throws -> [Any] {
        guard let value = try value(key) as? [Any] else { throw NotchMessageError.invalid(key) }
        return value
    }

    /// A field that must be present, null or a value.
    func nullable<T>(_ key: String, _ read: (Fields) throws -> T) throws -> T? {
        if try value(key) is NSNull { return nil }
        return try read(self)
    }
}

/// What a drop on the island sends main (ADR 053): the files' paths, at most
/// 20, each an absolute path of at most 1,024 code points; else a link, the
/// first `http(s)` address dragged. A file left out is counted in `more`, and
/// so are the last paths when the line would pass the wire's limit. Files all
/// left out still go, as `more` alone, so main says why nothing was added.
public enum NotchDrop {
    /// nil when nothing dropped is a file or a link.
    public static func event(view: Int, request: Int, fileURLs: [URL], links: [URL]) -> NotchEvent? {
        let all = fileURLs.filter(\.isFileURL).map { $0.path(percentEncoded: false) }
        var paths = all.filter(isPath)
        var more = all.count - paths.count
        if paths.count > NotchLimits.dropFilesMax {
            more += paths.count - NotchLimits.dropFilesMax
            paths.removeLast(paths.count - NotchLimits.dropFilesMax)
        }
        let link = paths.isEmpty ? links.map(\.absoluteString).first(where: isLink) : nil
        guard !paths.isEmpty || link != nil || more > 0 else { return nil }
        while true {
            let event = NotchEvent.drop(view: view, request: request, paths: paths, link: link, more: more)
            if event.encodedLine().count - 1 <= NotchLimits.lineMax || paths.isEmpty { return event }
            paths.removeLast()
            more += 1
        }
    }

    static func isPath(_ path: String) -> Bool {
        path.hasPrefix("/") && (2...NotchLimits.dropPathMax).contains(path.unicodeScalars.count)
    }

    static func isLink(_ link: String) -> Bool {
        link.unicodeScalars.count <= NotchLimits.dropLinkMax
            && link.range(of: #"^https?://\S+$"#, options: [.regularExpression, .caseInsensitive]) != nil
    }
}
