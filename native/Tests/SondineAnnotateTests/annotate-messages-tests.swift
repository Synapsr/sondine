import Foundation
import SondineAnnotate
import Testing

private let fixtures = URL(filePath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .appending(path: "packages/protocol/fixtures")

private func lines(_ path: String) throws -> [String] {
    try String(contentsOf: fixtures.appending(path: path), encoding: .utf8)
        .split(separator: "\n")
        .map(String.init)
        .filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
}

private func object(_ line: some DataProtocol) throws -> NSDictionary {
    try #require(try JSONSerialization.jsonObject(with: Data(line)) as? NSDictionary)
}

private let name = "call-42-2026-12-16T12-00-00/annotation-001"

/// Golden fixtures shared with `packages/protocol` (annotate-messages.ts).
@Suite(.enabled(if: FileManager.default.fileExists(atPath: fixtures.appending(path: "annotate-commands.jsonl").path(percentEncoded: false))))
struct AnnotateMessageTests {
    @Test func mainsCommandsDecode() throws {
        let commands = try lines("annotate-commands.jsonl").map { try AnnotateCommand.decode(line: Data($0.utf8)) }
        #expect(commands == [
            .config(
                folder: "/Users/someone/Library/Group Containers/P5G8WAJ2G2.app.sondine/annotations",
                excludedBundleIds: ["com.example.secret", "org.example.Bank"],
                shortcut: .standard, drawKey: .standard
            ),
            .config(folder: "/tmp/annotations", excludedBundleIds: [], shortcut: nil, drawKey: nil),
            .config(folder: "/tmp/annotations", excludedBundleIds: [], shortcut: .standard, drawKey: DrawKey(parts: [.init(.option, .right)])),
            .config(folder: "/tmp/annotations", excludedBundleIds: [], shortcut: .standard, drawKey: DrawKey(parts: [.init(.control), .init(.option)])),
            .call(episodeId: 42),
            .call(episodeId: nil),
            .heard(words: [
                PointingPhrase.Word(startUs: 426_160_365_468, endUs: 426_160_615_468, text: "regarde"),
                PointingPhrase.Word(startUs: 426_160_665_468, endUs: 426_160_915_468, text: "ici"),
            ]),
            .heard(words: []),
            .words(request: 1, transcript: AnnotateTranscript(
                segments: [AnnotateTimed(t0: 400, t1: 1050, text: "Téo : regardez ici")],
                words: [AnnotateTimed(t0: 400, t1: 650, text: "regardez"), AnnotateTimed(t0: 700, t1: 1050, text: "ici")],
                estimated: false
            )),
            .words(request: 2, transcript: AnnotateTranscript(segments: [], words: [], estimated: true)),
            .forget(startUs: 426_160_365_468),
        ])
    }

    @Test func invalidCommandsAreRejected() throws {
        let lines = try lines("invalid/annotate-commands.jsonl")
        #expect(!lines.isEmpty)
        for line in lines {
            #expect(throws: AnnotateMessageError.self, "accepted \(line)") { try AnnotateCommand.decode(line: Data(line.utf8)) }
        }
    }

    @Test func eventsReencodeToTheSameJson() throws {
        let lines = try lines("annotate-events.jsonl")
        var types: Set<String> = []
        for line in lines {
            let encoded = try AnnotateEvent.decode(line: Data(line.utf8)).encodedLine()
            #expect(encoded.last == 0x0A)
            #expect(try object(encoded.dropLast()) == object(Data(line.utf8)))
            types.insert(try #require(try object(Data(line.utf8))["type"] as? String))
        }
        #expect(types == ["ready", "key", "started", "words-request", "finished", "failed", "trace", "last-revision"])
    }

    @Test func eventsDecodeToTheirValues() throws {
        let events = try lines("annotate-events.jsonl").map { try AnnotateEvent.decode(line: Data($0.utf8)) }
        #expect(events[0] == .ready(screen: .granted))
        #expect(events[3] == .key(.taken))
        #expect(events[4] == .started(annotation: name, episodeId: 42, startUs: 426_160_365_468))
        #expect(events[5] == .wordsRequest(request: 1, annotation: name, episodeId: 42, fromUs: 426_160_365_468, toUs: 426_170_365_468))
        #expect(events[6] == .finished(annotation: name, episodeId: 42, startUs: 426_160_365_468, endUs: 426_170_365_468, final: false))
        #expect(events[7] == .failed(.screen, annotation: nil))
        #expect(events[8] == .failed(.finish, annotation: name))
        #expect(events[9] == .trace(.captureStart, detail: .phrase, ms: nil))
        #expect(events[10] == .trace(.captureEnd, detail: .quiet, ms: 14_250))
        #expect(events[11] == .trace(.drawKey, detail: .refusedTyping, ms: nil))
        #expect(events[12] == .trace(.drawKey, detail: .postedKeystroke, ms: 12))
        #expect(events.suffix(2) == [.lastRevision(coming: true), .lastRevision(coming: false)])
    }

    @Test func invalidEventsAreRejected() throws {
        let lines = try lines("invalid/annotate-events.jsonl")
        #expect(!lines.isEmpty)
        for line in lines {
            #expect(throws: AnnotateMessageError.self, "accepted \(line)") { try AnnotateEvent.decode(line: Data(line.utf8)) }
        }
    }
}

struct AnnotateWireTests {
    @Test func annotationNamesArePlainSegments() {
        #expect(isAnnotationName(name))
        #expect(isAnnotationName("a"))
        #expect(isAnnotationName("..a/b.."))
        for bad in ["", "/a", "a/", "a//b", "../a", "a/..", ".", "a/./b", "a b", "a\n", "é", String(repeating: "a", count: AnnotateLimits.pathMax + 1)] {
            #expect(!isAnnotationName(bad), "accepted \(bad)")
        }
        #expect(isAnnotationName(String(repeating: "a", count: AnnotateLimits.pathMax)))
    }

