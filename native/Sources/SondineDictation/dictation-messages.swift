import Foundation

// The dictation's wire (packages/protocol/src/dictation-messages.ts, ADR 056):
// main sends `config`, `indicator`, `flash`, `deliver` and `permissions.*`
// lines on stdin; the helper sends a dictation's `start`, `stop`, `cancel`,
// how its text went, `paste-last` and the permissions on stdout. Objects are strict, as on
// the TypeScript side: an unknown field, a missing one or a value out of
// bounds rejects the line.

public enum DictationLimits {
    public static let labelMax = 200
    public static let liveTextMax = 2000
    public static let textMax = 100_000
    public static let lineMax = 1024 * 1024
    public static let keyCodeMax = 255
    /// How many shortcuts may start a dictation at once.
    public static let shortcutsMax = 4
    /// How long ⎋ may have to be held to cancel, in ms.
    public static let escapeHoldMin = 200
    public static let escapeHoldMax = 10_000
}

public enum DictationMessageError: Error, Equatable {
    case notAnObject
    case unknownFields([String])
    case invalid(String)
}

public enum DictationModifier: String, Sendable, CaseIterable {
    case command, option, control, shift
}

/// A modifier key alone (ADR 056): Fn, or one side's ⌥, ⌘, ⇧ or ⌃.
public enum SoloKey: String, Sendable, CaseIterable {
    case fn
    case leftOption = "left-option"
    case rightOption = "right-option"
    case rightCommand = "right-command"
    case rightShift = "right-shift"
    case rightControl = "right-control"
}

/// A key with its modifiers, taken as a Carbon hot key.
public struct DictationChord: Equatable, Sendable {
    public let keyCode: Int
    public let modifiers: Set<DictationModifier>

    public init(keyCode: Int, modifiers: Set<DictationModifier>) {
        self.keyCode = keyCode
        self.modifiers = modifiers
    }
}

public enum DictationShortcut: Equatable, Sendable {
    /// A Carbon hot key: a virtual key code and its modifiers.
    case chord(keyCode: Int, modifiers: Set<DictationModifier>)
    /// One modifier key alone, through a listen-only tap on modifier changes.
    case key(SoloKey)
}

public enum DictationMode: String, Sendable, CaseIterable {
    /// Held while speaking; a double tap locks hands-free, a press ends it.
    case holdOrDoubleTap = "hold-or-double-tap"
    /// Held while speaking; nothing locks.
    case hold
    /// A press starts, the next ends.
    case tap
    /// A double tap starts, a press ends; a single tap is nothing. A chord only.
    case doubleTap = "double-tap"
}

/// What the helper says by itself after a delivery.
public struct DictationLabels: Equatable, Sendable {
    public let copied: String
    public let secureInput: String
    public let error: String

    public init(copied: String, secureInput: String, error: String) {
        self.copied = copied
        self.secureInput = secureInput
        self.error = error
    }
}

public struct DictationConfig: Equatable, Sendable {
    /// Each starts the same dictation, one at a time: one to four, none twice.
    public let shortcuts: [DictationShortcut]
    public let mode: DictationMode
    /// « Recoller la dernière dictée »: a second chord; nil for none.
    public let pasteLast: DictationChord?
    public let sounds: Bool
    /// How long ⎋ is held to cancel a recording, in seconds; a shorter press only reaches the app in front.
    public let escapeHold: TimeInterval
    public let labels: DictationLabels

    public init(
        shortcuts: [DictationShortcut], mode: DictationMode, pasteLast: DictationChord? = nil, sounds: Bool,
        escapeHold: TimeInterval = EscapeHold.defaultHold, labels: DictationLabels
    ) {
        self.shortcuts = shortcuts
        self.mode = mode
        self.pasteLast = pasteLast
        self.sounds = sounds
        self.escapeHold = escapeHold
        self.labels = labels
    }
}

public enum IndicatorPhase: String, Sendable {
    case recording, transcribing, cleaning, hidden
}

public struct DictationIndicator: Equatable, Sendable {
    public let id: String
    public let phase: IndicatorPhase
    /// 0…1, for the dot; nil outside `recording`.
    public let level: Double?
    /// The text written so far, or its end.
    public let text: String?
}

public enum FlashTone: String, Sendable {
    case info, error
}

public enum DeliveryOutput: String, Sendable {
    case paste, copy
}

public enum DictationPermission: String, Sendable {
    case accessibility
    case postEvents = "post-events"
    case listenEvents = "listen-events"
}

public enum DictationCommand: Equatable, Sendable {
    case config(DictationConfig)
    case indicator(DictationIndicator)
    case flash(id: String, label: String, tone: FlashTone)
    case deliver(id: String, text: String, output: DeliveryOutput)
    case checkPermissions
    case requestPermission(DictationPermission)

