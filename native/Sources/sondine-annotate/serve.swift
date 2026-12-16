import AppKit
import SondineAnnotate

// `sondine-annotate serve`: the helper main runs while a call is recorded and the setting is on
// (ADR 065, « What runs when »). Commands come on stdin and events go on stdout, one JSON line
// each (packages/protocol/src/annotate-messages.ts). It exits when stdin closes: the annotation
// going on ends where it is, and a finish in flight gets 20 s to complete.

/// The wire's lines on stdout, one whole line at a time, in the order they were sent.
final class EventWriter: Sendable {
    private let queue = DispatchQueue(label: "annotate.stdout")

    func send(_ event: AnnotateEvent) {
        let line = event.encodedLine()
        // A closed stdout (SIGPIPE ignored) only loses the line: main is gone.
        queue.async { try? FileHandle.standardOutput.write(contentsOf: line) }
    }

    func flush() { queue.sync {} }
}

private func warn(_ message: String) {
    try? FileHandle.standardError.write(contentsOf: Data("sondine-annotate: \(message)\n".utf8))
}

/// One recorded call: its session, and the names its annotations take on the wire.
@MainActor
private final class CallLink: AnnotationSessionDelegate {
    let session: AnnotationSession
    let episodeId: UInt64
    /// `call-42-2026-12-16T12-00-00`, the call's folder under the config folder.
    let callName: String
    weak var owner: ServeController?

    init(session: AnnotationSession, episodeId: UInt64, callName: String) {
        self.session = session
        self.episodeId = episodeId
        self.callName = callName
    }

    /// The call's one annotation (ADR 065).
    var annotationName: String { "\(callName)/\(AnnotationSession.annotationName)" }

    func name(_ record: AnnotationRecord) -> String { "\(callName)/\((record.name as NSString).deletingPathExtension)" }

    func sessionChanged(capturing: Bool) {}

    func annotationStarted(index: Int, startNs: UInt64) {
        owner?.send(.started(annotation: annotationName, episodeId: episodeId, startUs: AnnotateTime.startUs(startNs)))
    }

    func annotationSaved(_ record: AnnotationRecord, in folder: URL) {}

    func annotationFinished(_ annotation: HexAnnotation, record: AnnotationRecord, in folder: URL, final: Bool) {
        owner?.send(.finished(
            annotation: name(record), episodeId: episodeId,
            startUs: AnnotateTime.startUs(record.startNs), endUs: AnnotateTime.endUs(record.endNs), final: final
        ))
        owner?.prune()
    }

    func sessionTrace(_ event: AnnotateTraceEvent, detail: AnnotateTraceDetail?, ms: UInt64?) {
        owner?.send(.trace(event, detail: detail, ms: ms))
    }

    func lastRevision(coming: Bool) {
        owner?.send(.lastRevision(coming: coming))
    }

    func sessionFailed(_ failure: AnnotationSession.Failure) {
        warn(failure.message)
        let reason: AnnotateFailure = switch failure.kind {
        case .screen: .screen
        case .disk: .disk
        case .film: .film
        case .finish: .finish
        }
        owner?.send(.failed(reason, annotation: failure.index.map { _ in annotationName }))
        owner?.prune()
    }
}

@MainActor
final class ServeController {
    /// How long main has to answer a `words-request` before the finish goes on without words.
    static let wordsTimeout: TimeInterval = 10
    /// How long a finish in flight may hold the exit once stdin closed.
    static let exitGrace: TimeInterval = 20

