// Ported from Hex (github.com/anomalyco/hex, MIT, Copyright (c) 2026 Christopher Langton):
// src/capture_host.rs and src/capture_host/drawing.rs (the gesture's glue: the shortcut,
// `as_pen`, the debounce), at commit 2bf034f.
// See SondineAnnotate/HEX-LICENSE and UPSTREAM.md.

import AppKit
import SondineAnnotate

/// What the session tells its owner: the lab's HUD, or main's wire (`serve`, ADR 065).
@MainActor
protocol AnnotationSessionDelegate: AnyObject {
    func sessionChanged(_ state: AnnotationSession.State)
    /// An annotation began (its number in the call), filmed from `startNs` on the continuous clock.
    func annotationStarted(index: Int, startNs: UInt64)
    func annotationSaved(_ record: AnnotationRecord, in folder: URL)
    /// The finish wrote its keyframes, sheet and `annotation.json`.
    func annotationFinished(_ annotation: HexAnnotation, record: AnnotationRecord, in folder: URL)
    func annotationDiscarded(index: Int)
    func sessionFailed(_ failure: AnnotationSession.Failure)
}

extension AnnotationSessionDelegate {
    func annotationStarted(index: Int, startNs: UInt64) {}
}

/// One call's annotations: the gesture (Hex's drawing machine and pure ⇧), the ink on screen, the
/// film's schedule and stream, and what each annotation leaves. On the main thread.
@MainActor
final class AnnotationSession {
    enum State: Equatable {
        case off
        case buffering
        case filming(since: Date, pen: Bool)
        case paused(since: Date)
    }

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
    private let exclusions: FilmExclusions
    private let idleMs: UInt64
    /// False for the scripted demo, so the person at the Mac does not draw in it.
    private let listensToPointer: Bool
    /// The lab's screenshots only: the overlay shareable, so `screencapture` shows the ink.
    private let inkInScreenshots: Bool

    private let keys = AnnotateKeys()
    private let pointer = PointerMonitor()
    private var film: ScreenFilm?
    private var schedule: FilmSchedule
    private var drawing = Drawing()
    private var translator = PointerTranslator()
    private var recorder: InkRecorder?
    private var overlay: InkOverlay?
    private var tick: Timer?
    private var frame: Timer?
    /// Hex's activity sampler: the cursor, and the window list when due, while an annotation is open.
    private var activity: Timer?
    private var windowRequest = false
    private let finishQueue = DispatchQueue(label: "annotate.finish", qos: .utility)

    /// The open annotation.
    private var current: Open?
    /// Annotations ended, waiting for their last pieces.
    private var closing: [Open] = []
    private var index = 0
    /// Annotations written and not finished yet: waiting for their words, or in the finish.
    private var finishing = 0
    private var lifted: [(stroke: Stroke, at: TimeInterval)] = []
    private var glowStart: TimeInterval?

    private final class Open {
        let index: Int
        let startUptime: TimeInterval
        let startTicks: UInt64
        /// The start on the continuous clock, as `started` told it.
        var startNs: UInt64 = 0
        let started: Date
        let display: CGRect
        let displayId: CGDirectDisplayID
        var pieces: [FilmPiece] = []
        var expected = 0
        var ended: (strokes: [Stroke], events: [InteractionEvent], endTicks: UInt64)?
        var discarded = false
        var windowLog = WindowLog()
        var apps: [Int32: AppMeta] = [:]
        var stills: [RgbaFrame] = []
        var target: TargetFrame {
            let pixels = CGDisplayCopyDisplayMode(displayId).map { Double($0.pixelWidth) } ?? display.width * 2
            return TargetFrame(x: display.minX, y: display.minY, width: display.width, height: display.height, scale: pixels / max(display.width, 1))
        }

        init(index: Int, displayId: CGDirectDisplayID) {
            self.index = index
            self.displayId = displayId
            display = CGDisplayBounds(displayId)
            startUptime = ProcessInfo.processInfo.systemUptime
            startTicks = mach_absolute_time()
            started = Date()
        }
    }

    /// The annotation key; nil when the user unbound it (no key, no annotation).
    private var shortcut: AnnotateShortcut?
    /// Between `callStarted` and `callEnded`: the key exists.
    private var callOn = false

    init(
        folder: URL, exclusions: FilmExclusions, shortcut: AnnotateShortcut? = .standard, idleMs: UInt64 = FilmSchedule.idlePauseMs,
        listensToPointer: Bool = true, inkInScreenshots: Bool = false
    ) {
        self.folder = folder
        self.shortcut = shortcut
        self.listensToPointer = listensToPointer
        self.inkInScreenshots = inkInScreenshots
        self.exclusions = exclusions
        self.idleMs = idleMs
        schedule = FilmSchedule(idleMs: idleMs)
        keys.onKey = { [weak self] key, pressed, at in self?.key(key, pressed: pressed, atUptime: at) }
        pointer.onInput = { [weak self] input, uptime in self?.pointerInput(input, uptime: uptime) }
    }

