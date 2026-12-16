// Ported from Hex (github.com/anomalyco/hex, MIT, Copyright (c) 2026 Christopher Langton):
// src/capture_host.rs and src/capture_host/drawing.rs (the gesture's glue: the shortcut, the key
// held to draw), at commit 2bf034f. The capture at once, the draw key's guards and the pointing
// phrases are Sondine's (ADR 065, amended 2026-12-16).
// See SondineAnnotate/HEX-LICENSE and UPSTREAM.md.

import AppKit
import SondineAnnotate

/// What the session tells its owner: the lab's HUD, or main's wire (`serve`, ADR 065).
@MainActor
protocol AnnotationSessionDelegate: AnyObject {
    func sessionChanged(capturing: Bool)
    /// An annotation began (its number in the call), filmed from `startNs` on the continuous clock.
    func annotationStarted(index: Int, startNs: UInt64)
    func annotationSaved(_ record: AnnotationRecord, in folder: URL)
    /// The finish wrote its keyframes, sheet and `annotation.json`.
    func annotationFinished(_ annotation: HexAnnotation, record: AnnotationRecord, in folder: URL)
    func sessionFailed(_ failure: AnnotationSession.Failure)
    /// For the local diagnostics: what happened, never a word or an image.
    func sessionTrace(_ event: AnnotateTraceEvent, detail: AnnotateTraceDetail?, ms: UInt64?)
}

extension AnnotationSessionDelegate {
    func annotationStarted(index: Int, startNs: UInt64) {}
    func sessionTrace(_ event: AnnotateTraceEvent, detail: AnnotateTraceDetail?, ms: UInt64?) {}
}

/// One call's captures (ADR 065, « Capturing at once »): nothing films until the annotation key is
/// pressed, a stroke is drawn with the draw key, or a pointing phrase is heard; then the display
/// under the pointer is filmed until `FilmSchedule.quietMs` pass with nothing new. Each capture is
/// one annotation. On the main thread.
@MainActor
final class AnnotationSession {
    /// What went wrong, for the wire's `failed`: which annotation, when one is concerned.
    struct Failure {
        enum Kind { case screen, disk, film, finish }
        let kind: Kind
        let index: Int?
        let message: String
    }

