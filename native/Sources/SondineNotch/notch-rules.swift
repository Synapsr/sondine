/// The island's choices that need no window (ADR 053), here so they are
/// tested: when ⌘V is the island's, what a recognized person does to a drag
/// under way, and which recording a view's drops and outcomes belong to.
public enum NotchRules {
    /// ⌘V is the island's only while the island takes context, shows in this
    /// session, the Mac is awake, and the pointer is on the island as it is
    /// now, or as it is about to be when it shrinks. Anything else gives ⌘V
    /// back to the app in front.
    public static func takesPaste(
        context: Bool, session: Bool, awake: Bool, visible: Bool, pointerOnIsland: Bool
    ) -> Bool {
        context && session && awake && visible && pointerOnIsland
    }

    /// What someone newly recognized does to the island.
    public enum Arrival: Equatable, Sendable {
        /// The name shows a moment below the notch.
        case peek
        /// A file is on its way, or over the island, or its outcome shows:
        /// the name waits, so the drop zone does not shrink under the file.
        case afterDrop
        /// The island is open, or says something: it shows the name already.
        case none
    }

    public static func arrival(someoneNew: Bool, opened: Bool, dropping: Bool) -> Arrival {
        guard someoneNew, !opened else { return .none }
        return dropping ? .afterDrop : .peek
    }

    /// An annotation films or waits paused over the view's call (ADR 065): the
    /// island at rest shows its controls instead of folding to compact.
    public static func annotates(_ show: NotchShow?) -> Bool {
        show?.call?.annotation != nil
    }

    /// The recording a view takes files and ⌘V for: the call's, while the
    /// view takes context. A change resets what the drop zone says.
    public static func destination(_ show: NotchShow?) -> Int? {
        guard let show, show.context != nil else { return nil }
        return show.call?.episode?.episodeId
    }
}

/// What the drop zone says and waits for (ADR 053). Each drop or ⌘V the
/// helper sends gets a number of its own, which main's `flash` names again:
/// an answer to an earlier gesture, crossing a newer one on the pipes, is
/// dropped, and never ends the newer one's « Ajout… ». While it adds or
/// speaks, the pointer leaving does not close the island: the answer, or its
/// time running out, does.
public struct NotchDropZone: Equatable, Sendable {
    public enum Status: Equatable, Sendable {
        case idle
        /// Waiting for main's answer.
        case adding
        /// Main's answer, said for a moment.
        case said(NotchFlash)
    }

    public private(set) var status: Status = .idle
    /// The last number given, and the one whose answer the zone waits for.
    private var requests = 0
    private var awaiting: Int?

    public init() {}

    /// The number the next drop or ⌘V will carry.
    public var next: Int { requests + 1 }

    /// A drop or ⌘V leaves for main: its number goes with it.
    public mutating func send() -> Int {
        requests += 1
        awaiting = requests
        status = .adding
        return requests
    }

    /// Main's answer: taken only for the gesture awaited.
    public mutating func answer(_ request: Int, _ flash: NotchFlash) -> Bool {
        guard request == awaiting else { return false }
        awaiting = nil
        status = .said(flash)
        return true
    }

    /// The answer has had its time.
    public mutating func flashEnded() -> Bool {
        guard case .said = status else { return false }
        status = .idle
        return true
    }

    /// No answer came in time.
    public mutating func gaveUp() -> Bool {
        guard status == .adding else { return false }
        awaiting = nil
        status = .idle
        return true
    }

    /// Another recording shows, or the island closed on what was said: nothing stays.
    public mutating func reset() {
        awaiting = nil
        status = .idle
    }

    /// Whether leaving the island, or a close set for it, may close it now.
    public var mayClose: Bool { status == .idle }

    public var speaks: Bool {
        if case .said = status { true } else { false }
    }
}
