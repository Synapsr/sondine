import AppKit
import SondineNotch
import SwiftUI

/// A diagnostic for main's log: a category, never a name or words.
func warn(_ category: String) {
    FileHandle.standardError.write(Data("sondine-notch: \(category)\n".utf8))
}

/// How many times slower the island moves: 1, or in debug builds what the
/// notch lab asks for (apps/desktop/src/main/notch-lab.ts).
private let slow: Double = {
    #if DEBUG
    let asked = ProcessInfo.processInfo.environment["SONDINE_NOTCH_SLOW"].flatMap(Double.init) ?? 1
    return min(max(asked, 1), 8)
    #else
    return 1
    #endif
}()

/// What the views read.
@MainActor @Observable
final class NotchModel {
    var show: NotchShow?
    var state: IslandState = .compact
    /// The island's body in its current state, animated between states.
    var size: CGSize = .zero
    var bottomRadius: CGFloat = 0
    /// What the announced and the open island hold, whatever their width on the way.
    var contentWidth: CGFloat = 0
    var notchWidth: CGFloat = 0
    var notchHeight: CGFloat = 0
    /// A file is dragged over the island (ADR 053).
    var dropTargeted = false
    /// What the drop zone says after a drop or ⌘V, and which answer it waits for.
    var drop = NotchDropZone()
    /// ✕ was clicked on the annotation: it says « Supprimer ? » for a moment (ADR 065).
    var confirmingDiscard = false
}

enum NotchAction {
    case open
    case openPerson(Int)
    case openEpisode(Int)
    case dismiss(Int)
    /// The call's switch, to on or off.
    case toggle(Bool)
    case mute
    case endEpisode(Int)
    case card(NotchCardAction)
    /// A file is dragged onto the island, or away from it.
    case dragOver(Bool)
    /// It was dropped: the drag pasteboard holds it.
    case drop
    /// The annotation's pen, to on or off (ADR 065).
    case annotationPen(Bool)
    /// ✕, then « Supprimer ? ».
    case annotationDiscard
}

/// Above the menu bar and its items, below the menus they open. It never
/// becomes key or main, so the call keeps the keyboard, and the helper is
/// never activated: a click acts at once, and main brings Sondine forward.
final class NotchPanel: NSPanel {
    init() {
        super.init(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
        level = NSWindow.Level(rawValue: NSWindow.Level.statusBar.rawValue + 1)
        collectionBehavior = [
            .canJoinAllSpaces, .canJoinAllApplications, .stationary, .ignoresCycle,
            .fullScreenAuxiliary, .fullScreenDisallowsTiling,
        ]
        hidesOnDeactivate = false
        becomesKeyOnlyIfNeeded = true
        isOpaque = false
        backgroundColor = .clear
        hasShadow = false
        isMovable = false
        isRestorable = false
        animationBehavior = .none
        // Who the call is with never shows in a screen share or a recording (ADR 029).
        sharingType = .none
    }

    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    /// AppKit moves windows out of the menu bar; this one belongs there.
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
}

/// Acts on the first click, though its window is never key, and says when
/// the pointer comes in or leaves.
final class NotchHostingView: NSHostingView<IslandView> {
    var onEnter: () -> Void = {}
    var onExit: () -> Void = {}

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        for area in trackingAreas where area.owner === self { removeTrackingArea(area) }
        addTrackingArea(NSTrackingArea(
            rect: .zero,
            options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect],
            owner: self
        ))
    }

    override func mouseEntered(with event: NSEvent) { onEnter() }
    override func mouseExited(with event: NSEvent) { onExit() }
}

/// Holds the island's view at one size, hung from the top and centred, whatever
/// the window's: the window jumps to the size of a morph, and a view that
/// followed it would find its new middle little by little, with the morph.
final class NotchCanvas: NSView {
    /// As large as the island ever is, its ears included.
    var size: CGSize = .zero {
        didSet { if size != oldValue { place() } }
    }

    override func resizeSubviews(withOldSize oldSize: NSSize) { place() }