    private let writer = EventWriter()
    /// `serve --demo`, the development app's only: each call plays the lab's gesture, the real
    /// pointer left out (ADR 065's lab).
    private let demo: Bool
    /// `serve --demo --demo-plan key,stroke,…`: instead of the gesture, one trigger every
    /// `demoEvery` seconds of each call (the end-to-end check of several captures in one call).
    private let demoPlan: [String]
    private let demoEvery: Double
    private var folder: URL?
    private(set) var exclusions = FilmExclusions()
    /// The annotation key from the last config; nil when the user unbound it.
    private var shortcut: AnnotateShortcut? = .standard
    /// The draw key from the last config; nil when the user unbound it.
    private var drawKey: DrawKey? = .standard
    private var current: CallLink?
    /// Calls ended whose last annotations are still ending or finishing.
    private var retired: [CallLink] = []
    private var retiredCheck: Timer?
    private var keyStatus: AnnotateKeyStatus = .ok
    private var nextRequest: UInt64 = 1
    private var pendingWords: [UInt64: @MainActor (TranscriptData) -> Void] = [:]
    private var ended = false
    private let callStamp: DateFormatter = {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd'T'HH-mm-ss"
        return formatter
    }()

    func send(_ event: AnnotateEvent) { writer.send(event) }

    init(demo: Bool, demoPlan: [String] = [], demoEvery: Double = 20) {
        self.demo = demo
        self.demoPlan = demoPlan
        self.demoEvery = demoEvery
    }

    func ready(_ screen: ScreenAccess) { send(.ready(screen: screen)) }

    func receive(_ line: Data) {
        let command: AnnotateCommand
        do {
            command = try AnnotateCommand.decode(line: line)
        } catch {
            warn("a line was refused: \(error)")
            return
        }
        switch command {
        case let .config(folder, excludedBundleIds, shortcut, drawKey):
            let url = URL(filePath: folder, directoryHint: .isDirectory)
            do { try FilmFolder.create(url) } catch { warn("the folder could not be made: \(error)") }
            self.folder = url
            // Sondine's own prefix stays (FilmExclusions' default). Read at each capture's start, so a
            // zone added during the call counts from the next capture.
            exclusions = FilmExclusions(bundleIds: Set(excludedBundleIds))
            // The key changes during a call too: its fate is said with the next `call`.
            self.shortcut = shortcut
            self.drawKey = drawKey
            if let session = current?.session {
                keyStatus = Self.status(session.changeShortcut(shortcut))
                session.changeDrawKey(drawKey)
            }
        case let .call(episodeId?):
            if current?.episodeId != episodeId { startCall(episodeId) }
            send(.key(keyStatus))
        case .call(nil):
            endCall()
        case let .words(request, transcript):
            guard let done = pendingWords.removeValue(forKey: request) else {
                warn("words for no request (\(request))")
                return
            }
            done(transcript.transcriptData)
        case let .heard(words):
            current?.session.heard(words)
        case let .forget(startUs):
            for link in [current].compactMap(\.self) + retired { link.session.forget(startUs: startUs) }
        }
    }