    /// An annotation open, ending, or finishing: the session still has something to say.
    var hasWork: Bool { current != nil || !closing.isEmpty || finishing > 0 }

    var penIsOn: Bool { drawing.penIsOn }

    var state: State {
        switch schedule.state {
        case .off: .off
        case .buffering: .buffering
        case .filming: .filming(since: current?.started ?? Date(), pen: drawing.penIsOn)
        case let .paused(since): .paused(since: current?.started.addingTimeInterval(Double(since) / 1_000) ?? Date())
        }
    }

    // MARK: The call

    /// A recorded call began: the key exists from now on.
    func callStarted() -> AnnotateKeys.Status {
        try? FilmFolder.create(folder)
        callOn = true
        let status = registerAnnotate()
        delegate?.sessionChanged(state)
        return status
    }

    /// The user chose another key, or none, during the call: the old one goes at once.
    func changeShortcut(_ shortcut: AnnotateShortcut?) -> AnnotateKeys.Status {
        guard shortcut != self.shortcut || !keys.isRegistered(.annotate) else { return .ok }
        self.shortcut = shortcut
        keys.unregister(.annotate)
        return callOn ? registerAnnotate() : .ok
    }

    /// Without a key, nothing is registered and nothing failed.
    private func registerAnnotate() -> AnnotateKeys.Status {
        guard let shortcut else { return .ok }
        return keys.registerAnnotate(shortcut)
    }

    /// The call's recording ended: the annotation ends, the stream and the key go.
    func callEnded() {
        callOn = false
        send(.callEnded)
        keys.close()
        tick?.invalidate()
        tick = nil
    }

    // MARK: Gestures

    func togglePen() {
        guard schedule.annotationOpen else { return }
        let transition = drawing.setPen(!drawing.penIsOn, armed: true)
        if transition.endStroke { endStroke() }
        if drawing.penIsOn { keys.registerEscape() } else { keys.unregister(.escape) }
        updatePointerTaking()
        delegate?.sessionChanged(state)
    }

    /// ✕ confirmed: the annotation ends and nothing of it is kept.
    func discard() {
        guard let open = current else { return }
        open.discarded = true
        send(.endAnnotation)
    }

    /// The lab's shortcut through the 5 minutes of nothing.
    func skipIdle() {
        guard case let .filming(last) = schedule.state else { return }
        send(.tick, atMs: last + idleMs)
    }

    /// The lab's scripted gestures (`lab-demo`): the same paths as the key and the pointer, a key
    /// at the time the script meant it.
    func simulate(key: AnnotateKeys.Key, pressed: Bool, atUptime: Double? = nil) {
        self.key(key, pressed: pressed, atUptime: atUptime)
    }
    func simulate(pointer input: PointerInput) { pointerInput(input, uptime: ProcessInfo.processInfo.systemUptime) }

    /// The key at its event's time (`keyEventMs`): a tap stays a tap however late it is handled.
    private func key(_ key: AnnotateKeys.Key, pressed: Bool, atUptime: Double?) {
        let now = keyEventMs(eventUptime: atUptime, handledUptime: ProcessInfo.processInfo.systemUptime)
        switch key {
        case .escape:
            guard pressed else { return }
            if drawing.exit(armed: schedule.annotationOpen, now: now) { endStroke() }
            keys.unregister(.escape)
            updatePointerTaking()
            delegate?.sessionChanged(state)
        case .annotate:
            if schedule.annotationOpen {
                if pressed {
                    drawing.keyDown(now: now)
                    // Drawing starts once the key has been held past the hold.
                    DispatchQueue.main.asyncAfter(deadline: .now() + Double(drawHoldMs) / 1_000 + 0.01) { [weak self] in
                        self?.updatePointerTaking()
                    }
                    return
                }
                let (up, end) = drawing.keyUp(now: now)
                if end { endStroke() }
                updatePointerTaking()
                // Presses within 400 ms of the start are ignored (Hex's shortcut debounce).
                if up == .tap, let open = current, Double(now) / 1_000 - open.startUptime >= 0.4 {
                    send(.keyTap)
                }
            } else if !pressed {
                // Filming starts when the key comes up, as in Hex.
                send(.keyTap)
            }
        }
    }

