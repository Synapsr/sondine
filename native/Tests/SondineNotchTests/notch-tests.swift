import CoreGraphics
import Foundation
import SondineNotch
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

/// Golden fixtures shared with `packages/protocol` (notch-messages.ts).
@Suite(.enabled(if: FileManager.default.fileExists(atPath: fixtures.appending(path: "notch-commands.jsonl").path(percentEncoded: false))))
struct NotchMessageTests {
    @Test func mainsCommandsDecode() throws {
        let commands = try lines("notch-commands.jsonl").map { try NotchCommand.decode(line: Data($0.utf8)) }
        #expect(commands.count == 11)
        guard case let .show(first) = commands[0] else { Issue.record("not a show"); return }
        #expect(first.view == 1)
        #expect(first.call == nil)
        // A person is her name and initial; her conversations stay in the menu (ADR 053).
        #expect(first.people == [NotchPerson(personId: 2, label: "Marie ?", monogram: "M")])
        #expect(first.dismiss?.label == "Masquer pour cet appel")
        #expect(first.dismiss?.callId == 4)
        #expect(first.openOnHover)
        #expect(first.context == nil)
        guard case let .show(second) = commands[1] else { Issue.record("not a show"); return }
        #expect(second.people.map(\.personId) == [3, 5])
        #expect(second.people.map(\.monogram) == ["É", "P"])
        #expect(!second.openOnHover)
        guard case let .show(third) = commands[2] else { Issue.record("not a show"); return }
        let call = try #require(third.call)
        #expect(call.on)
        #expect(call.announce)
        #expect(call.icon?.count == 8)
        #expect(call.episode?.episodeId == 31)
        #expect(call.episode?.end == "Terminer")
        #expect(third.people.isEmpty && third.dismiss == nil && third.card == nil)
        // The call and whom it may be with, in one view.
        guard case let .show(fourth) = commands[3] else { Issue.record("not a show"); return }
        #expect(fourth.call?.on == false)
        #expect(fourth.call?.episode == nil)
        #expect(fourth.people.first?.label == "Marie ?")
        guard case let .show(fifth) = commands[4] else { Issue.record("not a show"); return }
        #expect(fifth.card?.actions.map(\.kind) == [.openEpisode, .endEpisode])
        #expect(fifth.card?.actions.map(\.episodeId) == [31, 31])
        guard case let .show(sixth) = commands[5] else { Issue.record("not a show"); return }
        #expect(sixth.card?.monogram == nil)
        #expect(sixth.card?.actions.map(\.kind) == [.resume])
        #expect(sixth.card?.actions.first?.episodeId == nil)
        // The call's island takes files and ⌘V (ADR 053), and says how it went.
        guard case let .show(seventh) = commands[6] else { Issue.record("not a show"); return }
        #expect(seventh.context == NotchContext(
            hint: "Déposez des fichiers ou ⌘V", release: "Relâchez pour ajouter à la conversation", adding: "Ajout à la conversation…"))
        #expect(seventh.call?.annotation == nil)
        // An annotation filming over the call, then paused with the pen on (ADR 065).
        guard case let .show(filming) = commands[7] else { Issue.record("not a show"); return }
        let annotation = try #require(filming.call?.annotation)
        #expect(annotation.state == .filming)
        #expect(annotation.since == 1_793_610_000_000)
        #expect(annotation.began == Date(timeIntervalSince1970: 1_793_610_000))
        #expect(!annotation.pen)
        #expect([annotation.title, annotation.pause, annotation.penLabel, annotation.discard, annotation.confirm]
            == ["Annotation", "En pause", "Crayon", "Supprimer l’annotation", "Supprimer ?"])
        guard case let .show(paused) = commands[8] else { Issue.record("not a show"); return }
        #expect(paused.call?.annotation?.state == .paused)
        #expect(paused.call?.annotation?.pen == true)
        #expect(commands[9] == .flash(request: 1, NotchFlash(text: "2 éléments ajoutés à la conversation", ok: true)))
        #expect(commands[10] == .flash(request: 2, NotchFlash(text: "Presse-papiers vide", ok: false)))
    }

    @Test func invalidCommandsAreRejected() throws {
        let lines = try lines("invalid/notch-commands.jsonl")
        #expect(!lines.isEmpty)
        for line in lines {
            #expect(throws: NotchMessageError.self, "accepted \(line)") { try NotchCommand.decode(line: Data(line.utf8)) }
        }
    }

    @Test func eventsReencodeToTheSameJson() throws {
        let lines = try lines("notch-events.jsonl")
        var types: Set<String> = []
        for line in lines {
            let encoded = try NotchEvent.decode(line: Data(line.utf8)).encodedLine()
            #expect(encoded.last == 0x0A)
            #expect(try object(encoded.dropLast()) == object(Data(line.utf8)), "re-encoded \(line)")
            types.insert(try #require(try object(Data(line.utf8))["type"] as? String))
        }
        // Every event the helper sends appears in the fixtures.
        #expect(types == [
            "ready", "no-notch", "open-person", "open-episode", "dismiss", "toggle", "mute", "end-episode", "resume", "done",
            "drop", "paste", "annotation-pen", "annotation-discard",
        ])
    }

    @Test func invalidEventsAreRejected() throws {
        for line in try lines("invalid/notch-events.jsonl") {
            #expect(throws: NotchMessageError.self, "accepted \(line)") { try NotchEvent.decode(line: Data(line.utf8)) }
        }
    }

    @Test func booleansAndFractionsAreNotIds() {
        #expect(throws: NotchMessageError.self) {
            try NotchEvent.decode(line: Data(#"{"type":"dismiss","view":true,"callId":4}"#.utf8))
        }
        #expect(throws: NotchMessageError.self) {
            try NotchEvent.decode(line: Data(#"{"type":"dismiss","view":1,"callId":4.5}"#.utf8))
        }
    }
}

struct NotchDropTests {
    private func decoded(_ event: NotchEvent?) throws -> NotchEvent {
        let line = try #require(event).encodedLine()
        #expect(line.count - 1 <= NotchLimits.lineMax)
        return try NotchEvent.decode(line: line.dropLast())
    }

    @Test func filesGoByTheirPathsAndALinkOnlyWithoutThem() throws {
        let files = [URL(filePath: "/Users/marie/Desktop/Budget 2027.pdf"), URL(filePath: "/Users/marie/Capture d’écran.png")]
        let link = try #require(URL(string: "https://example.com/devis?id=42"))
        #expect(try decoded(NotchDrop.event(view: 3, request: 5, fileURLs: files, links: [link])) == .drop(
            view: 3, request: 5, paths: ["/Users/marie/Desktop/Budget 2027.pdf", "/Users/marie/Capture d’écran.png"], link: nil, more: 0))
        #expect(try decoded(NotchDrop.event(view: 3, request: 5, fileURLs: [], links: [link])) == .drop(
            view: 3, request: 5, paths: [], link: "https://example.com/devis?id=42", more: 0))
        // Neither a file nor an http(s) link: nothing to send.
        #expect(NotchDrop.event(view: 3, request: 5, fileURLs: [], links: [try #require(URL(string: "ftp://example.com/a"))]) == nil)
        #expect(NotchDrop.event(view: 3, request: 5, fileURLs: [], links: []) == nil)
    }

    @Test func twentyFilesGoAndTheOthersAreCounted() throws {
        let files = (1...23).map { URL(filePath: "/tmp/file-\($0).txt") }
        guard case let .drop(_, _, paths, _, more) = try decoded(NotchDrop.event(view: 1, request: 5, fileURLs: files, links: [])) else {
            Issue.record("not a drop"); return
        }
        #expect(paths.count == 20 && paths.last == "/tmp/file-20.txt")
        #expect(more == 3)
    }

    @Test func aPathTooLongIsCountedAndTheLineStaysWithinTheLimit() throws {
        let long = URL(filePath: "/" + String(repeating: "a", count: NotchLimits.dropPathMax))
        guard case let .drop(_, _, paths, _, more) = try decoded(NotchDrop.event(view: 1, request: 5, fileURLs: [long, URL(filePath: "/a.txt")], links: [])) else {
            Issue.record("not a drop"); return
        }
        #expect(paths == ["/a.txt"] && more == 1)
        // Only a path too long: it still goes, as `more`, so main says why nothing was added.
        #expect(try decoded(NotchDrop.event(view: 1, request: 5, fileURLs: [long], links: [])) == .drop(view: 1, request: 5, paths: [], link: nil, more: 1))
        // Twenty paths of 1,024 control characters (6 bytes each in JSON) pass 64 KiB: the last ones wait.
        let heavy = (0..<20).map { URL(filePath: "/\($0)" + String(repeating: "\u{1}", count: 1_000)) }
        guard case let .drop(_, _, sent, _, left) = try decoded(NotchDrop.event(view: 1, request: 5, fileURLs: heavy, links: [])) else {
            Issue.record("not a drop"); return
        }
        #expect(!sent.isEmpty && sent.count < 20 && sent.count + left == 20)
    }
}

