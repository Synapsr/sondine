// Ported from Hex (github.com/anomalyco/hex, MIT, Copyright (c) 2026 Christopher Langton):
// src/capture_host.rs and src/capture_host/drawing.rs (the gesture's glue: the shortcut, the key
// held to draw), at commit 2bf034f. The capture at once, the draw key's guards, the pointing
// phrases and one annotation per call are Sondine's (ADR 065, amended 2026-12-16).
// See SondineAnnotate/HEX-LICENSE and UPSTREAM.md.

import AppKit
import SondineAnnotate

/// What the session tells its owner: the lab's HUD, or main's wire (`serve`, ADR 065).
@MainActor
protocol AnnotationSessionDelegate: AnyObject {
    func sessionChanged(capturing: Bool)
    /// The call's annotation began (its first capture), from `startNs` on the continuous clock.
    func annotationStarted(index: Int, startNs: UInt64)
    func annotationSaved(_ record: AnnotationRecord, in folder: URL)
    /// A revision of the call's annotation is finished: its keyframes, sheet and `annotation.json`
    /// in `folder`; `final` once the call ended and none will follow.
    func annotationFinished(_ annotation: HexAnnotation, record: AnnotationRecord, in folder: URL, final: Bool)
    func sessionFailed(_ failure: AnnotationSession.Failure)
    /// For the local diagnostics: what happened, never a word or an image.
    func sessionTrace(_ event: AnnotateTraceEvent, detail: AnnotateTraceDetail?, ms: UInt64?)
    /// Once the call ended: its last revision is being finished (`coming`), or none will be.
    func lastRevision(coming: Bool)
}

extension AnnotationSessionDelegate {
    func annotationStarted(index: Int, startNs: UInt64) {}
    func lastRevision(coming: Bool) {}
    func sessionTrace(_ event: AnnotateTraceEvent, detail: AnnotateTraceDetail?, ms: UInt64?) {}
}

/// One call's annotation (ADR 065, « Capturing at once », then « One annotation per call »):
/// nothing films until the annotation key is pressed, ink flows from the draw key, or a pointing
/// phrase is heard; then the call's display is filmed until `FilmSchedule.quietMs` pass with
/// nothing new. Each capture is a moment of the call's one annotation: a piece of film, its ink,
/// clicks and windows, its keyframes. After each moment the whole annotation is finished again.
/// On the main thread.
@MainActor
final class AnnotationSession {
    /// What went wrong, for the wire's `failed`.
    struct Failure {
        enum Kind { case screen, disk, film, finish }
        let kind: Kind
        let index: Int?
        let message: String
    }

    /// The call's annotation in its call's folder, `annotation-001`; its revisions
    /// `annotation-001-r01`… (each finished in a folder of its own).
    /// The call's annotation in its call's folder, `annotation-001`; its revisions
    /// `annotation-001-r01`… (each finished in a folder of its own). After a `forget`, the next
    /// one takes the next number, so nothing of the forgotten one is taken for it.
    private(set) var annotationIndex = 1
    var annotationName: String { String(format: "annotation-%03d", annotationIndex) }

    func revisionName(_ revision: Int) -> String {
        String(format: "%@-r%02d.json", annotationName, revision)
    }

    weak var delegate: AnnotationSessionDelegate?
    /// Asked, before each finish, for what was said over the annotation (ms from its start); it
    /// answers once. Without one (the lab), the finish has no transcript.
    var transcriptProvider: (@MainActor (AnnotationRecord, @escaping @MainActor (TranscriptData) -> Void) -> Void)?
    let folder: URL
    /// Who the film leaves out, read when each capture starts: a private zone added during the
    /// call counts from the next capture.
    private let exclusions: @MainActor () -> FilmExclusions
    /// False for the scripted demo, so the person at the Mac does not draw in it.
    private let listensToPointer: Bool
    /// The lab's screenshots only: the overlay shareable, so `screencapture` shows the ink.
    private let inkInScreenshots: Bool

    private let keys = AnnotateKeys()
    private let pointer = PointerMonitor()
    private var schedule: FilmSchedule
    private var drawing = Drawing()
    private var gate: DrawGate
    private var drawKey: DrawKey?
    /// The draw key inks now: the pointer's dot shows.
    private var inking = false
    private var overlay: InkOverlay?
    private var tick: Timer?
    private var frame: Timer?
    /// Hex's activity sampler: the cursor, and the window list when due, while a capture runs.
    private var activity: Timer?
    private var windowRequest = false
    private var scenes = SceneWatch()
    private let finishQueue = DispatchQueue(label: "annotate.finish", qos: .utility)

    /// The call's annotation, from its first capture.
    private var annotation: CallAnnotation?
    /// The capture under way.
    private var capture: Capture?
    /// Captures ended, waiting for their piece of film.
    private var closing: [Capture] = []
    /// What the next trigger is, for the trace: set before each `.trigger`.
    private var trigger = AnnotateTraceDetail.key
    /// Why the capture under way ends, for the trace.
    private var ending = AnnotateTraceDetail.quiet
    /// Where a stroke that starts a capture began, so its first points have their time.
    private var strokeStart: TimeInterval?
    /// Revisions published and not finished yet: waiting for their words, or in the finish.
    private var finishing = 0
    private var lifted: [(stroke: Stroke, at: TimeInterval)] = []
    private var glowStart: TimeInterval?