    @Test func numbersAreWholeSafeAndNeverBooleans() throws {
        for episode in ["0", "-1", "1.5", "true", "\"1\"", "9007199254740992", "1e300"] {
            let line = Data(#"{"type":"call","episodeId":\#(episode)}"#.utf8)
            #expect(throws: AnnotateMessageError.self, "accepted \(episode)") { try AnnotateCommand.decode(line: line) }
        }
        let largest = try AnnotateCommand.decode(line: Data(#"{"type":"call","episodeId":9007199254740991}"#.utf8))
        #expect(largest == .call(episodeId: AnnotateLimits.integerMax))
        #expect(throws: AnnotateMessageError.self) { try AnnotateCommand.decode(line: Data(#"{"type":"heard","words":[{"startUs":true,"endUs":1,"text":"ici"}]}"#.utf8)) }
    }

    @Test func configRefusesABadBundleIdAndTooMany() throws {
        let bad = Data(#"{"type":"config","folder":"/tmp/a","excludedBundleIds":["com.example app"],"shortcut":null,"drawKey":null}"#.utf8)
        #expect(throws: AnnotateMessageError.self) { try AnnotateCommand.decode(line: bad) }
        let many = try JSONSerialization.data(withJSONObject: [
            "type": "config", "folder": "/tmp/a", "shortcut": NSNull(), "drawKey": NSNull(),
            "excludedBundleIds": (0...AnnotateLimits.excludedMax).map { "com.example.app\($0)" },
        ])
        #expect(throws: AnnotateMessageError.self) { try AnnotateCommand.decode(line: many) }
        let unknown = Data(#"{"type":"words","request":1,"transcript":{"segments":[{"t0":0,"t1":1,"text":"a","speaker":1}],"words":[],"estimated":false}}"#.utf8)
        #expect(throws: AnnotateMessageError.unknownFields(["speaker"])) { try AnnotateCommand.decode(line: unknown) }
    }

    @Test func theKeyIsReadByWhatItTypes() throws {
        #expect(AnnotateShortcut("Control+Alt+Mod+A") == .standard)
        #expect(AnnotateShortcut("Shift+Mod+é") == AnnotateShortcut(control: false, option: false, shift: true, command: true, character: "é"))
        #expect(AnnotateShortcut("Alt+1")?.character == "1")
        // As the TypeScript side refuses them: no modifier, a word, a space, an unknown modifier, too long.
        for text in ["A", "Mod+Space", "Mod+ ", "Mod+", "Hyper+A", "Mod+A+", "+A", String(repeating: "Mod+", count: 16) + "A"] {
            #expect(AnnotateShortcut(text) == nil, "accepted \(text)")
        }
        let line = Data(#"{"type":"config","folder":"/tmp/a","excludedBundleIds":[],"shortcut":"Mod+Space bar","drawKey":null}"#.utf8)
        #expect(throws: AnnotateMessageError.invalid("shortcut")) { try AnnotateCommand.decode(line: line) }
        let missing = Data(#"{"type":"config","folder":"/tmp/a","excludedBundleIds":[],"drawKey":null}"#.utf8)
        #expect(throws: AnnotateMessageError.invalid("shortcut")) { try AnnotateCommand.decode(line: missing) }
    }

    @Test func aTranscriptKeepsItsTimesForTheFinish() throws {
        let transcript = AnnotateTranscript(
            segments: [AnnotateTimed(t0: 400, t1: 1050, text: "Téo : regardez ici")],
            words: [AnnotateTimed(t0: 400, t1: 650, text: "regardez")],
            estimated: true
        )
        let data = transcript.transcriptData
        #expect(data.source == "sondine")
        #expect(data.segments == [TranscriptSegment(t0: 400, t1: 1050, text: "Téo : regardez ici")])
        #expect(data.words == [WordTiming(t0: 400, t1: 650, text: "regardez")])
        #expect(data.estimated)
        #expect(data.text == "Téo : regardez ici")
    }

    @Test func eventsRoundTrip() throws {
        let events: [AnnotateEvent] = [
            .failed(.disk, annotation: name),
            .started(annotation: name, episodeId: 7, startUs: AnnotateLimits.integerMax),
        ]
        for event in events {
            #expect(try AnnotateEvent.decode(line: event.encodedLine().dropLast()) == event)
        }
        #expect(String(decoding: AnnotateEvent.started(annotation: name, episodeId: 7, startUs: 1).encodedLine(), as: UTF8.self).contains("call-42-2026-12-16T12-00-00/annotation-001"))
    }

    @Test func nanosecondsBecomeMicrosecondsThatHoldTheSpan() {
        #expect(AnnotateTime.startUs(426_160_365_468_374) == 426_160_365_468)
        #expect(AnnotateTime.endUs(426_170_365_468_374) == 426_170_365_469)
        #expect(AnnotateTime.endUs(426_170_365_468_000) == 426_170_365_468)
        #expect(AnnotateTime.startUs(999) == 0 && AnnotateTime.endUs(0) == 0)
    }

    @Test func aLineOverTheLimitIsRefused() throws {
        let text = String(repeating: "a", count: AnnotateLimits.lineMax)
        let line = try JSONSerialization.data(withJSONObject: ["type": "config", "folder": text, "excludedBundleIds": [], "shortcut": NSNull(), "drawKey": NSNull()])
        #expect(throws: AnnotateMessageError.invalid("line")) { try AnnotateCommand.decode(line: line) }
    }
}