struct NotchRulesTests {
    private func show(episode: Int?, context: Bool, annotation: String = "null") throws -> NotchShow {
        let call = episode.map { #"{"callId":"c","title":"Appel","detail":"À l’écoute","icon":null,"monogram":"D","on":true,"toggle":"Écouter","announce":false,"episode":{"episodeId":\#($0),"open":"Ouvrir","end":"Terminer"},"mute":"Ne plus prévenir","consent":null,"annotation":\#(annotation)}"# } ?? "null"
        let words = context ? #"{"hint":"Déposez","release":"Relâchez","adding":"Ajout…"}"# : "null"
        let line = #"{"type":"show","view":1,"call":\#(call),"people":[],"dismiss":null,"card":null,"openOnHover":true,"context":\#(words)}"#
        guard case let .show(show) = try NotchCommand.decode(line: Data(line.utf8)) else { throw NotchMessageError.invalid("show") }
        return show
    }

    @Test func pasteIsTheIslandsOnlyUnderThePointerOfAShownAwakeIsland() {
        #expect(NotchRules.takesPaste(context: true, session: true, awake: true, visible: true, pointerOnIsland: true))
        // Any one missing gives ⌘V back to the app in front: the pointer off the island
        // as it is about to be (shrinking), hidden, asleep, another session, nothing to add to.
        #expect(!NotchRules.takesPaste(context: true, session: true, awake: true, visible: true, pointerOnIsland: false))
        #expect(!NotchRules.takesPaste(context: true, session: true, awake: true, visible: false, pointerOnIsland: true))
        #expect(!NotchRules.takesPaste(context: true, session: true, awake: false, visible: true, pointerOnIsland: true))
        #expect(!NotchRules.takesPaste(context: true, session: false, awake: true, visible: true, pointerOnIsland: true))
        #expect(!NotchRules.takesPaste(context: false, session: true, awake: true, visible: true, pointerOnIsland: true))
    }

    @Test func someoneRecognizedDuringADragWaitsForTheDropZone() {
        // A show that brings someone new while a file is on its way or over the island:
        // the drop zone stays, the name shows after it.
        #expect(NotchRules.arrival(someoneNew: true, opened: false, dropping: true) == .afterDrop)
        #expect(NotchRules.arrival(someoneNew: true, opened: false, dropping: false) == .peek)
        #expect(NotchRules.arrival(someoneNew: true, opened: true, dropping: true) == .none)
        #expect(NotchRules.arrival(someoneNew: false, opened: false, dropping: true) == .none)
    }

    @Test func aViewsDestinationIsItsCallsRecordingWhileItTakesContext() throws {
        #expect(NotchRules.destination(try show(episode: 31, context: true)) == 31)
        #expect(NotchRules.destination(try show(episode: 31, context: false)) == nil)
        #expect(NotchRules.destination(try show(episode: nil, context: false)) == nil)
        #expect(NotchRules.destination(nil) == nil)
        // Another recording: the drop zone's state was about the one before.
        #expect(NotchRules.destination(try show(episode: 31, context: true)) != NotchRules.destination(try show(episode: 99, context: true)))
    }

    @Test func theIslandKeepsItsAnnotationControlsOnlyWhileOneFilmsOrWaits() throws {
        let paused = #"{"state":"paused","since":0,"pen":false,"title":"Annotation","pause":"En pause","penLabel":"Crayon","discard":"Supprimer l’annotation","confirm":"Supprimer ?"}"#
        #expect(NotchRules.annotates(try show(episode: 31, context: true, annotation: paused)))
        // No annotation, or no call: the island folds to compact as before.
        #expect(!NotchRules.annotates(try show(episode: 31, context: true)))
        #expect(!NotchRules.annotates(try show(episode: nil, context: false)))
        #expect(!NotchRules.annotates(nil))
    }
}

struct NotchDropZoneTests {
    private let added = NotchFlash(text: "Ajouté à la conversation", ok: true)
    private let empty = NotchFlash(text: "Presse-papiers vide", ok: false)