    /// stdin closed: the call ends, no words will come, and the helper exits once its finishes are
    /// done, or after `exitGrace`.
    func end() {
        ended = true
        // In the order asked: each revision finishes after the one before, the final one last.
        for request in pendingWords.keys.sorted() { pendingWords[request]?(TranscriptData()) }
        pendingWords = [:]
        endCall()
        let deadline = Date().addingTimeInterval(Self.exitGrace)
        exitWhenDone(deadline)
        let timer = Timer(timeInterval: 0.2, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.exitWhenDone(deadline) } }
        RunLoop.main.add(timer, forMode: .common)
    }

    private func exitWhenDone(_ deadline: Date) {
        guard retired.allSatisfy({ !$0.session.hasWork }) || Date() >= deadline else { return }
        writer.flush()
        exit(0)
    }

    private func startCall(_ episodeId: UInt64) {
        endCall()
        guard let folder else {
            warn("a call before any config: no key")
            keyStatus = .refused
            return
        }
        let callName = "call-\(episodeId)-\(callStamp.string(from: Date()))"
        let session = AnnotationSession(
            folder: folder.appending(path: callName, directoryHint: .isDirectory), exclusions: { [weak self] in self?.exclusions ?? FilmExclusions() },
            shortcut: shortcut,
            drawKey: drawKey, listensToPointer: !demo)
        let link = CallLink(session: session, episodeId: episodeId, callName: callName)
        link.owner = self
        session.delegate = link
        session.transcriptProvider = { [weak self, weak link] record, done in
            guard let self, let link else { return done(TranscriptData()) }
            self.requestWords(annotation: link.name(record), episodeId: episodeId, record: record, done: done)
        }
        current = link
        keyStatus = Self.status(session.callStarted())
        if demo, !demoPlan.isEmpty {
            for (index, kind) in demoPlan.enumerated() {
                // GCD may fire a far timer late (its leeway): each slot takes its times when it
                // comes, so its events say when they really were.
                let offset = 2 + Double(index) * demoEvery
                DispatchQueue.main.asyncAfter(deadline: .now() + offset) { [weak session] in
                    MainActor.assumeIsolated {
                        guard let session else { return }
                        let start = ProcessInfo.processInfo.systemUptime
                        for (time, action) in demoTrigger(session, kind: kind, startUptime: start) {
                            DispatchQueue.main.asyncAfter(deadline: .now() + time) { MainActor.assumeIsolated { action() } }
                        }
                    }
                }
            }
        } else if demo {
            let start = ProcessInfo.processInfo.systemUptime + 2
            for (time, action) in demoGesture(session, shot: nil, startUptime: start) {
                DispatchQueue.main.asyncAfter(deadline: .now() + 2 + time) { MainActor.assumeIsolated { action() } }
            }
        }
    }

    private static func status(_ status: AnnotateKeys.Status) -> AnnotateKeyStatus {
        switch status {
        case .ok: .ok
        case .taken: .taken
        case .refused: .refused
        }
    }

    /// The call's recording ended: its annotation ends, the key goes; the session stays until its
    /// last annotation is finished.
    private func endCall() {
        guard let link = current else { return }
        link.session.callEnded()
        current = nil
        retired.append(link)
        prune()
    }

    private func requestWords(annotation: String, episodeId: UInt64, record: AnnotationRecord, done: @escaping @MainActor (TranscriptData) -> Void) {
        guard !ended else { return done(TranscriptData()) }
        let request = nextRequest
        nextRequest += 1
        pendingWords[request] = done
        // The words come back in ms from `fromUs`, the annotation's start to within a microsecond.
        send(.wordsRequest(
            request: request, annotation: annotation, episodeId: episodeId,
            fromUs: AnnotateTime.startUs(record.startNs), toUs: AnnotateTime.endUs(record.endNs)
        ))
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.wordsTimeout) { [weak self] in
            MainActor.assumeIsolated {
                guard let done = self?.pendingWords.removeValue(forKey: request) else { return }
                warn("no words for request \(request) in \(Int(Self.wordsTimeout)) s: finished without them")
                done(TranscriptData())
            }
        }
    }

    /// Drops the ended calls with nothing left to say; checks again each second while one waits
    /// for its film to stop.
    fileprivate func prune() {
        retired.removeAll { !$0.session.hasWork }
        if retired.isEmpty {
            retiredCheck?.invalidate()
            retiredCheck = nil
        } else if retiredCheck == nil {
            let timer = Timer(timeInterval: 1, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.prune() } }
            RunLoop.main.add(timer, forMode: .common)
            retiredCheck = timer
        }
    }
}

/// `sondine-annotate serve`: an accessory app (no Dock icon) that says `ready`, then reads main's
/// commands until stdin closes.
@MainActor
func runServe(demo: Bool, demoPlan: [String] = [], demoEvery: Double = 20) -> Never {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let controller = ServeController(demo: demo, demoPlan: demoPlan, demoEvery: demoEvery)
    Task { @MainActor in
        controller.ready(await ScreenAccess.probe())
        readLines(
            from: .standardInput,
            maxLength: AnnotateLimits.lineMax,
            onLine: { line in DispatchQueue.main.async { MainActor.assumeIsolated { controller.receive(line) } } },
            onTooLong: { warn("a line over \(AnnotateLimits.lineMax) bytes was dropped") },
            onEnd: { DispatchQueue.main.async { MainActor.assumeIsolated { controller.end() } } }
        )
    }
    withExtendedLifetime(controller) { app.run() }
    exit(0)
}