    /// The call's one annotation: its clock, ink, windows and stills over every moment. Each moment
    /// films the display under the pointer as it starts; the record names the first one's.
    private final class CallAnnotation {
        let startUptime: TimeInterval
        let startTicks: UInt64
        /// The start on the continuous clock, as `started` told it.
        var startNs: UInt64 = 0
        /// The first moment's display, the record's.
        let display: CGRect
        let displayId: CGDirectDisplayID
        var recorder: InkRecorder
        var windowLog = WindowLog()
        var apps: [Int32: AppMeta] = [:]
        /// Every moment's stills, thinned to Hex's budget.
        var stills: [RgbaFrame] = []
        /// Its moments' pieces of film.
        var pieces: [FilmPiece] = []
        /// The latest film's clock pair and the latest capture's end.
        var clock: ClockPair?
        var endTicks: UInt64 = 0
        var revision = 0
        /// `started` was said.
        var announced = false
        /// The words of the last revision that had some: a later one asked without an answer (the
        /// call ended, main gone, a timeout) keeps them rather than none (ADR 065).
        var transcript = TranscriptData()

        init(displayId: CGDirectDisplayID, startUptime: TimeInterval) {
            self.displayId = displayId
            display = CGDisplayBounds(displayId)
            self.startUptime = startUptime
            // The start's host ticks, back from now by the time since `startUptime`.
            let back = max(ProcessInfo.processInfo.systemUptime - startUptime, 0)
            startTicks = mach_absolute_time() - HostTime.fromNanos(UInt64(back * 1e9)).ticks
            recorder = InkRecorder(target: InkTarget(x: display.minX, y: display.minY, width: display.width, height: display.height))
        }

        func ms(_ uptime: TimeInterval) -> UInt64 { UInt64(max(uptime - startUptime, 0) * 1_000) }
    }

    /// One capture: a moment of the call's annotation, on the display under the pointer as it began.
    private final class Capture {
        let film: ScreenFilm
        let startUptime = ProcessInfo.processInfo.systemUptime
        let displayId: CGDirectDisplayID
        let display: CGRect
        var piece: FilmPiece?
        var ended = false
        /// Started by a stroke that may still be voided (a click, a scroll, typing) or not be ink:
        /// then nothing of it is kept.
        var provisional = false
        var dropped = false
        var stills: [RgbaFrame] = []

        init(film: ScreenFilm, displayId: CGDirectDisplayID) {
            self.film = film
            self.displayId = displayId
            display = CGDisplayBounds(displayId)
        }

        var target: TargetFrame {
            let pixels = CGDisplayCopyDisplayMode(displayId).map { Double($0.pixelWidth) } ?? display.width * 2
            return TargetFrame(x: display.minX, y: display.minY, width: display.width, height: display.height, scale: pixels / max(display.width, 1))
        }

        var inkTarget: InkTarget { InkTarget(x: display.minX, y: display.minY, width: display.width, height: display.height) }
    }

    /// The pieces' numbers, only ever up: a capture thrown away never frees its number, so no
    /// piece of film is written over another, nor removed in its place.
    private var pieceNumber = 0

    /// The annotation key; nil when the user unbound it.
    private var shortcut: AnnotateShortcut?
    /// Between `callStarted` and `callEnded`: the keys exist.
    private var callOn = false

    init(
        folder: URL, exclusions: @escaping @MainActor () -> FilmExclusions, shortcut: AnnotateShortcut? = .standard, drawKey: DrawKey? = .standard,
        quietMs: UInt64 = FilmSchedule.quietMs, listensToPointer: Bool = true, inkInScreenshots: Bool = false
    ) {
        self.folder = folder
        self.shortcut = shortcut
        self.drawKey = drawKey
        self.listensToPointer = listensToPointer
        self.inkInScreenshots = inkInScreenshots
        self.exclusions = exclusions
        schedule = FilmSchedule(quietMs: quietMs)
        gate = DrawGate(key: drawKey ?? .standard)
        keys.onKey = { [weak self] key, pressed, at in self?.key(key, pressed: pressed, atUptime: at) }
        pointer.onInput = { [weak self] input, uptime in self?.pointerInput(input, uptime: uptime) }
    }

    /// A capture under way, ending, or finishing: the session still has something to say.
    var hasWork: Bool { capture != nil || !closing.isEmpty || finishing > 0 }

    var capturing: Bool { schedule.capturing }

    // MARK: The call

    /// A recorded call began: the keys exist from now on, and the pointer is watched for the draw key.
    func callStarted() -> AnnotateKeys.Status {
        try? FilmFolder.create(folder)
        callOn = true
        let status = registerAnnotate()
        if listensToPointer, drawKey != nil { pointer.start() }
        startWatchingModifiers()
        delegate?.sessionChanged(capturing: capturing)
        return status
    }

    /// The modifiers read 20 times a second during the call (`CGEventSourceFlagsState`, no
    /// permission, a few µs each): the draw key's release is seen even when the pointer does not
    /// move, so a key left from a chord (⌃ after ⌃⌥⌘A) never draws without a new press.
    private var modifierWatch: Timer?

