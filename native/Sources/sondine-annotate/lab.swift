import AppKit
import SondineAnnotate

/// The annotation lab (ADR 065, « A lab to try the gesture before merging »): a fake call, so
/// the gesture can be tried with nothing recorded but the screen, into the lab's own folder.
/// Development only, not translated, like the flow lab's HUD. Its window stays out of the film,
/// as every Sondine window does.
@MainActor
final class LabController: NSObject, AnnotationSessionDelegate {
    private let root: URL
    private var session: AnnotationSession?
    private let panel: NSPanel
    private let status = NSTextField(labelWithString: "Pas d'appel")
    private let callButton = NSButton(title: "Démarrer l'appel factice", target: nil, action: nil)
    private let penButton = NSButton(title: "Crayon", target: nil, action: nil)
    private let discardButton = NSButton(title: "✕", target: nil, action: nil)
    private let skipButton = NSButton(title: "Passer les 5 min sans rien", target: nil, action: nil)
    private let folderButton = NSButton(title: "Ouvrir le dossier", target: nil, action: nil)
    private let log = NSTextView()
    private var confirmUntil: Date?
    private var clock: Timer?
    private let idleMs: UInt64

    init(root: URL, idleMs: UInt64) {
        self.root = root
        self.idleMs = idleMs
        panel = NSPanel(
            contentRect: NSRect(x: 40, y: 40, width: 420, height: 380),
            styleMask: [.titled, .closable, .utilityWindow, .nonactivatingPanel], backing: .buffered, defer: false
        )
        super.init()
        panel.title = "Labo d'annotation (dev)"
        // The island's level: above the ink while the pen takes the pointer.
        panel.level = NSWindow.Level(rawValue: NSWindow.Level.statusBar.rawValue + 1)
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.isReleasedWhenClosed = false
        panel.becomesKeyOnlyIfNeeded = true
        for (button, action) in [
            (callButton, #selector(toggleCall)), (penButton, #selector(togglePen)),
            (discardButton, #selector(discard)), (skipButton, #selector(skipIdle)), (folderButton, #selector(openFolder)),
        ] {
            button.target = self
            button.action = action
            button.bezelStyle = .rounded
        }
        let help = NSTextField(wrappingLabelWithString: "⌃⌥⌘A pendant l'appel : l'écran est filmé. ⇧ seul pour dessiner, ou ⌃⌥⌘A tenu, ou le crayon. ⌃⌥⌘A encore : fin. Après 5 min sans rien, le film se met en pause ; un trait ou ⌃⌥⌘A le relance, avec les 15 s d'avant.")
        help.font = .systemFont(ofSize: 11)
        help.textColor = .secondaryLabelColor
        status.font = .monospacedDigitSystemFont(ofSize: 13, weight: .semibold)
        log.isEditable = false
        log.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
        let scroll = NSScrollView()
        scroll.documentView = log
        scroll.hasVerticalScroller = true
        log.autoresizingMask = [.width]
        scroll.heightAnchor.constraint(greaterThanOrEqualToConstant: 150).isActive = true
        let row = NSStackView(views: [penButton, discardButton, skipButton])
        let stack = NSStackView(views: [callButton, status, row, help, scroll, folderButton])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 8
        stack.edgeInsets = NSEdgeInsets(top: 12, left: 12, bottom: 12, right: 12)
        panel.contentView = stack
        scroll.widthAnchor.constraint(equalTo: stack.widthAnchor, constant: -24).isActive = true
        refresh()
    }

    func show() {
        panel.orderFrontRegardless()
        note("Dossier : \(root.path(percentEncoded: false))")
    }

    @objc private func toggleCall() {
        if let session {
            session.callEnded()
            self.session = nil
            note("Appel terminé.")
        } else {
            let folder = root.appending(path: callName())
            let session = AnnotationSession(folder: folder, exclusions: FilmExclusions(), idleMs: idleMs)
            session.delegate = self
            self.session = session
            switch session.callStarted() {
            case .ok: note("Appel factice : ⌃⌥⌘A est actif.")
            case .taken: note("⌃⌥⌘A est déjà pris par une autre app.")
            case .refused: note("macOS a refusé ⌃⌥⌘A.")
            }
        }
        refresh()
    }

    @objc private func togglePen() { session?.togglePen() }

    /// ✕, then « Supprimer ? » for 4 s: a second click throws the annotation away (Hex's capsule).
    @objc private func discard() {
        if let until = confirmUntil, until > Date() {
            confirmUntil = nil
            session?.discard()
        } else {
            confirmUntil = Date().addingTimeInterval(4)
        }
        refresh()
    }

    @objc private func skipIdle() { session?.skipIdle() }

    @objc private func openFolder() {
        try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        NSWorkspace.shared.open(root)
    }

    private func callName() -> String {
        let formatter = DateFormatter()
        formatter.dateFormat = "yyyy-MM-dd'T'HH-mm-ss"
        return "call-\(formatter.string(from: Date()))"
    }

    private func refresh() {
        callButton.title = session == nil ? "Démarrer l'appel factice" : "Terminer l'appel factice"
        let state = session?.state ?? .off
        let open: Bool
        switch state {
        case .off:
            status.stringValue = session == nil ? "Pas d'appel" : "Appel en cours · ⌃⌥⌘A pour annoter"
            open = false
        case .buffering:
            status.stringValue = "Appel · les 15 dernières secondes sont gardées"
            open = false
        case let .filming(since, pen):
            status.stringValue = "● \(elapsed(since))\(pen ? " · crayon" : "")"
            open = true
        case let .paused(since):
            status.stringValue = "❚❚ En pause depuis \(elapsed(since))"
            open = true
        }
        penButton.isEnabled = open
        discardButton.isEnabled = open
        discardButton.title = (confirmUntil.map { $0 > Date() } ?? false) ? "Supprimer ?" : "✕"
        skipButton.isEnabled = {
            if case .filming = state { return true }
            return false
        }()
        if open, clock == nil {
            let timer = Timer(timeInterval: 0.5, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.refresh() } }
            RunLoop.main.add(timer, forMode: .common)
            clock = timer
        } else if !open, confirmUntil == nil {
            clock?.invalidate()
            clock = nil
        }
    }

    private func elapsed(_ since: Date) -> String {
        let seconds = max(Int(Date().timeIntervalSince(since)), 0)
        return String(format: "%d:%02d", seconds / 60, seconds % 60)
    }

    private func note(_ line: String) {
        log.textStorage?.append(NSAttributedString(string: line + "\n", attributes: [.font: log.font as Any, .foregroundColor: NSColor.labelColor]))
        log.scrollToEndOfDocument(nil)
    }

    // MARK: AnnotationSessionDelegate

    func sessionChanged(_ state: AnnotationSession.State) { refresh() }

    func annotationSaved(_ record: AnnotationRecord, in folder: URL) {
        let seconds = Double(record.endNs - record.startNs) / 1e9
        note("Annotation \(record.name) · \(String(format: "%.1f", seconds)) s · \(record.pieces.count) morceau(x) · \(record.strokes.count) trait(s)")
        for mark in record.marks { note("  \(mark.id) \(mark.shape.rawValue) : \(mark.description)") }
        for piece in record.pieces where piece.error != nil { note("  ⚠︎ \(piece.file) : \(piece.error ?? "")") }
    }

    func annotationFinished(_ annotation: HexAnnotation, record: AnnotationRecord, in folder: URL) {
        note("  → \(annotation.keyframes.count) image(s) clé(s), planche : \(folder.lastPathComponent)/\(annotation.contactSheet)\(annotation.autocrop.map { " · recadré : \($0.label)" } ?? "")")
    }

    func annotationDiscarded(index: Int) { note("Annotation supprimée.") }

    func sessionFailed(_ failure: AnnotationSession.Failure) { note("⚠︎ \(failure.message)") }
}

/// `sondine-annotate lab --folder <dir> [--idle-ms <ms>]`.
@MainActor
func runLab(folder: URL, idleMs: UInt64) -> Never {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let lab = LabController(root: folder, idleMs: idleMs)
    lab.show()
    withExtendedLifetime(lab) { app.run() }
    exit(0)
}

/// `sondine-annotate lab-demo --folder <dir> [--shot <png>]`: the lab's gesture, scripted, for the
/// checks of ADR 065 without anyone at the Mac: a fake call, ⌃⌥⌘A tapped, a circle and an arrow
/// drawn with ⇧ alone, a click, a stroke held with the key, ⌃⌥⌘A again, the call's end. The key
/// and pointer events are made here and go through the session as the monitors' would; the film
/// and the ink on screen are real. `--shot` saves a screenshot while the ink shows.
@MainActor
func runLabDemo(folder: URL, shot: URL?) -> Never {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    final class Recorder: AnnotationSessionDelegate {
        var saved: AnnotationRecord?
        var finished: HexAnnotation?
        func sessionChanged(_ state: AnnotationSession.State) {}
        func annotationSaved(_ record: AnnotationRecord, in folder: URL) { saved = record }
        func annotationFinished(_ annotation: HexAnnotation, record: AnnotationRecord, in folder: URL) { finished = annotation }
        func annotationDiscarded(index: Int) {}
        func sessionFailed(_ failure: AnnotationSession.Failure) { FileHandle.standardError.write(Data("failed: \(failure.message)\n".utf8)) }
    }
    let recorder = Recorder()
    // The ink shows in the screenshot, not in the film: the film leaves Sondine's windows out.
    let session = AnnotationSession(folder: folder, exclusions: FilmExclusions(), idleMs: FilmSchedule.idlePauseMs, listensToPointer: false, inkInScreenshots: shot != nil)
    session.delegate = recorder
    _ = session.callStarted()
    var steps = demoGesture(session, shot: shot, startUptime: ProcessInfo.processInfo.systemUptime)
    let t = (steps.last?.0 ?? 0) + 1.5
    steps.append((t, { session.callEnded() }))
    for (time, action) in steps {
        DispatchQueue.main.asyncAfter(deadline: .now() + time) { MainActor.assumeIsolated { action() } }
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + t + 8) {
        MainActor.assumeIsolated {
            guard let record = recorder.saved else {
                print("{\"saved\":false}")
                exit(1)
            }
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.sortedKeys]
            struct Summary: Encodable {
                let name: String
                let seconds: Double
                let pieces: [FilmPiece]
                let strokes: Int
                let marks: [String]
                let events: [InteractionEvent]
                let keyframes: [Keyframe]
                let sheet: String?
                let autocrop: String?
            }
            let summary = Summary(
                name: record.name, seconds: Double(record.endNs - record.startNs) / 1e9, pieces: record.pieces,
                strokes: record.strokes.count, marks: record.marks.map { "\($0.shape.rawValue): \($0.description)" }, events: record.events,
                keyframes: recorder.finished?.keyframes ?? [], sheet: recorder.finished?.contactSheet, autocrop: recorder.finished?.autocrop?.label
            )
            print(String(data: (try? encoder.encode(summary)) ?? Data(), encoding: .utf8) ?? "")
            exit(0)
        }
    }
    withExtendedLifetime((session, recorder)) { app.run() }
    exit(0)
}