    public static func decode(line: Data) throws -> DictationCommand {
        let object = try Fields(try json(line))
        switch try object.string("type") {
        case "config":
            try object.only(["type", "shortcuts", "mode", "pasteLast", "sounds", "escapeHoldMs", "labels"])
            let escapeHoldMs = try object.count("escapeHoldMs", max: DictationLimits.escapeHoldMax)
            guard escapeHoldMs >= DictationLimits.escapeHoldMin else { throw DictationMessageError.invalid("escapeHoldMs") }
            let labels = try object.child("labels")
            try labels.only(["copied", "secureInput", "error"])
            return .config(DictationConfig(
                shortcuts: try shortcuts(object),
                mode: try object.oneOf("mode", DictationMode.init(rawValue:)),
                pasteLast: try object.nullable("pasteLast") { try chord($0.child("pasteLast")) },
                sounds: try object.bool("sounds"),
                escapeHold: TimeInterval(escapeHoldMs) / 1000,
                labels: DictationLabels(
                    copied: try labels.label("copied"),
                    secureInput: try labels.label("secureInput"),
                    error: try labels.label("error")
                )
            ))
        case "indicator":
            try object.only(["type", "id", "phase", "level", "text"])
            return .indicator(DictationIndicator(
                id: try object.uuid("id"),
                phase: try object.oneOf("phase", IndicatorPhase.init(rawValue:)),
                level: try object.nullable("level") { try $0.unit("level") },
                text: try object.nullable("text") { try $0.text("text", max: DictationLimits.liveTextMax) }
            ))
        case "flash":
            try object.only(["type", "id", "label", "tone"])
            return .flash(
                id: try object.uuid("id"),
                label: try object.label("label"),
                tone: try object.oneOf("tone", FlashTone.init(rawValue:))
            )
        case "deliver":
            try object.only(["type", "id", "text", "output"])
            return .deliver(
                id: try object.uuid("id"),
                text: try object.text("text", max: DictationLimits.textMax),
                output: try object.oneOf("output", DeliveryOutput.init(rawValue:))
            )
        case "permissions.check":
            try object.only(["type"])
            return .checkPermissions
        case "permissions.request":
            try object.only(["type", "which"])
            return .requestPermission(try object.oneOf("which", DictationPermission.init(rawValue:)))
        default:
            throw DictationMessageError.invalid("type")
        }
    }

    private static func chord(_ object: Fields) throws -> DictationChord {
        guard try object.string("kind") == "chord" else { throw DictationMessageError.invalid("kind") }
        try object.only(["kind", "keyCode", "modifiers"])
        let names = try object.array("modifiers").map { value in
            guard let name = value as? String, let modifier = DictationModifier(rawValue: name) else {
                throw DictationMessageError.invalid("modifiers")
            }
            return modifier
        }
        let modifiers = Set(names)
        guard modifiers.count == names.count else { throw DictationMessageError.invalid("modifiers") }
        return DictationChord(keyCode: try object.count("keyCode", max: DictationLimits.keyCodeMax), modifiers: modifiers)
    }

    /// One to four, none twice (a chord's modifiers are a set).
    private static func shortcuts(_ object: Fields) throws -> [DictationShortcut] {
        let listed = try object.array("shortcuts").map { try shortcut(Fields($0)) }
        guard (1...DictationLimits.shortcutsMax).contains(listed.count) else { throw DictationMessageError.invalid("shortcuts") }
        for (index, shortcut) in listed.enumerated() where listed[..<index].contains(shortcut) {
            throw DictationMessageError.invalid("shortcuts")
        }
        return listed
    }

    private static func shortcut(_ object: Fields) throws -> DictationShortcut {
        switch try object.string("kind") {
        case "chord":
            let read = try chord(object)
            return .chord(keyCode: read.keyCode, modifiers: read.modifiers)
        case "key":
            try object.only(["kind", "key"])
            return .key(try object.oneOf("key", SoloKey.init(rawValue:)))
        default:
            throw DictationMessageError.invalid("kind")
        }
    }
}

public enum CancelReason: String, Sendable {
    /// A press under 300 ms.
    case short
    /// ⎋ held while recording.
    case escape
}

public enum ShortcutStatus: String, Sendable {
    case ok, taken, refused
    case needsPermission = "needs-permission"
}

/// How the « Recoller » chord went: as `ShortcutStatus`, no permission involved.
public enum PasteLastStatus: String, Sendable {
    case ok, taken, refused
}