    private func startWatchingModifiers() {
        guard listensToPointer, modifierWatch == nil else { return }
        let timer = Timer(timeInterval: 0.05, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                guard self.callOn, self.drawKey != nil else {
                    self.modifierWatch?.invalidate()
                    self.modifierWatch = nil
                    return
                }
                self.gate.observe(heldNow())
            }
        }
        // Some slack: the wakeups, not the reads (1.4 µs each), are its cost.
        timer.tolerance = 0.02
        RunLoop.main.add(timer, forMode: .common)
        modifierWatch = timer
    }

    /// The user chose another key, or none, during the call: the old one goes at once.
    func changeShortcut(_ shortcut: AnnotateShortcut?) -> AnnotateKeys.Status {
        guard shortcut != self.shortcut || !keys.isRegistered(.annotate) else { return .ok }
        self.shortcut = shortcut
        keys.unregister(.annotate)
        return callOn ? registerAnnotate() : .ok
    }

    /// The user chose another draw key, or none, during the call.
    func changeDrawKey(_ key: DrawKey?) {
        guard key != drawKey else { return }
        drawKey = key
        gate = DrawGate(key: key ?? .standard, heldAtStart: true)
        if callOn, listensToPointer, key != nil || capture != nil { pointer.start() } else if capture == nil { pointer.stop() }
        // A key chosen during the call: its release is watched from now on.
        if callOn, key != nil { startWatchingModifiers() }
    }

    /// Without a key, nothing is registered and nothing failed.
    private func registerAnnotate() -> AnnotateKeys.Status {
        guard let shortcut else { return .ok }
        return keys.registerAnnotate(shortcut)
    }

    /// The call's recording ended: the capture ends, the keys and the pointer go, and the call's
    /// annotation is finished one last time (`final`).
    func callEnded() {
        callOn = false
        send(.end)
        keys.close()
        pointer.stop()
        // No capture left to end: the last revision is said again as the final one, or none comes.
        if capture == nil, closing.isEmpty, !finalSent {
            if let annotation, annotation.revision > 0 { publishRevision(final: true) } else { sayLast(coming: false) }
        }
    }

    /// The last revision's fate was said, once per call.
    private var lastSaid = false

    /// Once the call ended, says whether its last revision comes: main keeps the helper's input
    /// open for its words until then.
    private func sayLast(coming: Bool) {
        guard !callOn, !lastSaid else { return }
        lastSaid = true
        delegate?.lastRevision(coming: coming)
    }

    // MARK: Triggers

    /// Words the live model read on the call's microphone: a pointing phrase heard lately starts a
    /// capture or keeps it going. A phrase older than `heardFreshMs` (a backlog) does nothing.
    func heard(_ words: [PointingPhrase.Word], nowUs: UInt64 = ClockPair.now().continuousNanos(HostTime(ticks: mach_absolute_time())) / 1_000) {
        guard callOn else { return }
        let fresh = PointingPhrase.ends(in: words).filter { end in
            end > lastPhraseEndUs && (nowUs < end || (nowUs - end) / 1_000 <= Self.heardFreshMs)
        }
        guard let last = fresh.max() else { return }
        lastPhraseEndUs = last
        delegate?.sessionTrace(.phraseHeard, detail: nil, ms: nowUs > last ? (nowUs - last) / 1_000 : 0)
        deliberate(.phrase)
    }

    /// How old a heard phrase may be and still start a capture: the live text's delay and a margin.
    static let heardFreshMs: UInt64 = 10_000
    private var lastPhraseEndUs: UInt64 = 0

    /// The call's annotation forgotten in Sondine (its stretch erased, its removed card past any
    /// ⌘Z, ADR 065): a capture under way ends, writing nothing; everything held of it goes (its
    /// stills, ink, windows, pieces on disk); a next moment starts a new annotation. Another
    /// start (an annotation since begun afresh) is not this one.
    func forget(startUs: UInt64) {
        guard let annotation, AnnotateTime.startUs(annotation.startNs) == startUs else { return }
        if let capture {
            capture.dropped = true
            capture.provisional = false
            ending = .end
            send(.end)
        }
        for ending in closing { ending.dropped = true }
        for piece in annotation.pieces { try? FileManager.default.removeItem(at: folder.appending(path: piece.file)) }
        // Revisions of it being finished: their output goes as they end.
        forgottenStarts.insert(annotation.startNs)
        if self.annotation === annotation { self.annotation = nil }
        annotationIndex += 1
        lifted = []
        pointer.setPolling(false)
        delegate?.sessionTrace(.captureDropped, detail: .end, ms: nil)
    }

    /// Starts of annotations forgotten during this call: a revision of one finished late is removed.
    private var forgottenStarts: Set<UInt64> = []

    /// The lab's shortcut through the quiet: the capture ends now.
    func skipQuiet() {
        guard case let .capturing(_, last) = schedule.state else { return }
        send(.tick, atMs: last + schedule.quietMs)
    }

    /// What the scripted strokes are drawn with: the draw key held alone (⌃ by default).
    var scriptedDrawKey: Modifiers { (drawKey ?? .standard).heldAlone }

    /// The lab's scripted gestures (`lab-demo`): the same paths as the key and the pointer, a key
    /// at the time the script meant it.
    func simulate(key: AnnotateKeys.Key, pressed: Bool, atUptime: Double? = nil) {
        self.key(key, pressed: pressed, atUptime: atUptime)
    }
    /// A pointer event at the time the script meant it (`atUptime`), as a real event carries its own.
    func simulate(pointer input: PointerInput, atUptime: Double? = nil) {
        pointerInput(input, uptime: atUptime ?? ProcessInfo.processInfo.systemUptime, scripted: true)
    }

    /// A trigger the user meant (the key, a phrase): it starts a capture or keeps one going, and a
    /// capture a stroke started is kept from then on.
    private func deliberate(_ kind: AnnotateTraceDetail) {
        guard callOn || capture != nil else { return }
        trigger = kind
        send(.trigger)
        if let capture, capture.provisional {
            capture.provisional = false
            announce()
        }
    }

    /// The key at its event's time (`keyEventMs`): a short press stays short however late it is
    /// handled. A press captures; held past `drawHoldMs`, the pointer draws until it comes up.
    private func key(_ key: AnnotateKeys.Key, pressed: Bool, atUptime: Double?) {
        let now = keyEventMs(eventUptime: atUptime, handledUptime: ProcessInfo.processInfo.systemUptime)
        guard key == .annotate else { return }
        if pressed {
            let started = !schedule.capturing
            // Its chord may hold the draw key (⌃ of ⌃⌥⌘A): that ⌃ never draws until it comes up.
            gate.waitForRelease()
            deliberate(.key)
            // The key, unlike a stroke or a phrase, is a deliberate act: the edge glows as in Hex.
            if started, capture != nil { glowStart = ProcessInfo.processInfo.systemUptime }
            drawing.keyDown(now: now)
            startFrames()
            // Drawing starts once the key has been held past the hold.
            DispatchQueue.main.asyncAfter(deadline: .now() + Double(drawHoldMs) / 1_000 + 0.01) { [weak self] in
                self?.updatePointerTaking()
            }
            return
        }
        if drawing.keyUp(now: now) { endStroke() }
        updatePointerTaking()
    }

    private func pointerInput(_ input: PointerInput, uptime: TimeInterval, scripted: Bool = false) {
        let now = UInt64(max(uptime, 0) * 1_000)
        let keyDraws = drawing.drawing(now: now)
        var verdict = DrawVerdict.idle
        if let drawKey {
            let held = heldModifiers(input)
            // When the key went down and the last keystroke, asked only while the key is held.
            let down = drawKey.state(held).key
            // Typing is read from the keyboard itself (HID): the session's count also holds the
            // key-downs apps post (Discord, a paste, a utility's shortcut), which refused a first
            // ⇧ in Téo's fifth test. Those are only said. The modifiers' count is the keyboard's too.
            // The key's own press: the keyboard's when the keyboard holds the key; the session's
            // only when it does not (a modifier an app posted: Universal Control, Screen Sharing, a
            // KVM, the Accessibility Keyboard), whose keystrokes are then typing (`drawPressTimes`).
            let live = down && !scripted
            let times = drawPressTimes(
                keyboardHolds: live && drawKey.state(heldNow(.hidSystemState)).key,
                hidKeyDown: live ? eventAge(.flagsChanged, now: now, source: .hidSystemState) : nil,
                sessionKeyDown: live ? eventAge(.flagsChanged, now: now) : nil,
                hidKeystroke: live ? eventAge(.keyDown, now: now, source: .hidSystemState) : nil,
                sessionKeystroke: live ? eventAge(.keyDown, now: now) : nil
            )
            verdict = gate.step(
                .of(input, buttonsDown: !scripted && NSEvent.pressedMouseButtons != 0), held: held, now: now,
                keyDownAt: times.keyDownAt, lastKeystrokeAt: times.lastKeystrokeAt,
                flagsCount: scripted ? nil : UInt64(CGEventSource.counterForEventType(.hidSystemState, eventType: .flagsChanged)),
                postedKeystrokeAt: times.postedKeystrokeAt
            )
            if let note = gate.note, let detail = AnnotateTraceDetail(rawValue: note.rawValue) {
                // How long after the press the keystroke came; never which key.
                delegate?.sessionTrace(.drawKey, detail: detail, ms: gate.keystrokeGapMs)
            }
        }
        if verdict == .cancel { cancelStroke() }
        inking = verdict == .ink
        // Ink flowing with no capture: the capture starts now, so the stroke itself is filmed.
        // After the call ended nothing starts: its last revision may already be said.
        if inking, capture == nil, callOn, listensToPointer || scripted {
            strokeStart = uptime
            trigger = .stroke
            send(.trigger)
            capture?.provisional = true
            strokeStart = nil
        }
        if let annotation, capture != nil {
            record(input, in: annotation, ink: inking || keyDraws, keyDraws: keyDraws, uptime: uptime)
        }
        if inking || keyDraws || !lifted.isEmpty { startFrames() }
    }

    /// An event during a capture: ink, clicks, drags and scrolls, as Hex records them.
    private func record(_ input: PointerInput, in annotation: CallAnnotation, ink: Bool, keyDraws: Bool, uptime: TimeInterval) {
        let tMs = annotation.ms(uptime)
        let event: InkInput?
        switch input {
        case let .button(down, right, x, y, _):
            // While the key draws, a click is ink, as Hex's `as_pen`; otherwise a click.
            event = down ? .buttonDown(tMs: tMs, x: x, y: y, right: right, shiftOnly: keyDraws) : .buttonUp(tMs: tMs, x: x, y: y, right: right, shiftOnly: keyDraws)
        case let .moved(x, y, _), let .modifiersChanged(x, y, _):
            event = .move(tMs: tMs, x: x, y: y, shiftOnly: ink)
        case let .scroll(x, y, dx, dy):
            event = dx != 0 || dy != 0 ? .scroll(tMs: tMs, x: x, y: y, dx: dx, dy: dy) : nil
        }
        guard let event else { return }
        let wasDrawing = annotation.recorder.live != nil
        let before = annotation.recorder.strokes.count
        annotation.recorder.handle(event)
        let nowDrawing = annotation.recorder.live != nil
        let ended = annotation.recorder.strokes.count > before
        if ended, let stroke = annotation.recorder.strokes.last {
            lifted.append((stroke, ProcessInfo.processInfo.systemUptime))
        }
        pointer.setPolling(nowDrawing && listensToPointer)
        if nowDrawing, !wasDrawing {
            windowRequest = true
            if capture?.provisional != true {
                trigger = .stroke
                send(.trigger)
            }
        } else if case .buttonDown = event {
            windowRequest = true
        }
        // The stroke that started the capture ended: kept if it is ink, else nothing was meant.
        if wasDrawing, !nowDrawing, let capture, capture.provisional {
            if ended {
                capture.provisional = false
                announce()
                send(.trigger)
            } else {
                dropCapture()
            }
        }
    }

    private func cancelStroke() {
        annotation?.recorder.discardLive()
        pointer.setPolling(false)
        // A press that started the capture was a click, a scroll or typing: nothing is kept.
        if capture?.provisional == true { dropCapture() }
    }

    /// The capture under way is thrown away: its film is deleted once it comes, nothing is added.
    private func dropCapture() {
        guard let capture else { return }
        capture.dropped = true
        capture.provisional = false
        ending = .end
        send(.end)
    }

    private func endStroke() {
        pointer.setPolling(false)
        guard let annotation else { return }
        let before = annotation.recorder.strokes.count
        annotation.recorder.endStroke(atMs: annotation.ms(ProcessInfo.processInfo.systemUptime))
        if annotation.recorder.strokes.count > before, let stroke = annotation.recorder.strokes.last {
            lifted.append((stroke, ProcessInfo.processInfo.systemUptime))
        }
        pointer.setPolling(false)
    }

    private func updatePointerTaking() {
        overlay?.setTakesPointer(schedule.capturing && drawing.drawing(now: nowMs))
    }

    private var nowMs: UInt64 { UInt64(ProcessInfo.processInfo.systemUptime * 1_000) }

    /// `started`, once per call, when its first capture is kept.
    private func announce() {
        guard let annotation, !annotation.announced else { return }
        annotation.announced = true
        delegate?.annotationStarted(index: 1, startNs: annotation.startNs)
    }

    // MARK: The schedule

    private func send(_ event: FilmSchedule.Event, atMs override: UInt64? = nil) {
        // Why the capture under way would end now; a dropped capture's `.end` says it too.
        if capture?.dropped != true { ending = event == .end ? .end : .quiet }
        let actions = schedule.handle(event, atMs: override ?? nowMs)
        guard !actions.isEmpty else { return }
        for action in actions {
            switch action {
            case .startCapture: startFilm()
            case .annotationStarted: beginCapture()
            case .annotationEnded: endCapture()
            case .stopCapture: break
            }
        }
        // The film of the capture under way, or of the one just ended.
        (capture?.film ?? closing.last?.film)?.perform(actions)
        if !schedule.capturing {
            tick?.invalidate()
            tick = nil
            drawing.reset()
            updatePointerTaking()
            if drawKey == nil || !callOn { pointer.stop() }
        }
        delegate?.sessionChanged(capturing: schedule.capturing)
    }

    private func startFilm() {
        // Core lets an empty call folder go once it took what it holds.
        try? FilmFolder.create(folder)
        // Each moment films the display under the pointer: the stroke that starts it is drawn there.
        let displayId = displayUnderPointer()
        let made = FilmRef()
        pieceNumber += 1
        let name = String(format: "%@-m%02d.mp4", annotationName, pieceNumber)
        let film = ScreenFilm(folder: folder, pieceName: name, exclusions: exclusions(), displayId: displayId) { [weak self] event in
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    guard let self, let film = made.film else { return }
                    self.filmEvent(event, from: film)
                }
            }
        }
        made.film = film
        capture = Capture(film: film, displayId: displayId)
        if tick == nil {
            let timer = Timer(timeInterval: 1, repeats: true) { [weak self] _ in
                MainActor.assumeIsolated {
                    guard let self else { return }
                    // A stroke under way keeps the capture open, however long it is drawn.
                    if self.annotation?.recorder.live != nil || self.drawing.drawing(now: self.nowMs) { self.send(.drawing) }
                    self.send(.tick)
                }
            }
            RunLoop.main.add(timer, forMode: .common)
            tick = timer
        }
    }

    private func beginCapture() {
        guard let capture else { return }
        if annotation == nil {
            // The call's first moment: a stroke's capture starts where the stroke began.
            annotation = CallAnnotation(displayId: capture.displayId, startUptime: strokeStart ?? capture.startUptime)
        }
        guard let annotation else { return }
        // The ink lands on this moment's display: its strokes are normalized to it.
        annotation.recorder.target = capture.inkTarget
        // Its stills are timed from the annotation's start.
        capture.film.beginStills(atTicks: annotation.startTicks)
        if annotation.clock == nil {
            annotation.clock = capture.film.clock
            annotation.startNs = capture.film.clock.continuousNanos(HostTime(ticks: annotation.startTicks))
        }
        if trigger != .stroke { announce() }
        scenes = SceneWatch()
        showOverlay(on: capture.display)
        if listensToPointer { pointer.start() }
        startFrames()
        let sampler = Timer(timeInterval: Double(WindowLog.tickMs) / 1_000, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.sampleActivity(final: false) }
        }
        RunLoop.main.add(sampler, forMode: .common)
        activity = sampler
        sampleActivity(final: false)
        delegate?.sessionTrace(.captureStart, detail: trigger, ms: nil)
    }

    private func endCapture() {
        guard let capture, let annotation else { return }
        sampleActivity(final: true)
        activity?.invalidate()
        activity = nil
        delegate?.sessionTrace(capture.dropped ? .captureDropped : .captureEnd, detail: ending, ms: UInt64((ProcessInfo.processInfo.systemUptime - capture.startUptime) * 1_000))
        // A stroke under way ends with the moment. One that started the capture and is not ink
        // when it ends leaves nothing; if it is, the moment is kept and said.
        if annotation.recorder.live != nil {
            if capture.dropped { annotation.recorder.discardLive() } else {
                let before = annotation.recorder.strokes.count
                endStroke()
                if capture.provisional, annotation.recorder.strokes.count > before {
                    capture.provisional = false
                    announce()
                }
            }
        }
        if capture.provisional {
            capture.provisional = false
            capture.dropped = true
        }
        capture.ended = true
        if capture.dropped { forget(capture, in: annotation) } else { annotation.endTicks = mach_absolute_time() }
        drawing.reset()
        capture.stills = capture.film.takeStills()
        self.capture = nil
        closing.append(capture)
        settle()
    }

    /// A capture thrown away leaves nothing: its strokes, clicks, windows and cursor go; the
    /// call's annotation it began, with nothing kept yet, goes too, so the next capture starts
    /// it afresh, at its own time.
    private func forget(_ capture: Capture, in annotation: CallAnnotation) {
        let from = annotation.ms(capture.startUptime)
        annotation.recorder.drop(from: from)
        annotation.windowLog.drop(from: from)
        let kept = annotation.pieces.isEmpty && !annotation.announced && !closing.contains { !$0.dropped }
        if kept, self.annotation === annotation { self.annotation = nil }
    }

    private func showOverlay(on display: CGRect) {
        if overlay?.display != display {
            overlay?.hide()
            overlay = InkOverlay(display: display, shareable: inkInScreenshots)
        }
        overlay?.show()
    }

    private func filmEvent(_ event: ScreenFilmEvent, from film: ScreenFilm) {
        let owner = capture?.film === film ? capture : closing.first { $0.film === film }
        switch event {
        case let .piece(piece):
            owner?.piece = piece
            delegate?.sessionTrace(.piece, detail: nil, ms: piece.durationMs)
            settle()
        case let .still(still):
            if let owner, owner === capture, scenes.changed(still) { send(.sceneChange) }
        case let .failed(message):
            // A refused grant shows as a stream that would not start.
            let kind: Failure.Kind = CGPreflightScreenCaptureAccess() ? .film : .screen
            delegate?.sessionFailed(Failure(kind: kind, index: 1, message: message))
        case let .streamStarted(ms):
            delegate?.sessionTrace(.streamStart, detail: nil, ms: ms)
        case let .streamStopped(result):
            if let error = result.error, case .ancillary = error {
                delegate?.sessionFailed(Failure(kind: .film, index: 1, message: error.message))
            }
            settle(force: owner)
        case .annotationStarted, .annotationEnded:
            break
        }
    }

    /// Takes each ended capture once its piece is in (`force` when its stream stopped and no piece
    /// will come): a moment more for the call's annotation, finished again; or nothing, when the
    /// capture was dropped or has no film.
    private func settle(force: Capture? = nil) {
        var grew = false
        // Told once `closing` is settled: the delegate reads `hasWork`, which reads `closing`
        // (reading it while `removeAll` holds it aborted the helper).
        var noFilm: [Failure.Kind] = []
        closing.removeAll { capture in
            guard capture.ended, capture.piece != nil || capture === force else { return false }
            let piece = capture.piece
            guard !capture.dropped, let piece, hasFilm([piece], in: folder), let annotation else {
                if let piece { try? FileManager.default.removeItem(at: folder.appending(path: piece.file)) }
                if !capture.dropped {
                    // No film (the stream never started, Screen Recording withdrawn): no moment.
                    noFilm.append(CGPreflightScreenCaptureAccess() ? .film : .screen)
                }
                // A call's annotation whose only capture went: the next one starts afresh.
                if let annotation = self.annotation, annotation.pieces.isEmpty, !annotation.announced, self.capture == nil { self.annotation = nil }
                return true
            }
            annotation.pieces.append(piece)
            annotation.clock = capture.film.clock
            annotation.stills = thinned(annotation.stills + capture.stills)
            grew = true
            return true
        }
        for kind in noFilm {
            delegate?.sessionTrace(.noFilm, detail: kind == .screen ? .screen : .film, ms: nil)
            delegate?.sessionFailed(Failure(kind: kind, index: 1, message: "the capture has no film: nothing is kept"))
        }
        guard grew else {
            if !callOn, capture == nil, closing.isEmpty, !finalSent {
                if let annotation, annotation.revision > 0 { publishRevision(final: true) } else { sayLast(coming: false) }
            }
            return
        }
        publishRevision(final: !callOn && capture == nil && closing.isEmpty)
    }

    /// The final revision was published: none follows.
    private var finalSent = false

    /// The call's annotation, every moment so far, written and finished again.
    private func publishRevision(final: Bool) {
        guard let annotation, let clock = annotation.clock else {
            if final { sayLast(coming: false) }
            return
        }
        annotation.revision += 1
        // The first moment's display, as its film saw it; each piece names its own.
        let display = annotation.pieces.first?.display ?? FilmDisplay(
            id: annotation.displayId,
            frame: FilmRect(x: annotation.display.minX, y: annotation.display.minY, width: annotation.display.width, height: annotation.display.height),
            scale: Double(NSScreen.screens.first { cocoaFrame(annotation.display).equalTo($0.frame) }?.backingScaleFactor ?? 2)
        )
        let ink = annotation.recorder.snapshot()
        let record = AnnotationRecord(
            name: revisionName(annotation.revision),
            startNs: annotation.startNs,
            endNs: clock.continuousNanos(HostTime(ticks: annotation.endTicks)),
            display: display, pieces: annotation.pieces, strokes: ink.strokes, events: ink.events,
            windows: annotation.windowLog.windows, cursor: annotation.windowLog.cursor
        )
        do {
            try FilmFolder.create(folder)
            try record.publish(in: folder)
            // Said final once it is written: a failed write leaves the next end to try again.
            if final {
                finalSent = true
                sayLast(coming: true)
            }
            delegate?.annotationSaved(record, in: folder)
        } catch {
            delegate?.sessionFailed(Failure(kind: isOutOfSpace(error) ? .disk : .finish, index: 1, message: "the annotation was not written: \(error)"))
            if final { sayLast(coming: false) }
            return
        }
        let input = FinishInput(record: record, filmFolder: folder, stills: annotation.stills, windows: annotation.windowLog.windows, cursor: annotation.windowLog.cursor)
        finishing += 1
        if let transcriptProvider {
            transcriptProvider(record) { [weak self, weak annotation] transcript in
                var input = input
                // No words this time (asked after main went, or none in time): the last ones.
                if transcript.words.isEmpty, transcript.segments.isEmpty, let annotation {
                    input.transcript = annotation.transcript
                } else {
                    input.transcript = transcript
                    annotation?.transcript = transcript
                }
                self?.finish(input, final: final)
            }
        } else {
            finish(input, final: final)
        }
    }

    /// Keyframes, autocrop, ink, sheet and manifest, off the main thread (Hex's finish), one
    /// revision after the other.
    private func finish(_ input: FinishInput, final: Bool) {
        let folder = folder
        finishQueue.async { [weak self] in
            do {
                let annotation = try AnnotationFinish.run(input)
                DispatchQueue.main.async {
                    MainActor.assumeIsolated {
                        guard let self else { return }
                        self.finishing -= 1
                        let output = AnnotationFinish.folder(for: input.record, in: folder)
                        // Forgotten while it finished: its keyframes, sheet and record go; main
                        // still hears it ended (core refuses it as forgotten).
                        if self.forgottenStarts.contains(input.record.startNs) {
                            try? FileManager.default.removeItem(at: output)
                            try? FileManager.default.removeItem(at: folder.appending(path: input.record.name))
                        }
                        self.delegate?.annotationFinished(annotation, record: input.record, in: output, final: final)
                    }
                }
            } catch {
                let kind: Failure.Kind = isOutOfSpace(error) ? .disk : .finish
                let message = "the annotation's keyframes were not made: \(error)"
                DispatchQueue.main.async {
                    MainActor.assumeIsolated {
                        guard let self else { return }
                        self.finishing -= 1
                        self.delegate?.sessionFailed(Failure(kind: kind, index: 1, message: message))
                    }
                }
            }
        }
    }

    /// Hex's activity sampler: the cursor every tick, the window list when due (at the start,
    /// after ink starts or a click, when the frontmost app changes, every 500 ms while the
    /// cursor moves, every 2 s otherwise) and once more at the end.
    private func sampleActivity(final: Bool) {
        guard let annotation, let capture else { return }
        let tMs = annotation.ms(ProcessInfo.processInfo.systemUptime)
        let target = capture.target
        let (x, y) = listensToPointer ? currentPointer() : annotation.recorder.pointer
        annotation.windowLog.recordCursor(at: tMs, xPt: x - target.x, yPt: y - target.y, frame: target)
        let front = frontmostExternalPid()
        let point = SIMD2(x, y)
        guard final || annotation.windowLog.isDue(at: tMs, requested: windowRequest, frontPid: front, cursor: point) else { return }
        windowRequest = false
        let started = ProcessInfo.processInfo.systemUptime
        let windows = snapshotWindows(frame: target, dock: dockRect(frame: target), excluded: [], frontmostPid: front, cache: &annotation.apps)
        annotation.windowLog.record(at: tMs, windows: windows, frontPid: front, cursor: point, costMs: (ProcessInfo.processInfo.systemUptime - started) * 1_000)
    }

    // MARK: The ink on screen

    private func startFrames() {
        guard frame == nil else { return }
        let timer = Timer(timeInterval: 1.0 / 60, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.drawFrame() }
        }
        RunLoop.main.add(timer, forMode: .common)
        frame = timer
    }

    private func drawFrame() {
        guard let overlay else {
            frame?.invalidate()
            frame = nil
            return
        }
        let now = ProcessInfo.processInfo.systemUptime
        let size = InkPoint(Float(overlay.display.width), Float(overlay.display.height))
        func onScreen(_ stroke: Stroke) -> [InkPoint] { stroke.normalizedPoints.map { InkPoint($0[0], $0[1]) * size } }
        var scene = InkScene()
        lifted.removeAll { now - $0.at > Double(inkHoldMs + inkFadeMs) / 1_000 }
        for (stroke, at) in lifted {
            scene.strokes.append((onScreen(stroke), inkAlpha(ageMs: UInt64((now - at) * 1_000))))
        }
        let live = capture == nil ? nil : annotation?.recorder.live
        if let live { scene.strokes.append((onScreen(live), 1)) }
        if inking || drawing.drawing(now: nowMs) {
            let (x, y) = currentPointer()
            scene.tip = InkPoint(Float(x - overlay.display.minX), Float(y - overlay.display.minY))
        }
        if let glowStart { scene.glow = startGlow(ms: Float((now - glowStart) * 1_000)) }
        overlay.draw(scene)
        // Nothing to draw and nothing coming: stop ticking until the next input.
        if scene.isEmpty, live == nil, lifted.isEmpty, (glowStart.map { now - $0 > 1.2 } ?? true) {
            glowStart = nil
            frame?.invalidate()
            frame = nil
        }
    }
}