    @Test func anAnswerCrossingANewerGestureIsNotTakenForItsAnswer() {
        var zone = NotchDropZone()
        // A drop, then ⌘V before main has read the drop.
        let drop = zone.send()
        let paste = zone.send()
        #expect(drop == 1 && paste == 2)
        // The drop's answer comes first: the paste still waits, « Ajout… » stays.
        let dropTaken = zone.answer(drop, added)
        #expect(!dropTaken)
        #expect(zone.status == .adding)
        let pasteTaken = zone.answer(paste, empty)
        #expect(pasteTaken)
        #expect(zone.status == .said(empty))
        // Said once: a late repeat is not taken either.
        let repeatTaken = zone.answer(paste, added)
        #expect(!repeatTaken)
    }

    @Test func leavingWhileItAddsNeverCutsTheAnswer() {
        var zone = NotchDropZone()
        let request = zone.send()
        // The pointer leaves while it adds: a close set then does not act.
        #expect(!zone.mayClose)
        // The answer comes before that close would have run: it still does not act.
        let answerTaken = zone.answer(request, added)
        #expect(answerTaken)
        #expect(!zone.mayClose && zone.speaks)
        // Its time runs out: now the island may close.
        let ended = zone.flashEnded()
        #expect(ended)
        #expect(zone.mayClose)
        let endedAgain = zone.flashEnded()
        #expect(!endedAgain)
    }