    private func pointerInput(_ input: PointerInput, uptime: TimeInterval) {
        guard schedule.annotationOpen, let open = current, var recorder else { return }
        let tMs = UInt64(max(uptime - open.startUptime, 0) * 1_000)
        let now = nowMs
        let event: InkInput?
        if drawing.drawing(armed: true, now: now) {
            // While drawing, every pointer event draws as if ⇧ alone were held (Hex's `as_pen`).
            switch input {
            case let .button(down, right, x, y, _):
                if !right, drawing.penButton(down: down, armed: true, now: now) { endStroke() }
                event = down ? .buttonDown(tMs: tMs, x: x, y: y, right: right, shiftOnly: true) : .buttonUp(tMs: tMs, x: x, y: y, right: right, shiftOnly: true)
            case let .moved(x, y, _), let .modifiersChanged(x, y, _):
                event = .move(tMs: tMs, x: x, y: y, shiftOnly: drawing.inking(armed: true, now: now))
            case .scroll:
                event = translator.translate(tMs: tMs, input)
            }
        } else {
            event = translator.translate(tMs: tMs, input)
        }
        guard let event else { return }
        let wasDrawing = recorder.live != nil
        let before = recorder.strokes.count
        recorder.handle(event)
        let nowDrawing = recorder.live != nil
        if recorder.strokes.count > before, let stroke = recorder.strokes.last {
            lifted.append((stroke, ProcessInfo.processInfo.systemUptime))
        }
        self.recorder = recorder
        pointer.setPolling(nowDrawing && listensToPointer)
        if nowDrawing, !wasDrawing {
            windowRequest = true
            send(.stroke)
        } else {
            switch event {
            case .buttonDown: windowRequest = true
            case .buttonUp, .scroll: send(.activity)
            default: break
            }
        }
        startFrames()
    }

    private func endStroke() {
        guard var recorder else { return }
        let before = recorder.strokes.count
        recorder.endStroke(atMs: current.map { UInt64(max(ProcessInfo.processInfo.systemUptime - $0.startUptime, 0) * 1_000) } ?? 0)
        if recorder.strokes.count > before, let stroke = recorder.strokes.last {
            lifted.append((stroke, ProcessInfo.processInfo.systemUptime))
        }
        self.recorder = recorder
        pointer.setPolling(false)
    }

    private func updatePointerTaking() {
        overlay?.setTakesPointer(drawing.drawing(armed: schedule.annotationOpen, now: nowMs))
    }

    private var nowMs: UInt64 { UInt64(ProcessInfo.processInfo.systemUptime * 1_000) }

    // MARK: The schedule

    private func send(_ event: FilmSchedule.Event, atMs override: UInt64? = nil) {
        let actions = schedule.handle(event, atMs: override ?? scheduleMs)
        guard !actions.isEmpty else { return }
        for action in actions {
            switch action {
            case .annotationStarted: beginAnnotation()
            case .annotationEnded: endAnnotation()
            case .openPiece, .exportBuffer: current?.expected += 1
            default: break
            }
        }
        if actions.contains(.startStream(fps: FilmPlan.filmingFps)) { startFilm() }
        film?.perform(actions)
        if actions.contains(.closePiece) || actions.contains(.setRate(fps: FilmPlan.bufferFps)) {
            // Pausing puts the pen down and lifts any stroke.
            drawing.reset()
            keys.unregister(.escape)
            updatePointerTaking()
        }
        if actions.contains(.stopStream) {
            overlay?.hide()
            overlay = nil
        }
        delegate?.sessionChanged(state)
    }

    /// Milliseconds on the schedule's clock: since the call's first annotation began.
    private var scheduleMs: UInt64 { nowMs }

    private func startFilm() {
        let film = ScreenFilm(folder: folder, exclusions: exclusions) { [weak self] event in
            DispatchQueue.main.async { MainActor.assumeIsolated { self?.filmEvent(event) } }
        }
        self.film = film
        if tick == nil {
            let timer = Timer(timeInterval: 1, repeats: true) { [weak self] _ in
                MainActor.assumeIsolated { self?.send(.tick) }
            }
            RunLoop.main.add(timer, forMode: .common)
            tick = timer
        }
    }