public enum DeliveryOutcome: String, Sendable {
    /// ⌘V posted.
    case pasted
    /// « Copier seulement »: on the clipboard.
    case copied
    /// No Accessibility or post-event access: the text stays on the clipboard.
    case notAllowed = "not-allowed"
    /// A password field in front: nothing pasted, nothing left on the clipboard.
    case secureInput = "secure-input"
    /// The clipboard refused the text.
    case failed
}

public enum Grant: String, Sendable {
    case granted, denied

    public init(_ granted: Bool) {
        self = granted ? .granted : .denied
    }
}

public struct DictationPermissions: Equatable, Sendable {
    public let accessibility: Grant
    public let postEvents: Grant
    public let listenEvents: Grant

    public init(accessibility: Grant, postEvents: Grant, listenEvents: Grant) {
        self.accessibility = accessibility
        self.postEvents = postEvents
        self.listenEvents = listenEvents
    }
}

public enum DictationEvent: Equatable, Sendable {
    case ready(notch: Bool)
    /// `pasteLast`: nil when no « Recoller » chord is set.
    /// One status per shortcut, in the config's order.
    case shortcut([ShortcutStatus], pasteLast: PasteLastStatus?)
    /// The « Recoller » chord was pressed.
    case pasteLast
    /// `app`: the app in front at the press, by bundle ID; nil when none has one (`bundleId` checks it).
    /// A dictation is pasted with the one before it only in the same app (ADR 056).
    case start(id: String, app: String?)
    /// `spoiled`: another key or a click came with the one key alone (only ⎋ held cancels).
    case stop(id: String, spoiled: Bool)
    case cancel(id: String, reason: CancelReason)
    /// `app`: the app in front then, by bundle ID; nil when none has one (`bundleId` checks it).
    case delivered(id: String, outcome: DeliveryOutcome, app: String?)
    case permissions(DictationPermissions)

    /// One JSON line, newline included.
    public func encodedLine() -> Data {
        let object: [String: Any] = switch self {
        case let .ready(notch): ["type": "ready", "notch": notch]
        case let .shortcut(statuses, pasteLast):
            ["type": "shortcut", "statuses": statuses.map(\.rawValue), "pasteLast": pasteLast?.rawValue ?? NSNull()]
        case .pasteLast: ["type": "paste-last"]
        case let .start(id, app): ["type": "start", "id": id, "app": app.flatMap(Self.bundleId) ?? NSNull()]
        case let .stop(id, spoiled): ["type": "stop", "id": id, "spoiled": spoiled]
        case let .cancel(id, reason): ["type": "cancel", "id": id, "reason": reason.rawValue]
        case let .delivered(id, outcome, app):
            ["type": "delivered", "id": id, "outcome": outcome.rawValue, "app": app.flatMap(Self.bundleId) ?? NSNull()]
        case let .permissions(grants):
            [
                "type": "permissions",
                "accessibility": grants.accessibility.rawValue,
                "postEvents": grants.postEvents.rawValue,
                "listenEvents": grants.listenEvents.rawValue,
            ]
        }
        // Only strings, arrays of strings, booleans and null: serialization cannot fail.
        var line = (try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys, .withoutEscapingSlashes])) ?? Data()
        line.append(0x0A)
        return line
    }

    /// For the fixtures: main is the side that reads these.
    public static func decode(line: Data) throws -> DictationEvent {
        let object = try Fields(try json(line))
        switch try object.string("type") {
        case "ready":
            try object.only(["type", "notch"])
            return .ready(notch: try object.bool("notch"))
        case "shortcut":
            try object.only(["type", "statuses", "pasteLast"])
            let statuses = try object.array("statuses").map { value in
                guard let name = value as? String, let status = ShortcutStatus(rawValue: name) else {
                    throw DictationMessageError.invalid("statuses")
                }
                return status
            }
            guard (1...DictationLimits.shortcutsMax).contains(statuses.count) else { throw DictationMessageError.invalid("statuses") }
            return .shortcut(
                statuses,
                pasteLast: try object.nullable("pasteLast") { try $0.oneOf("pasteLast", PasteLastStatus.init(rawValue:)) }
            )
        case "paste-last":
            try object.only(["type"])
            return .pasteLast
        case "start":
            try object.only(["type", "id", "app"])
            return .start(id: try object.uuid("id"), app: try app(object))
        case "stop":
            try object.only(["type", "id", "spoiled"])
            return .stop(id: try object.uuid("id"), spoiled: try object.bool("spoiled"))
        case "cancel":
            try object.only(["type", "id", "reason"])
            return .cancel(id: try object.uuid("id"), reason: try object.oneOf("reason", CancelReason.init(rawValue:)))
        case "delivered":
            try object.only(["type", "id", "outcome", "app"])
            return .delivered(
                id: try object.uuid("id"),
                outcome: try object.oneOf("outcome", DeliveryOutcome.init(rawValue:)),
                app: try app(object)
            )
        case "permissions":
            try object.only(["type", "accessibility", "postEvents", "listenEvents"])
            return .permissions(DictationPermissions(
                accessibility: try object.oneOf("accessibility", Grant.init(rawValue:)),
                postEvents: try object.oneOf("postEvents", Grant.init(rawValue:)),
                listenEvents: try object.oneOf("listenEvents", Grant.init(rawValue:))
            ))
        default:
            throw DictationMessageError.invalid("type")
        }
    }
}