    private func place() {
        for view in subviews {
            view.frame = CGRect(
                x: (bounds.width - size.width) / 2,
                y: bounds.height - size.height,
                width: size.width,
                height: size.height
            )
        }
    }
}

/// The island's states and its window. The window grows to hold a morph,
/// then fits the island once it settles.
@MainActor
final class NotchController {
    /// How long the name shows below the notch when someone is recognized.
    private static let peekOnArrival: TimeInterval = 4
    /// How long a call that starts, or a card, shows on its own.
    private static let announceDelay: TimeInterval = 8
    /// How long the island takes to close on a card before it is done.
    private static let cardCloseDelay: TimeInterval = 0.4 * slow
    /// How long the pointer rests on the island before it opens (the
    /// default), or, when a click opens it, before the compact island peeks.
    private static let openDelay: TimeInterval = 0.35
    private static let peekDelay: TimeInterval = 0.12
    /// How long the pointer may stay out before a peek, or the open island, closes.
    private static let peekLeaveDelay: TimeInterval = 0.3
    private static let openLeaveDelay: TimeInterval = 0.6
    /// How long the island says how a drop or ⌘V went, and how long it waits for main to say it.
    private static let flashTime: TimeInterval = 2.5
    /// How long ✕ asks « Supprimer ? » before it is ✕ again (ADR 065, as Hex).
    private static let confirmTime: TimeInterval = 4
    private static let answerWait: TimeInterval = 30
    private static let morph = Animation.spring(response: 0.36, dampingFraction: 0.82).speed(1 / slow)
    private static let peekFont = NSFont.systemFont(ofSize: 13, weight: .medium)

    private let model = NotchModel()
    private let canvas = NotchCanvas()
    private lazy var panel: NotchPanel = {
        let panel = NotchPanel()
        let host = NotchHostingView(rootView: IslandView(model: model) { [weak self] action in self?.act(action) })
        host.sizingOptions = []
        host.onEnter = { [weak self] in self?.pointerCame() }
        host.onExit = { [weak self] in self?.pointerLeft() }
        host.autoresizingMask = []
        canvas.addSubview(host)
        panel.contentView = canvas
        return panel
    }()
    private var geometry: NotchGeometry?
    private var reduceMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    private var readySent = false
    private var sessionActive = true
    /// A call that started, or a card, while another user's session showed.
    private var unsaid = false
    private var pointerInside = false
    /// The next state change on a timer.
    private var pending: DispatchWorkItem?
    /// The latest morph: only its end fits the window to the island.
    private var morphs = 0
    private var outsideClicks: Any?
    /// ⌘V, only while the pointer rests on an island that takes it.
    private lazy var pasteKey = PasteKey { [weak self] in self?.pasted() }
    /// A file dragged toward the island opens it.
    private let drags = DragWatch()
    /// Gives up on main's answer to a drop or ⌘V.
    private var answerTimer: DispatchWorkItem?
    /// Ends what main said about a drop or ⌘V, on its own time: hovering does not move it.
    private var flashTimer: DispatchWorkItem?
    /// Watches the pointer while ⌘V is the island's, in case it leaves without an exit.
    private var pointerWatch: [Any] = []
    /// Someone recognized during a drag: the name shows once the drop zone has closed.
    private var peekAfterDrop = false
    /// False while the Mac or its displays sleep.
    private var awake = true
    /// Ends « Supprimer ? ».
    private var confirmTimer: DispatchWorkItem?