/// Every moment's stills, within Hex's budget (`candidateBudgetBytes`): past it, every other
/// one goes, oldest first in effect, as Hex thins its buffer.
private func thinned(_ stills: [RgbaFrame]) -> [RgbaFrame] {
    var kept = stills
    while kept.reduce(0, { $0 + $1.rgba.count }) > candidateBudgetBytes, kept.count > 1 {
        kept = kept.enumerated().filter { $0.offset % 2 == 0 || $0.offset == kept.count - 1 }.map(\.element)
    }
    return kept
}

/// Which film an event comes from, set once the film exists.
private final class FilmRef: @unchecked Sendable {
    weak var film: ScreenFilm?
}

/// The modifiers an event was made with: its own flags, sides and Fn included; a scroll's are the
/// session's state now (`heldNow`).
private func heldModifiers(_ input: PointerInput) -> Modifiers {
    switch input {
    case let .button(_, _, _, _, held), let .moved(_, _, held), let .modifiersChanged(_, _, held): held
    case .scroll: heldNow()
    }
}

/// When the last event of `type` happened, in ms on the uptime clock, from
/// `CGEventSourceSecondsSinceLastEventType`: the system's own count, which says when, never which
/// key, and needs no permission. Nil when it has no answer.
private func eventAge(_ type: CGEventType, now: UInt64, source: CGEventSourceStateID = .combinedSessionState) -> UInt64? {
    let seconds = CGEventSource.secondsSinceLastEventType(source, eventType: type)
    guard seconds.isFinite, seconds >= 0 else { return nil }
    // Long ago (a month and more, or never since boot): before anything.
    let ms = UInt64(min(seconds, 3e6) * 1_000)
    return now > ms ? now - ms : 0
}

/// No room left on the disk, as Foundation or POSIX says it.
private func isOutOfSpace(_ error: Error) -> Bool {
    let error = error as NSError
    if error.domain == NSCocoaErrorDomain, error.code == NSFileWriteOutOfSpaceError { return true }
    if error.domain == NSPOSIXErrorDomain, error.code == Int(ENOSPC) { return true }
    if let underlying = error.userInfo[NSUnderlyingErrorKey] as? Error { return isOutOfSpace(underlying) }
    return false
}