    private func beginAnnotation() {
        index += 1
        let open = Open(index: index, displayId: displayUnderPointer())
        // The film's clock when it runs; before the call's first stream, both clocks now.
        open.startNs = (film?.clock ?? ClockPair.now()).continuousNanos(HostTime(ticks: open.startTicks))
        let display = open.display
        current = open
        recorder = InkRecorder(target: InkTarget(x: display.minX, y: display.minY, width: display.width, height: display.height))
        translator = PointerTranslator(shiftHeld: NSEvent.modifierFlags.contains(.shift))
        drawing.reset()
        lifted = []
        if overlay?.display != display {
            overlay?.hide()
            overlay = InkOverlay(display: display, shareable: inkInScreenshots)
        }
        overlay?.show()
        glowStart = ProcessInfo.processInfo.systemUptime
        if listensToPointer { pointer.start() }
        startFrames()
        let sampler = Timer(timeInterval: Double(WindowLog.tickMs) / 1_000, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.sampleActivity(final: false) }
        }
        RunLoop.main.add(sampler, forMode: .common)
        activity = sampler
        sampleActivity(final: false)
        delegate?.annotationStarted(index: open.index, startNs: open.startNs)
    }

    private func endAnnotation() {
        guard let open = current, var recorder else { return }
        sampleActivity(final: true)
        activity?.invalidate()
        activity = nil
        let (strokes, events) = recorder.finish()
        self.recorder = nil
        current = nil
        open.ended = (strokes, events, mach_absolute_time())
        drawing.reset()
        keys.unregister(.escape)
        pointer.stop()
        updatePointerTaking()
        open.stills = film?.takeStills() ?? []
        closing.append(open)
        settle()
    }

    private func filmEvent(_ event: ScreenFilmEvent) {
        switch event {
        case let .piece(piece):
            // A piece belongs to the open annotation, else to the last one still waiting.
            let owner = current ?? closing.last
            owner?.pieces.append(piece)
            settle()
        case let .failed(message):
            // A refused grant shows as a stream that would not start.
            let kind: Failure.Kind = CGPreflightScreenCaptureAccess() ? .film : .screen
            delegate?.sessionFailed(Failure(kind: kind, index: (current ?? closing.last)?.index, message: message))
        case let .streamStopped(result):
            if let error = result.error {
                delegate?.sessionFailed(Failure(kind: .film, index: (current ?? closing.last)?.index, message: error.message))
            }
            film = nil
            settle(force: true)
        case .still, .annotationStarted, .annotationEnded:
            break
        }
    }

    /// Writes (or throws away) each ended annotation once its pieces are in; `force` when the
    /// stream stopped and no more pieces will come.
    private func settle(force: Bool = false) {
        if let film { lastClock = film.clock }
        finishClosing(clock: lastClock, force: force)
    }

    private var lastClock: ClockPair?

    private func finishClosing(clock: ClockPair?, force: Bool) {
        closing.removeAll { open in
            guard let ended = open.ended, force || open.pieces.count >= open.expected else { return false }
            if open.discarded {
                for piece in open.pieces { try? FileManager.default.removeItem(at: folder.appending(path: piece.file)) }
                delegate?.annotationDiscarded(index: open.index)
                return true
            }
            guard let clock else {
                delegate?.sessionFailed(Failure(kind: .film, index: open.index, message: "the film never started"))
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
                display: display, pieces: open.pieces, strokes: ended.strokes, events: ended.events,
                windows: open.windowLog.windows, cursor: open.windowLog.cursor
            )
            do {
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
        let tMs = UInt64(max(ProcessInfo.processInfo.systemUptime - open.startUptime, 0) * 1_000)
        let target = open.target
        let (x, y) = listensToPointer ? currentPointer() : (recorder?.pointer ?? (0, 0))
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
        if let live = recorder?.live { scene.strokes.append((onScreen(live), 1)) }
        if schedule.annotationOpen, NSEvent.modifierFlags.intersection([.shift, .command, .control, .option]) == .shift, let recorder {
            let (x, y) = recorder.pointer
            scene.tip = InkPoint(Float(x - overlay.display.minX), Float(y - overlay.display.minY))
        }
        if let glowStart { scene.glow = startGlow(ms: Float((now - glowStart) * 1_000)) }
        overlay.draw(scene)
        // Nothing to draw and nothing coming: stop ticking until the next input.
        if scene.isEmpty, !schedule.annotationOpen || recorder?.live == nil, lifted.isEmpty, (glowStart.map { now - $0 > 1.2 } ?? true) {
            glowStart = nil
            frame?.invalidate()
            frame = nil
        }
    }
}

/// No room left on the disk, as Foundation or POSIX says it.
private func isOutOfSpace(_ error: Error) -> Bool {
    let error = error as NSError
    if error.domain == NSCocoaErrorDomain, error.code == NSFileWriteOutOfSpaceError { return true }
    if error.domain == NSPOSIXErrorDomain, error.code == Int(ENOSPC) { return true }
    if let underlying = error.userInfo[NSUnderlyingErrorKey] as? Error { return isOutOfSpace(underlying) }
    return false
}