    init() {
        drags.zone = { [weak self] point in self?.geometry?.approaches(point) ?? false }
        drags.onChange = { [weak self] coming in self?.dragApproached(coming) }
        drags.onEnd = { [weak self] in self?.dragEnded() }
        let center = NotificationCenter.default
        center.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.screensChanged() }
        }
        let workspace = NSWorkspace.shared.notificationCenter
        workspace.addObserver(forName: NSWorkspace.sessionDidResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.session(active: false) }
        }
        workspace.addObserver(forName: NSWorkspace.sessionDidBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.session(active: true) }
        }
        workspace.addObserver(forName: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.reduceMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }
        }
        // ⌘V goes back to the app in front before the Mac sleeps, and is looked at
        // again on waking and on another Space (ADR 053).
        for (name, awake) in [
            (NSWorkspace.willSleepNotification, false), (NSWorkspace.screensDidSleepNotification, false),
            (NSWorkspace.didWakeNotification, true), (NSWorkspace.screensDidWakeNotification, true),
        ] {
            workspace.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.awake = awake
                    self?.refreshPasteKey()
                }
            }
        }
        workspace.addObserver(forName: NSWorkspace.activeSpaceDidChangeNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.pasteKey.unregister()
                self?.refreshPasteKey()
            }
        }
    }

    func receive(_ line: Data) {
        let command: NotchCommand
        do {
            command = try NotchCommand.decode(line: line)
        } catch {
            warn("bad-command")
            return
        }
        switch command {
        case let .flash(request, flash):
            said(request, flash)
        case let .show(show):
            let before = model.show
            let someoneNew = !show.people.isEmpty
                && (before?.dismiss?.callId != show.dismiss?.callId
                    || before?.people.first?.personId != show.people.first?.personId)
            let says = show.card.map { $0.key != before?.card?.key } ?? (show.call?.announce == true)
            // Another recording: what the drop zone said, or waits for, was about the one before.
            if NotchRules.destination(before) != NotchRules.destination(show) { resetDrop() }
            // « Supprimer ? » was asked of this annotation only.
            if !NotchRules.annotates(show) { endConfirm() }
            model.show = show
            guard locate() else { return }
            let arrival = NotchRules.arrival(
                someoneNew: someoneNew,
                opened: model.state == .open || model.state == .announce,
                dropping: dropping
            )
            if says {
                announce()
            } else if arrival == .peek {
                arrive()
            } else {
                // Someone new during a drag waits for the drop zone to close.
                if arrival == .afterDrop { peekAfterDrop = true }
                // The same call and people, other rows: fit them.
                go(fitting(model.state, show, before))
            }
            takeContext()
            if !readySent {
                readySent = true
                send(.ready)
            }
        }
    }

    /// Main closed stdin: hide at once, then exit.
    func end() {
        pasteKey.close()
        watchPointer(false)
        drags.stop()
        panel.orderOut(nil)
        exit(0)
    }

    /// Someone new: the name shows a moment, then the island settles.
    private func arrive() {
        peekAfterDrop = false
        guard model.show?.people.isEmpty == false else { return }
        if !panel.isVisible { go(.compact) }
        go(.peek)
        later(Self.peekOnArrival) { [weak self] in
            guard let self, !self.pointerInside, self.model.state == .peek else { return }
            self.go(.compact)
        }
    }

    /// Files and ⌘V are taken while the view says where they go (ADR 053).
    private func takeContext() {
        if model.show?.context != nil, sessionActive {
            drags.start()
        } else {
            drags.stop()
            model.dropTargeted = false
        }
        refreshPasteKey()
    }

    /// A file is on its way or over the island, or the drop zone is busy.
    private var dropping: Bool {
        model.state == .drop || model.dropTargeted || drags.approaching || !model.drop.mayClose
    }

    /// ⌘V is the island's only while the pointer is on it as it is (or as it
    /// is about to be: `size`), shown, awake and taking context; otherwise it
    /// goes back to the app in front at once.
    private func refreshPasteKey(for size: CGSize? = nil) {
        let context = model.show?.context != nil
        let onIsland = geometry.map { $0.holds(NSEvent.mouseLocation, size: size ?? model.size) } ?? false
        let takes = NotchRules.takesPaste(
            context: context,
            session: sessionActive,
            awake: awake,
            visible: context && panel.isVisible,
            pointerOnIsland: onIsland
        )
        if takes, pasteKey.register() {
            watchPointer(true)
        } else {
            pasteKey.unregister()
            watchPointer(false)
        }
    }

    /// While ⌘V is the island's, every move of the pointer checks it is still
    /// on it: an exit is not always sent (a window that shrinks under a still
    /// pointer, a drag). Mouse moves need no permission.
    private func watchPointer(_ watch: Bool) {
        if watch, pointerWatch.isEmpty {
            let check = { [weak self] in MainActor.assumeIsolated { self?.refreshPasteKey() } }
            pointerWatch = [
                NSEvent.addGlobalMonitorForEvents(matching: [.mouseMoved, .leftMouseDragged]) { _ in check() },
                NSEvent.addLocalMonitorForEvents(matching: [.mouseMoved, .leftMouseDragged]) { event in
                    check()
                    return event
                },
            ].compactMap { $0 }
        } else if !watch, !pointerWatch.isEmpty {
            for monitor in pointerWatch { NSEvent.removeMonitor(monitor) }
            pointerWatch = []
        }
    }

    /// The state that still has something to show.
    private func fitting(_ state: IslandState, _ show: NotchShow, _ before: NotchShow?) -> IslandState {
        switch state {
        case .peek where show.people.isEmpty: .compact
        case .announce where show.call == nil && show.card == nil: .compact
        // The card has gone; the call was not announced.
        case .announce where before?.card != nil && show.card == nil: .compact
        case .drop where show.context == nil: .compact
        case .annotate where !NotchRules.annotates(show): .compact
        default: state
        }
    }

    /// A call that starts, or a card: it shows a moment, then the island
    /// settles. Its time starts once this session shows.
    private func announce() {
        unsaid = !sessionActive
        guard sessionActive else { return }
        if !panel.isVisible { go(.compact) }
        go(.announce)
        later(Self.announceDelay) { [weak self] in self?.settleAnnounce() }
    }

    /// What was said has had its time, unless the pointer is on it.
    private func settleAnnounce() {
        guard !pointerInside, model.state == .announce else { return }
        if model.show?.card != nil { finishCard() } else { go(.compact) }
    }

    /// Closes on the card, then says it is done: main hides the island, or shows what comes next.
    private func finishCard() {
        guard let card = model.show?.card else { return }
        go(.compact)
        later(Self.cardCloseDelay) { [weak self] in
            guard let self, let show = self.model.show, show.card?.key == card.key else { return }
            self.send(.done(view: show.view, key: card.key))
        }
    }

    /// Finds the screen with a notch; without one, says so and exits.
    private func locate() -> Bool {
        for screen in NSScreen.screens {
            if let geometry = NotchGeometry(
                screenFrame: screen.frame,
                topLeftArea: screen.auxiliaryTopLeftArea,
                topRightArea: screen.auxiliaryTopRightArea,
                topInset: screen.safeAreaInsets.top
            ) {
                self.geometry = geometry
                model.notchWidth = geometry.notch.width
                model.notchHeight = geometry.notch.height
                model.contentWidth = geometry.size(.open(contentHeight: 0)).width
                canvas.size = geometry.canvas
                return true
            }
        }
        send(.noNotch)
        exit(0)
    }

    /// Morphs the island to `state`; the window holds the old and the new
    /// island while it moves, then fits the new one.
    private func go(_ asked: IslandState) {
        guard let geometry, let show = model.show else { return }
        // While an annotation films or waits paused, the island at rest keeps its controls.
        let state: IslandState = NotchRules.annotates(show) && (asked == .compact || asked == .peek) ? .annotate : asked
        let size = geometry.size(measured(state, show, geometry))
        let target = geometry.frame(size)
        // ⌘V goes back before the island shrinks or moves away from the pointer.
        refreshPasteKey(for: size)
        // What a drop said is not said again when the island opens next.
        if state != .open, state != .drop, model.drop.speaks {
            flashTimer?.cancel()
            _ = model.drop.flashEnded()
        }
        let animated = panel.isVisible && sessionActive && !reduceMotion
        panel.setFrame(animated ? panel.frame.union(target) : target, display: true)
        morphs += 1
        let morph = morphs
        let apply = {
            self.model.state = state
            self.model.size = size
            self.model.bottomRadius = Self.radius(state)
        }
        if animated {
            withAnimation(Self.morph, completionCriteria: .logicallyComplete, apply) { [weak self] in
                guard let self, self.morphs == morph else { return }
                self.panel.setFrame(target, display: true)
            }
        } else {
            var transaction = Transaction()
            transaction.disablesAnimations = true
            withTransaction(transaction, apply)
        }
        if sessionActive { panel.orderFrontRegardless() }
        watchOutsideClicks(state == .open || state == .drop)
    }

    private func measured(_ state: IslandState, _ show: NotchShow, _ geometry: NotchGeometry) -> NotchGeometry.State {
        switch state {
        case .compact:
            return .compact
        case .peek:
            let label = show.people.first?.label ?? ""
            return .peek(labelWidth: (label as NSString).size(withAttributes: [.font: Self.peekFont]).width)
        case .announce:
            let width = geometry.size(.announce(contentHeight: 0)).width
            let content = NSHostingView(rootView: AnnounceContent(show: show, act: { _ in }).frame(width: width))
            return .announce(contentHeight: content.fittingSize.height)
        case .annotate:
            // As wide as the announced and the open island: its controls stay where they are when it opens.
            guard let annotation = show.call?.annotation else { return .compact }
            let width = geometry.size(.announce(contentHeight: 0)).width
            let content = NSHostingView(rootView: AnnotateContent(annotation: annotation, confirming: false, act: { _ in }).frame(width: width))
            return .announce(contentHeight: content.fittingSize.height)
        case .open:
            let width = geometry.size(.open(contentHeight: 0)).width
            let content = NSHostingView(rootView: OpenContent(show: show, drop: .idle, targeted: false, act: { _ in }).frame(width: width))
            return .open(contentHeight: content.fittingSize.height)
        case .drop:
            let width = geometry.size(.open(contentHeight: 0)).width
            let content = NSHostingView(rootView: DropContent(context: show.context, status: .idle, targeted: false).frame(width: width))
            return .open(contentHeight: content.fittingSize.height)
        }
    }

    private static func radius(_ state: IslandState) -> CGFloat {
        switch state {
        case .compact: 10
        case .peek: 14
        case .annotate: 16
        case .announce: 18
        case .open, .drop: 22
        }
    }

    private func act(_ action: NotchAction) {
        guard let show = model.show else { return }
        switch action {
        case .open:
            pending?.cancel()
            go(.open)
            return
        case let .dragOver(over):
            dragOver(over)
            return
        case .drop:
            dropped(show)
            return
        case let .annotationPen(on):
            // The pen lights once main says what the helper does.
            guard show.call?.annotation != nil else { return }
            send(.annotationPen(view: show.view, on: on))
            return
        case .annotationDiscard:
            guard show.call?.annotation != nil else { return }
            if model.confirmingDiscard {
                endConfirm()
                send(.annotationDiscard(view: show.view))
            } else {
                model.confirmingDiscard = true
                let timer = DispatchWorkItem { MainActor.assumeIsolated { [weak self] in self?.endConfirm() } }
                confirmTimer = timer
                DispatchQueue.main.asyncAfter(deadline: .now() + Self.confirmTime, execute: timer)
            }
            return
        case let .toggle(on):
            // The switch moves once main says what the capture does.
            guard let call = show.call else { return }
            send(.toggle(view: show.view, callId: call.callId, on: on))
            return
        case let .card(action):
            switch (action.kind, action.episodeId) {
            case let (.openEpisode, episodeId?): send(.openEpisode(view: show.view, episodeId: episodeId))
            case let (.endEpisode, episodeId?): send(.endEpisode(view: show.view, episodeId: episodeId))
            case (.resume, _): send(.resume(view: show.view))
            default: break
            }
            finishCard()
            return
        case let .openPerson(personId):
            send(.openPerson(view: show.view, personId: personId))
        case let .openEpisode(episodeId):
            send(.openEpisode(view: show.view, episodeId: episodeId))
        case let .dismiss(callId):
            send(.dismiss(view: show.view, callId: callId))
        case .mute:
            guard let call = show.call else { return }
            send(.mute(view: show.view, callId: call.callId))
        case let .endEpisode(episodeId):
            send(.endEpisode(view: show.view, episodeId: episodeId))
        }
        go(.compact)
    }

    private func endConfirm() {
        confirmTimer?.cancel()
        confirmTimer = nil
        model.confirmingDiscard = false
    }

    private func pointerCame() {
        // While the window holds a morph, its transparent part is not the island.
        guard let geometry, geometry.holds(NSEvent.mouseLocation, size: model.size) else { return }
        pointerInside = true
        refreshPasteKey()
        if model.show?.card != nil {
            // A card stays while the pointer is on it; one closing goes on closing.
            if model.state == .announce { pending?.cancel() }
            return
        }
        let opensOnHover = model.show?.openOnHover == true
        switch model.state {
        case .open:
            pending?.cancel()
        case .annotate:
            // The pointer comes for the pen or ✕: the controls stay put; a click opens it.
            pending?.cancel()
        case .drop:
            // It stays while the pointer is on it; what a drop said keeps its own time.
            pending?.cancel()
        case .peek where !opensOnHover, .announce where !opensOnHover:
            // It stays while the pointer is on it.
            pending?.cancel()
        case .compact, .peek, .announce:
            let next: IslandState = opensOnHover ? .open : model.show?.call != nil ? .announce : .peek
            later(opensOnHover ? Self.openDelay : Self.peekDelay) { [weak self] in
                guard let self, self.pointerInside, self.model.state != .open else { return }
                self.go(next)
            }
        }
    }

    private func pointerLeft() {
        pointerInside = false
        refreshPasteKey()
        switch model.state {
        case .annotate:
            break
        case .compact:
            // A card that is closing still says it is done.
            if model.show?.card == nil { pending?.cancel() }
        case .peek:
            later(Self.peekLeaveDelay) { [weak self] in self?.go(.compact) }
        case .announce:
            later(Self.openLeaveDelay) { [weak self] in self?.settleAnnounce() }
        case .open:
            // While it adds or speaks, the answer, or its time running out, closes it.
            later(Self.openLeaveDelay) { [weak self] in
                guard let self, self.model.drop.mayClose else { return }
                self.go(.compact)
            }
        case .drop:
            later(Self.openLeaveDelay) { [weak self] in self?.settleDrop() }
        }
    }

    // MARK: Files and ⌘V (ADR 053)

    /// A file dragged toward the island: it opens to take it before the file reaches it.
    private func dragApproached(_ coming: Bool) {
        guard model.show?.context != nil, sessionActive else { return }
        if coming {
            pending?.cancel()
            if model.state != .drop, model.state != .open { go(.drop) }
        } else if !model.dropTargeted {
            settleDropLater()
        }
    }

    /// The button came up away from the island: nothing was dropped on it.
    private func dragEnded() {
        if !model.dropTargeted { settleDropLater() }
    }

    /// A file is over the island, or has left it. The open island takes it as it
    /// is: shrinking it to the drop zone could leave the file outside.
    private func dragOver(_ over: Bool) {
        model.dropTargeted = over
        if over {
            pending?.cancel()
            if model.drop.speaks {
                flashTimer?.cancel()
                _ = model.drop.flashEnded()
            }
            if model.state != .drop, model.state != .open { go(.drop) }
        } else {
            settleDropLater()
        }
    }

    /// Sends what was dropped, from the drag pasteboard: files, else a link.
    private func dropped(_ show: NotchShow) {
        model.dropTargeted = false
        let board = NSPasteboard(name: .drag)
        let files = board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
        let links = files.isEmpty ? board.readObjects(forClasses: [NSURL.self], options: nil) as? [URL] ?? [] : []
        guard let event = NotchDrop.event(view: show.view, request: model.drop.next, fileURLs: files, links: links) else {
            settleDropLater()
            return
        }
        waitForAnswer()
        send(event)
    }

    /// ⌘V on the island. The hot key exists only while the pointer is on it;
    /// checked again all the same.
    private func pasted() {
        refreshPasteKey()
        guard let show = model.show, show.context != nil, let geometry,
              geometry.holds(NSEvent.mouseLocation, size: model.size)
        else { return }
        send(.paste(view: show.view, request: waitForAnswer()))
    }

    /// The island says it is adding until main answers, or gives up; returns
    /// the gesture's number, which main's answer names.
    @discardableResult
    private func waitForAnswer() -> Int {
        pending?.cancel()
        flashTimer?.cancel()
        let request = model.drop.send()
        if model.state != .drop, model.state != .open { go(.drop) }
        answerTimer?.cancel()
        let timer = DispatchWorkItem { MainActor.assumeIsolated { [weak self] in
            guard let self, self.model.drop.gaveUp() else { return }
            self.settleDrop()
        } }
        answerTimer = timer
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.answerWait, execute: timer)
        return request
    }

    /// Main says how it went: the island says it for `flashTime`, where it is,
    /// whatever the pointer does meanwhile.
    private func said(_ request: Int, _ flash: NotchFlash) {
        // An answer to an earlier gesture, crossing a newer one: the newer one waits on.
        guard model.drop.answer(request, flash) else { return }
        answerTimer?.cancel()
        flashTimer?.cancel()
        // A close set while it was adding (the pointer left) waits for the flash's end.
        pending?.cancel()
        guard model.show?.context != nil, sessionActive else {
            model.drop.reset()
            return
        }
        if model.state != .drop, model.state != .open { go(.drop) }
        let timer = DispatchWorkItem { MainActor.assumeIsolated { [weak self] in self?.flashEnded() } }
        flashTimer = timer
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.flashTime, execute: timer)
    }

    /// What main said has had its time: the open island stays under the pointer, the rest closes.
    private func flashEnded() {
        guard model.drop.flashEnded() else { return }
        close(from: model.state)
    }

    /// Another recording shows: nothing said or awaited about the one before stays.
    private func resetDrop() {
        answerTimer?.cancel()
        flashTimer?.cancel()
        model.drop.reset()
    }

    private func settleDropLater() {
        guard model.state == .drop, model.drop.mayClose else { return }
        later(Self.peekLeaveDelay) { [weak self] in self?.settleDrop() }
    }

    /// No file over it and nothing to say: the drop zone closes.
    private func settleDrop() {
        guard !model.dropTargeted, model.drop.mayClose else { return }
        close(from: model.state)
    }

    /// The drop zone, or the open island the pointer has left, closes; the
    /// name of someone recognized meanwhile shows then.
    private func close(from state: IslandState) {
        switch state {
        case .drop where pointerInside: go(.open)
        case .drop:
            closed()
        case .open where !pointerInside:
            closed()
        default: break
        }
    }

    private func closed() {
        go(.compact)
        if peekAfterDrop { arrive() }
    }

    private func later(_ delay: TimeInterval, _ work: @escaping @MainActor () -> Void) {
        pending?.cancel()
        let item = DispatchWorkItem { MainActor.assumeIsolated { work() } }
        pending = item
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: item)
    }

    /// While open, a click in another app closes it.
    private func watchOutsideClicks(_ watch: Bool) {
        if watch, outsideClicks == nil {
            outsideClicks = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
                MainActor.assumeIsolated { self?.go(.compact) }
            }
        } else if !watch, let monitor = outsideClicks {
            NSEvent.removeMonitor(monitor)
            outsideClicks = nil
        }
    }

    private func screensChanged() {
        // The island moves with its screen: ⌘V goes back first.
        pasteKey.unregister()
        guard model.show != nil, locate() else { return }
        go(model.state)
    }

    /// Hidden while the screen is locked or another user's session shows.
    private func session(active: Bool) {
        sessionActive = active
        if active {
            // A card not read to its end shows again.
            if unsaid || model.show?.card != nil { announce() } else { go(.compact) }
        } else {
            pending?.cancel()
            resetDrop()
            watchOutsideClicks(false)
            pointerInside = false
            pasteKey.unregister()
            panel.orderOut(nil)
        }
        takeContext()
    }

    private func send(_ event: NotchEvent) {
        do {
            try FileHandle.standardOutput.write(contentsOf: event.encodedLine())
        } catch {
            // Main is gone.
            exit(0)
        }
    }
}