    /// An annotation's name in its call's folder, `annotation-001`: its record and its folder's.
    static func annotationName(_ index: Int) -> String {
        (AnnotationRecord.fileName(index) as NSString).deletingPathExtension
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

    /// A stroke drawn before any capture, the capture under way, and those ended waiting for
    /// their film.
    private var ledger = CaptureLedger<Open>()
    private var current: Open? { ledger.current }
    private var prepared: Open? { ledger.prepared }
    private var index = 0
    /// What the next trigger is, for the trace: set before each `.trigger`.
    private var trigger = AnnotateTraceDetail.key
    /// Why the capture under way ends, for the trace.
    private var ending = AnnotateTraceDetail.quiet
    /// Annotations written and not finished yet: waiting for their words, or in the finish.
    private var finishing = 0
    private var lifted: [(stroke: Stroke, at: TimeInterval)] = []
    private var glowStart: TimeInterval?

    private final class Open {
        let startUptime: TimeInterval
        let startTicks: UInt64
        /// Its number in the call, once it is a capture.
        var index = 0
        /// The start on the continuous clock, as `started` told it.
        var startNs: UInt64 = 0
        let display: CGRect
        let displayId: CGDirectDisplayID
        var recorder: InkRecorder
        var film: ScreenFilm?
        /// The film's clock pair, kept once the film is gone.
        var clock: ClockPair?
        var piece: FilmPiece?
        var ended: (strokes: [Stroke], events: [InteractionEvent], endTicks: UInt64)?
        var windowLog = WindowLog()
        var apps: [Int32: AppMeta] = [:]
        var stills: [RgbaFrame] = []
        var target: TargetFrame {
            let pixels = CGDisplayCopyDisplayMode(displayId).map { Double($0.pixelWidth) } ?? display.width * 2
            return TargetFrame(x: display.minX, y: display.minY, width: display.width, height: display.height, scale: pixels / max(display.width, 1))
        }

        init(displayId: CGDirectDisplayID, startUptime: TimeInterval = ProcessInfo.processInfo.systemUptime) {
            self.displayId = displayId
            display = CGDisplayBounds(displayId)
            self.startUptime = startUptime
            startTicks = mach_absolute_time()
            recorder = InkRecorder(target: InkTarget(x: display.minX, y: display.minY, width: display.width, height: display.height))
        }

        func ms(_ uptime: TimeInterval) -> UInt64 { UInt64(max(uptime - startUptime, 0) * 1_000) }
    }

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
    var hasWork: Bool { current != nil || !ledger.closing.isEmpty || finishing > 0 }

    var capturing: Bool { schedule.capturing }

    // MARK: The call

    /// A recorded call began: the keys exist from now on, and the pointer is watched for the draw key.
    func callStarted() -> AnnotateKeys.Status {
        try? FilmFolder.create(folder)
        callOn = true
        let status = registerAnnotate()
        if listensToPointer, drawKey != nil { pointer.start() }
        delegate?.sessionChanged(capturing: capturing)
        return status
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
        dropPrepared()
        if callOn, listensToPointer, key != nil || current != nil { pointer.start() } else if current == nil { pointer.stop() }
    }

    /// Without a key, nothing is registered and nothing failed.
    private func registerAnnotate() -> AnnotateKeys.Status {
        guard let shortcut else { return .ok }
        return keys.registerAnnotate(shortcut)
    }

    /// The call's recording ended: the capture ends, the keys and the pointer go.
    func callEnded() {
        callOn = false
        dropPrepared()
        send(.end)
        keys.close()
        pointer.stop()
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
        trigger = .phrase
        send(.trigger)
    }

    /// How old a heard phrase may be and still start a capture: the live text's delay and a margin.
    static let heardFreshMs: UInt64 = 10_000
    private var lastPhraseEndUs: UInt64 = 0

    /// The lab's shortcut through the quiet: the capture ends now.
    func skipQuiet() {
        guard case let .capturing(_, last) = schedule.state else { return }
        send(.tick, atMs: last + schedule.quietMs)
    }

    /// The lab's scripted gestures (`lab-demo`): the same paths as the key and the pointer, a key
    /// at the time the script meant it.
    func simulate(key: AnnotateKeys.Key, pressed: Bool, atUptime: Double? = nil) {
        self.key(key, pressed: pressed, atUptime: atUptime)
    }
    func simulate(pointer input: PointerInput) { pointerInput(input, uptime: ProcessInfo.processInfo.systemUptime, scripted: true) }

    /// The key at its event's time (`keyEventMs`): a short press stays short however late it is
    /// handled. A press captures; held past `drawHoldMs`, the pointer draws until it comes up.
    private func key(_ key: AnnotateKeys.Key, pressed: Bool, atUptime: Double?) {
        let now = keyEventMs(eventUptime: atUptime, handledUptime: ProcessInfo.processInfo.systemUptime)
        guard key == .annotate else { return }
        if pressed {
            let started = !schedule.capturing
            trigger = .key
            send(.trigger)
            // The key, unlike a stroke or a phrase, is a deliberate act: the edge glows as in Hex.
            if started, current != nil { glowStart = ProcessInfo.processInfo.systemUptime }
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
            verdict = gate.step(
                .of(input, buttonsDown: !scripted && NSEvent.pressedMouseButtons != 0), held: held, now: now,
                keyDownAt: down && !scripted ? eventAge(.flagsChanged, now: now) : nil,
                lastKeystrokeAt: down && !scripted ? eventAge(.keyDown, now: now) : nil,
                flagsCount: scripted ? nil : UInt64(CGEventSource.counterForEventType(.combinedSessionState, eventType: .flagsChanged))
            )
        }
        if verdict == .cancel { cancelStroke() }
        inking = verdict == .ink
        let ink = inking || keyDraws
        if let open = current {
            record(input, in: open, ink: ink, keyDraws: keyDraws, uptime: uptime)
        } else if listensToPointer || scripted {
            prepare(input, ink: ink, uptime: uptime)
        }
        if inking || keyDraws || !lifted.isEmpty { startFrames() }
    }

    /// An event during a capture: ink, clicks, drags and scrolls, as Hex records them.
    private func record(_ input: PointerInput, in open: Open, ink: Bool, keyDraws: Bool, uptime: TimeInterval) {
        let tMs = open.ms(uptime)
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
        let wasDrawing = open.recorder.live != nil
        let before = open.recorder.strokes.count
        open.recorder.handle(event)
        let nowDrawing = open.recorder.live != nil
        if open.recorder.strokes.count > before, let stroke = open.recorder.strokes.last {
            lifted.append((stroke, ProcessInfo.processInfo.systemUptime))
        }
        pointer.setPolling(nowDrawing && listensToPointer)
        if nowDrawing, !wasDrawing {
            windowRequest = true
            trigger = .stroke
            send(.trigger)
        } else if case .buttonDown = event {
            windowRequest = true
        }
    }

    /// An event with no capture under way: a stroke of the draw key is drawn, and becomes a capture
    /// when it ends as real ink. Clicks and scrolls are not kept: nothing is filmed.
    private func prepare(_ input: PointerInput, ink: Bool, uptime: TimeInterval) {
        let point: (x: Double, y: Double)
        switch input {
        case let .moved(x, y, _), let .modifiersChanged(x, y, _): point = (x, y)
        case .button, .scroll: return
        }
        if ink {
            let open = prepared ?? Open(displayId: displayUnderPointer(), startUptime: uptime)
            if prepared == nil {
                ledger.prepare(open)
                showOverlay(on: open.display)
            }
            open.recorder.handle(.move(tMs: open.ms(uptime), x: point.x, y: point.y, shiftOnly: true))
            pointer.setPolling(listensToPointer)
            return
        }
        guard let open = prepared else { return }
        pointer.setPolling(false)
        open.recorder.handle(.move(tMs: open.ms(uptime), x: point.x, y: point.y, shiftOnly: false))
        guard let stroke = open.recorder.strokes.last else {
            ledger.dropPrepared()
            return
        }
        lifted.append((stroke, ProcessInfo.processInfo.systemUptime))
        // A real stroke: the capture starts, with this stroke as its first (the ledger takes it).
        trigger = .stroke
        send(.trigger)
    }

    private func cancelStroke() {
        current?.recorder.discardLive()
        dropPrepared()
        pointer.setPolling(false)
    }

    private func dropPrepared() {
        ledger.dropPrepared()
    }

    private func endStroke() {
        guard let open = current else { return }
        let before = open.recorder.strokes.count
        open.recorder.endStroke(atMs: open.ms(ProcessInfo.processInfo.systemUptime))
        if open.recorder.strokes.count > before, let stroke = open.recorder.strokes.last {
            lifted.append((stroke, ProcessInfo.processInfo.systemUptime))
        }
        pointer.setPolling(false)
    }

    private func updatePointerTaking() {
        overlay?.setTakesPointer(schedule.capturing && drawing.drawing(now: nowMs))
    }

    private var nowMs: UInt64 { UInt64(ProcessInfo.processInfo.systemUptime * 1_000) }

    // MARK: The schedule

    private func send(_ event: FilmSchedule.Event, atMs override: UInt64? = nil) {
        ending = event == .end ? .end : .quiet
        let actions = schedule.handle(event, atMs: override ?? nowMs)
        guard !actions.isEmpty else { return }
        for action in actions {
            switch action {
            case .startCapture: startFilm()
            case .annotationStarted: beginAnnotation()
            case .annotationEnded: endAnnotation()
            case .stopCapture: break
            }
        }
        // The film of the capture under way, or of the one just ended.
        (current?.film ?? ledger.closing.last?.film)?.perform(actions)
        if !schedule.capturing {
            tick?.invalidate()
            tick = nil
            drawing.reset()
            updatePointerTaking()
            if drawKey == nil || !callOn { pointer.stop() }
        }
        delegate?.sessionChanged(capturing: schedule.capturing)
    }

    private var startingFilm: ScreenFilm?

    private func startFilm() {
        // Core lets an empty call folder go once it adopted the call's annotations so far.
        try? FilmFolder.create(folder)
        let name = AnnotationSession.annotationName(index + 1)
        let made = FilmRef()
        let film = ScreenFilm(folder: folder, pieceName: "\(name).mp4", exclusions: exclusions()) { [weak self] event in
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    guard let self, let film = made.film else { return }
                    self.filmEvent(event, from: film)
                }
            }
        }
        made.film = film
        startingFilm = film
        if tick == nil {
            let timer = Timer(timeInterval: 1, repeats: true) { [weak self] _ in
                MainActor.assumeIsolated {
                    guard let self else { return }
                    // A stroke under way keeps the capture open, however long it is drawn.
                    if self.current?.recorder.live != nil || self.drawing.drawing(now: self.nowMs) { self.send(.drawing) }
                    self.send(.tick)
                }
            }
            RunLoop.main.add(timer, forMode: .common)
            tick = timer
        }
    }

    private func beginAnnotation() {
        index += 1
        // A stroke under way (or just ended) is the capture's first; it is taken once.
        let open = ledger.begin { Open(displayId: displayUnderPointer()) }
        open.index = index
        open.film = startingFilm
        startingFilm = nil
        // Its stills are timed from its own start, the stroke's when one began it.
        open.film?.beginStills(atTicks: open.startTicks)
        // The film's clock; the stroke that started it may be a moment older than the film.
        open.clock = open.film?.clock
        open.startNs = (open.clock ?? ClockPair.now()).continuousNanos(HostTime(ticks: open.startTicks))
        scenes = SceneWatch()
        showOverlay(on: open.display)
        if listensToPointer { pointer.start() }
        startFrames()
        let sampler = Timer(timeInterval: Double(WindowLog.tickMs) / 1_000, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.sampleActivity(final: false) }
        }
        RunLoop.main.add(sampler, forMode: .common)
        activity = sampler
        sampleActivity(final: false)
        delegate?.annotationStarted(index: open.index, startNs: open.startNs)
        delegate?.sessionTrace(.captureStart, detail: trigger, ms: nil)
    }

    private func endAnnotation() {
        guard let open = current else { return }
        sampleActivity(final: true)
        activity?.invalidate()
        activity = nil
        delegate?.sessionTrace(.captureEnd, detail: ending, ms: open.ms(ProcessInfo.processInfo.systemUptime))
        let (strokes, events) = open.recorder.finish()
        ledger.end()
        open.ended = (strokes, events, mach_absolute_time())
        drawing.reset()
        open.stills = open.film?.takeStills() ?? []
        settle()
    }

    private func showOverlay(on display: CGRect) {
        if overlay?.display != display {
            overlay?.hide()
            overlay = InkOverlay(display: display, shareable: inkInScreenshots)
        }
        overlay?.show()
    }

    private func filmEvent(_ event: ScreenFilmEvent, from film: ScreenFilm) {
        let owner = ledger.item { $0.film === film }
        switch event {
        case let .piece(piece):
            owner?.piece = piece
            delegate?.sessionTrace(.piece, detail: nil, ms: piece.durationMs)
            settle()
        case let .still(still):
            if owner === current, current != nil, scenes.changed(still) { send(.sceneChange) }
        case let .failed(message):
            // A refused grant shows as a stream that would not start.
            let kind: Failure.Kind = CGPreflightScreenCaptureAccess() ? .film : .screen
            delegate?.sessionFailed(Failure(kind: kind, index: owner?.index, message: message))
        case let .streamStopped(result):
            if let error = result.error, case .ancillary = error {
                delegate?.sessionFailed(Failure(kind: .film, index: owner?.index, message: error.message))
            }
            owner?.film = nil
            settle(force: owner)
        case let .streamStarted(ms):
            delegate?.sessionTrace(.streamStart, detail: nil, ms: ms)
        case .annotationStarted, .annotationEnded:
            break
        }
    }

    /// Writes each ended capture once its piece is in; `force` when its stream stopped and no piece
    /// will come.
    private func settle(force: Open? = nil) {
        ledger.settle { open in
            guard let ended = open.ended, open.piece != nil || open === force else { return false }
            // No film (the stream never started, Screen Recording withdrawn): no annotation.
            guard let clock = open.clock, hasFilm(open.piece.map { [$0] } ?? [], in: folder) else {
                if let piece = open.piece { try? FileManager.default.removeItem(at: folder.appending(path: piece.file)) }
                let kind: Failure.Kind = CGPreflightScreenCaptureAccess() ? .film : .screen
                delegate?.sessionTrace(.noFilm, detail: kind == .screen ? .screen : .film, ms: nil)
                delegate?.sessionFailed(Failure(kind: kind, index: open.index, message: "the capture has no film: nothing is kept"))
                return true
            }
            let display = FilmDisplay(
                id: open.displayId,
                frame: FilmRect(x: open.display.minX, y: open.display.minY, width: open.display.width, height: open.display.height),
                scale: Double(NSScreen.screens.first { cocoaFrame(open.display).equalTo($0.frame) }?.backingScaleFactor ?? 2)
            )
            let record = AnnotationRecord(
                name: AnnotationRecord.fileName(open.index),
                startNs: open.startNs,
                endNs: clock.continuousNanos(HostTime(ticks: ended.endTicks)),
                display: display, pieces: open.piece.map { [$0] } ?? [], strokes: ended.strokes, events: ended.events,
                windows: open.windowLog.windows, cursor: open.windowLog.cursor
            )
            do {
                try FilmFolder.create(folder)
                try record.publish(in: folder)
                delegate?.annotationSaved(record, in: folder)
            } catch {
                delegate?.sessionFailed(Failure(kind: isOutOfSpace(error) ? .disk : .finish, index: open.index, message: "the annotation was not written: \(error)"))
                return true
            }
            let input = FinishInput(record: record, filmFolder: folder, stills: open.stills, windows: open.windowLog.windows, cursor: open.windowLog.cursor)
            let index = open.index
            finishing += 1
            if let transcriptProvider {
                transcriptProvider(record) { [weak self] transcript in
                    var input = input
                    input.transcript = transcript
                    self?.finish(input, index: index)
                }
            } else {
                finish(input, index: index)
            }
            return true
        }
    }

    /// Keyframes, autocrop, ink, sheet and manifest, off the main thread (Hex's finish).
    private func finish(_ input: FinishInput, index: Int) {
        let folder = folder
        finishQueue.async { [weak self] in
            do {
                let annotation = try AnnotationFinish.run(input)
                DispatchQueue.main.async {
                    MainActor.assumeIsolated {
                        guard let self else { return }
                        self.finishing -= 1
                        self.delegate?.annotationFinished(annotation, record: input.record, in: AnnotationFinish.folder(for: input.record, in: folder))
                    }
                }
            } catch {
                let kind: Failure.Kind = isOutOfSpace(error) ? .disk : .finish
                let message = "the annotation's keyframes were not made: \(error)"
                DispatchQueue.main.async {
                    MainActor.assumeIsolated {
                        guard let self else { return }
                        self.finishing -= 1
                        self.delegate?.sessionFailed(Failure(kind: kind, index: index, message: message))
                    }
                }
            }
        }
    }

    /// Hex's activity sampler: the cursor every tick, the window list when due (at the start,
    /// after ink starts or a click, when the frontmost app changes, every 500 ms while the
    /// cursor moves, every 2 s otherwise) and once more at the end.
    private func sampleActivity(final: Bool) {
        guard let open = current else { return }
        let tMs = open.ms(ProcessInfo.processInfo.systemUptime)
        let target = open.target
        let (x, y) = listensToPointer ? currentPointer() : open.recorder.pointer
        open.windowLog.recordCursor(at: tMs, xPt: x - target.x, yPt: y - target.y, frame: target)
        let front = frontmostExternalPid()
        let point = SIMD2(x, y)
        guard final || open.windowLog.isDue(at: tMs, requested: windowRequest, frontPid: front, cursor: point) else { return }
        windowRequest = false
        let started = ProcessInfo.processInfo.systemUptime
        let windows = snapshotWindows(frame: target, dock: dockRect(frame: target), excluded: [], frontmostPid: front, cache: &open.apps)
        open.windowLog.record(at: tMs, windows: windows, frontPid: front, cursor: point, costMs: (ProcessInfo.processInfo.systemUptime - started) * 1_000)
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
        let live = current?.recorder.live ?? prepared?.recorder.live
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
private func eventAge(_ type: CGEventType, now: UInt64) -> UInt64? {
    let seconds = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: type)
    guard seconds.isFinite, seconds >= 0, seconds < 3_600 else { return nil }
    let ms = UInt64(seconds * 1_000)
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