    @Test func noAnswerInTimeOrAnotherRecordingLeavesNothingWaiting() {
        var zone = NotchDropZone()
        let first = zone.send()
        let gaveUp = zone.gaveUp()
        #expect(gaveUp)
        #expect(zone.mayClose)
        // An answer after giving up is not said.
        let lateTaken = zone.answer(first, added)
        #expect(!lateTaken)
        let second = zone.send()
        zone.reset()
        let afterResetTaken = zone.answer(second, added)
        #expect(!afterResetTaken && zone.status == .idle)
        #expect(zone.next == 3)
    }
}

struct NotchGeometryTests {
    /// A 15-inch MacBook Air at its default scaling, as NSScreen reports it.
    private let air = NotchGeometry(
        screenFrame: CGRect(x: 0, y: 0, width: 1710, height: 1107),
        topLeftArea: CGRect(x: 0, y: 1073.5, width: 762.5, height: 33.5),
        topRightArea: CGRect(x: 947.5, y: 1073.5, width: 762.5, height: 33.5),
        topInset: 33.5
    )

    @Test func findsTheNotchBetweenTheTopCorners() throws {
        let geometry = try #require(air)
        #expect(geometry.notch == CGRect(x: 762.5, y: 1073.5, width: 185, height: 33.5))
    }