extension DictationEvent {
    /// The `app` field: a bundle ID the wire takes, or null; required.
    private static func app(_ object: Fields) throws -> String? {
        try object.nullable("app") { fields in
            guard let app = bundleId(try fields.string("app")) else { throw DictationMessageError.invalid("app") }
            return app
        }
    }

    /// A bundle ID as the wire takes it (`BundleId`); nil for one it would refuse.
    public static func bundleId(_ value: String) -> String? {
        value.range(of: #"^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$"#, options: .regularExpression) != nil ? value : nil
    }
}

/// A new dictation's id: a lowercase UUID, as the wire wants it.
public func newDictationId() -> String {
    UUID().uuidString.lowercased()
}

private func json(_ line: Data) throws -> Any {
    guard line.count <= DictationLimits.lineMax else { throw DictationMessageError.invalid("line") }
    do {
        return try JSONSerialization.jsonObject(with: line)
    } catch {
        throw DictationMessageError.notAnObject
    }
}

/// A JSON object read field by field, every field required.
private struct Fields {
    let object: [String: Any]

    init(_ value: Any) throws {
        guard let object = value as? [String: Any] else { throw DictationMessageError.notAnObject }
        self.object = object
    }

    func only(_ keys: Set<String>) throws {
        let unknown = object.keys.filter { !keys.contains($0) }.sorted()
        guard unknown.isEmpty else { throw DictationMessageError.unknownFields(unknown) }
    }

    func value(_ key: String) throws -> Any {
        guard let value = object[key] else { throw DictationMessageError.invalid(key) }
        return value
    }

    func child(_ key: String) throws -> Fields {
        try Fields(value(key))
    }

    func string(_ key: String) throws -> String {
        guard let value = try value(key) as? String else { throw DictationMessageError.invalid(key) }
        return value
    }

    func oneOf<T>(_ key: String, _ make: (String) -> T?) throws -> T {
        guard let value = make(try string(key)) else { throw DictationMessageError.invalid(key) }
        return value
    }

    /// Length in code points, as zod counts it, so both sides agree on the bounds.
    func text(_ key: String, max: Int) throws -> String {
        let value = try string(key)
        guard (1...max).contains(value.unicodeScalars.count) else { throw DictationMessageError.invalid(key) }
        return value
    }

    func label(_ key: String) throws -> String {
        try text(key, max: DictationLimits.labelMax)
    }

    /// A lowercase canonical UUID.
    func uuid(_ key: String) throws -> String {
        let value = try string(key)
        guard value.range(of: #"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"#, options: .regularExpression) != nil
        else { throw DictationMessageError.invalid(key) }
        return value
    }

    /// A whole number from 0 to `max`, never a boolean.
    func count(_ key: String, max: Int) throws -> Int {
        guard let number = try value(key) as? NSNumber,
              CFGetTypeID(number) != CFBooleanGetTypeID(),
              let value = Int(exactly: number.doubleValue),
              number.doubleValue == Double(value),
              value >= 0, value <= max
        else { throw DictationMessageError.invalid(key) }
        return value
    }

    /// A number in [0, 1], never a boolean.
    func unit(_ key: String) throws -> Double {
        guard let number = try value(key) as? NSNumber,
              CFGetTypeID(number) != CFBooleanGetTypeID(),
              (0...1).contains(number.doubleValue)
        else { throw DictationMessageError.invalid(key) }
        return number.doubleValue
    }

    /// A JSON boolean, never a number.
    func bool(_ key: String) throws -> Bool {
        guard let number = try value(key) as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else {
            throw DictationMessageError.invalid(key)
        }
        return number.boolValue
    }

    func array(_ key: String) throws -> [Any] {
        guard let value = try value(key) as? [Any] else { throw DictationMessageError.invalid(key) }
        return value
    }

    /// A field that must be present, null or a value.
    func nullable<T>(_ key: String, _ read: (Fields) throws -> T) throws -> T? {
        if try value(key) is NSNull { return nil }
        return try read(self)
    }
}