    @Test func readsOnlyTheCornersWidthsOnAScreenAwayFromTheOrigin() throws {
        let geometry = try #require(NotchGeometry(
            screenFrame: CGRect(x: -1710, y: 200, width: 1710, height: 1107),
            topLeftArea: CGRect(x: 0, y: 1073.5, width: 762.5, height: 33.5),
            topRightArea: CGRect(x: 947.5, y: 1073.5, width: 762.5, height: 33.5),
            topInset: 33.5
        ))
        #expect(geometry.notch == CGRect(x: -947.5, y: 1273.5, width: 185, height: 33.5))
    }

    @Test func aScreenWithoutANotchHasNone() {
        let frame = CGRect(x: 0, y: 0, width: 2560, height: 1440)
        #expect(NotchGeometry(screenFrame: frame, topLeftArea: nil, topRightArea: nil, topInset: 0) == nil)
        #expect(NotchGeometry(screenFrame: frame, topLeftArea: .zero, topRightArea: .zero, topInset: 25) == nil)
        #expect(NotchGeometry(
            screenFrame: frame,
            topLeftArea: CGRect(x: 0, y: 0, width: 1280, height: 25),
            topRightArea: CGRect(x: 1280, y: 0, width: 1280, height: 25),
            topInset: 25
        ) == nil)
    }

    @Test func theIslandGrowsFromTheNotchInEachState() throws {
        let geometry = try #require(air)
        // Compact: the notch and two 32 pt wings, as tall as the menu bar.
        #expect(geometry.size(.compact) == CGSize(width: 249, height: 33.5))
        // Peek: one line more; as wide as compact for a short name, wider for a long one, within bounds.
        #expect(geometry.size(.peek(labelWidth: 50.2)) == CGSize(width: 249, height: 59.5))
        #expect(geometry.size(.peek(labelWidth: 260)).width == 296)
        #expect(geometry.size(.peek(labelWidth: 900)).width == NotchGeometry.peekMaxWidth)
        // A call that starts is as wide as the open island: its switch does not move when it opens.
        #expect(geometry.size(.announce(contentHeight: 52)) == CGSize(width: 380, height: 85.5))
        // Open: the panel's width, its rows below the band, never taller than the screen.
        #expect(geometry.size(.open(contentHeight: 120.2)) == CGSize(width: 380, height: 154.5))
        #expect(geometry.size(.open(contentHeight: 5_000)).height == 1107)
    }

    @Test func theCanvasHoldsEveryStateAndNeverChanges() throws {
        let geometry = try #require(air)
        #expect(geometry.canvas == CGSize(width: 396, height: 1107))
        for state: NotchGeometry.State in [
            .compact, .peek(labelWidth: 900), .announce(contentHeight: 90), .open(contentHeight: 5_000),
        ] {
            let frame = geometry.frame(geometry.size(state))
            #expect(frame.width <= geometry.canvas.width && frame.height <= geometry.canvas.height)
        }
    }

    @Test func theWindowHangsCentredOnTheNotchWithItsEars() throws {
        let geometry = try #require(air)
        let compact = geometry.frame(geometry.size(.compact))
        #expect(compact == CGRect(x: 722.5, y: 1073.5, width: 265, height: 33.5))
        #expect(compact.midX == geometry.notch.midX)
        let open = geometry.frame(geometry.size(.open(contentHeight: 120)))
        #expect(open.midX == geometry.notch.midX)
        #expect(open.maxY == 1107)
        // Every state shares its centre and its top: growing the window never moves the island.
        #expect(open.contains(compact))
        // A pointer pushed to the top of the screen is on the island.
        #expect(geometry.holds(CGPoint(x: geometry.notch.midX, y: 1107), size: geometry.size(.compact)))
        #expect(!geometry.holds(CGPoint(x: geometry.notch.midX, y: 1000), size: geometry.size(.compact)))
    }

    @Test func aFileOnItsWayToTheNotchIsSeenBelowIt() throws {
        let geometry = try #require(air)
        // Under the notch's band by up to 48 pt, as wide as the open island (380 pt around the notch).
        #expect(geometry.approaches(CGPoint(x: geometry.notch.midX, y: 1107)))
        #expect(geometry.approaches(CGPoint(x: geometry.notch.midX + 190, y: 1107 - 33.5 - 48)))
        #expect(!geometry.approaches(CGPoint(x: geometry.notch.midX, y: 1107 - 33.5 - 49)))
        #expect(!geometry.approaches(CGPoint(x: geometry.notch.midX + 200, y: 1100)))
    }
}
