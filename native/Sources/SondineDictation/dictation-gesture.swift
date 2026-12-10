import Foundation

/// The gesture on the dictation key (ADR 056), as a pure state machine: the
/// presses and releases come in with their time, and the machine says when a
/// dictation starts, stops or is cancelled. It keeps no clock: when it waits
/// to see whether one key alone is held long enough, it says when to call
/// `tick` again, and the caller sets a one-shot timer for it.
///
/// - **Hold or double tap**: a chord starts at the press and ends at the
///   release; a release under 300 ms is nothing (`cancel short`). A second
///   press within 300 ms of such a tap locks: the dictation goes on hands-free
///   and the next press ends it. With one key alone, both presses must be
///   clean: a dirty second press locks nothing, and a dirty release of it
///   cancels the lock (`cancel otherKey`).
/// - **Hold**: the same, but nothing locks: a second press is a new hold.
/// - **Tap**: a press starts, the next press ends; an end under 300 ms after
///   the start is nothing.
/// - **Double tap**: a tap, then a press within 300 ms, starts hands-free; the
///   next press ends it. A single tap is nothing, not even a `cancel`. A chord
///   only: one key alone takes it as hold or double tap.
/// - **One key alone** (Fn, one ⌥…): it is also how one types (⌥A) or clicks
///   (⌥-click), so it counts only when it was alone from its press to its
///   release (`clean`). Held, it starts once it has been held alone for
///   300 ms (the helper's 0.5 s pre-roll covers the wait), so a stray ⌥ never
///   starts anything; in tap mode it acts at a clean release.
///   Once it records, a click before its release cancels it too, unless the
///   recording lasted `clickKeeps` and speech was heard: a click into the
///   field the text goes to, mid-sentence, ends it as a clean release would.
///   A key or another modifier always cancels (a shortcut, Fn+←).
/// - ⎋ held while recording cancels (`EscapeHold` says when).
public struct DictationGesture: Equatable, Sendable {
    /// Under it, a press is a tap; within it after a tap, a second press locks.
    public static let threshold: TimeInterval = 0.3
    /// Recorded this long with speech heard, one key alone held is no longer cancelled by a click.
    public static let clickKeeps: TimeInterval = 2

    public enum Trigger: Equatable, Sendable {
        /// A Carbon hot key: never typing, acts at once.
        case chord
        /// One modifier key alone: counts only when nothing else came.
        case key
    }

    public enum Action: Equatable, Sendable {
        case start
        case stop
        case cancel(CancelReason)
    }

    public enum State: Equatable, Sendable {
        /// Nothing recorded; `lastTap`: when a short tap was released, for the double tap.
        case idle(lastTap: TimeInterval?)
        /// One key alone held, not yet long enough (the held modes).
        case pending(since: TimeInterval)
        /// A chord down in double-tap mode, nothing recorded: a tap if released within 300 ms.
        case tapping(since: TimeInterval)
        /// One key alone held with something else: nothing until its release.
        case spoiled
        /// One key alone pressed in tap mode, nothing recorded yet: acts at its release.
        case armed
        /// Recording while held.
        case holding(since: TimeInterval)
        /// Recording hands-free: a double tap, or tap mode. `held`: the press that started it is still down.
        case latched(since: TimeInterval, held: Bool)
        /// Tap mode with one key alone: the key is down to end the recording, which ends at a clean release.
        case ending(since: TimeInterval)
    }

    public private(set) var state: State = .idle(lastTap: nil)
    public let mode: DictationMode
    public let trigger: Trigger

    public init(mode: DictationMode, trigger: Trigger) {
        self.mode = mode
        self.trigger = trigger
    }

    /// The mode the machine follows: one key alone has no double tap of its own.
    private var behaviour: DictationMode {
        mode == .doubleTap && trigger == .key ? .holdOrDoubleTap : mode
    }

    /// Whether a tap is remembered, for a double tap.
    private var latches: Bool {
        behaviour == .holdOrDoubleTap || behaviour == .doubleTap
    }

    /// Whether a dictation is being recorded (⎋ is watched only then).
    public var recording: Bool {
        switch state {
        case .holding, .latched, .ending: true
        case .idle, .pending, .tapping, .spoiled, .armed: false
        }
    }

    /// Whether a sound may come soon: a press is being watched, or a dictation records.
    public var active: Bool {
        switch state {
        case .pending, .tapping, .armed, .holding, .latched, .ending: true
        case .idle, .spoiled: false
        }
    }

    /// The key went down. `clean`: nothing else is down with it (always true for a chord).
    /// `wake`: when to call `tick`, if the machine waits.
    public mutating func press(at time: TimeInterval, clean: Bool = true) -> (action: Action?, wake: TimeInterval?) {
        switch (behaviour, trigger, state) {
        case let (.holdOrDoubleTap, _, .idle(lastTap?)) where time - lastTap <= Self.threshold,
             let (.doubleTap, _, .idle(lastTap?)) where time - lastTap <= Self.threshold:
            // The second half of a double tap: hands-free, if it is the key alone (⌥ then ⌥A is typing).
            guard clean else {
                state = .spoiled
                return (nil, nil)
            }
            state = .latched(since: time, held: true)
            return (.start, nil)
        case (.holdOrDoubleTap, .chord, .idle), (.hold, .chord, .idle):
            state = .holding(since: time)
            return (.start, nil)
        case (.holdOrDoubleTap, .key, .idle), (.hold, .key, .idle):
            guard clean else {
                state = .spoiled
                return (nil, nil)
            }
            state = .pending(since: time)
            return (nil, time + Self.threshold)
        case (.doubleTap, _, .idle):
            state = .tapping(since: time)
            return (nil, nil)
        case let (_, _, .latched(since, false)):
            if behaviour == .tap && trigger == .key {
                state = .ending(since: since)
                return (nil, nil)
            }
            state = .idle(lastTap: nil)
            return (time - since < Self.threshold ? .cancel(.short) : .stop, nil)
        case (.tap, .chord, .idle):
            state = .latched(since: time, held: true)
            return (.start, nil)
        case (.tap, .key, .idle):
            state = clean ? .armed : .spoiled
            return (nil, nil)
        default:
            // A repeat of a press already seen.
            return (nil, nil)
        }
    }

    /// The key came up. `clean`: nothing else was pressed or clicked since its press;
    /// `onlyClicks`: what spoiled it was clicks alone; `speechHeard`: the recording heard speech.
    public mutating func release(
        at time: TimeInterval, clean: Bool = true, onlyClicks: Bool = false, speechHeard: Bool = false
    ) -> Action? {
        switch state {
        case let .holding(since):
            if trigger == .key {
                // Held alone 300 ms at least before it started.
                state = .idle(lastTap: nil)
                if clean { return .stop }
                // A click mid-sentence, into the field the text goes to: kept.
                let recorded = time - (since + Self.threshold)
                return onlyClicks && speechHeard && recorded >= Self.clickKeeps ? .stop : .cancel(.otherKey)
            }
            if time - since < Self.threshold {
                state = .idle(lastTap: latches ? time : nil)
                return .cancel(.short)
            }
            state = .idle(lastTap: nil)
            return .stop
        case .pending:
            // Shorter than the threshold: a tap, the first half of a double tap.
            state = .idle(lastTap: clean && latches ? time : nil)
            return nil
        case let .tapping(since):
            // A tap is the first half of a double tap; a longer press is nothing.
            state = .idle(lastTap: time - since < Self.threshold ? time : nil)
            return nil
        case .spoiled:
            state = .idle(lastTap: nil)
            return nil
        case .armed:
            guard clean else {
                state = .idle(lastTap: nil)
                return nil
            }
            state = .latched(since: time, held: false)
            return .start
        case let .latched(since, true):
            // The press that locked came with another key or a click before its release.
            guard clean else {
                state = .idle(lastTap: nil)
                return .cancel(.otherKey)
            }
            state = .latched(since: since, held: false)
            return nil
        case let .ending(since):
            guard clean else {
                state = .latched(since: since, held: false)
                return nil
            }
            state = .idle(lastTap: nil)
            return time - since < Self.threshold ? .cancel(.short) : .stop
        case .idle, .latched:
            return nil
        }
    }

    /// The time `press` asked for. `clean`: still nothing else since the press.
    /// Also called at the release, before `release`: a press held past the
    /// threshold starts even when its timer has not fired yet.
    public mutating func tick(at time: TimeInterval, clean: Bool) -> Action? {
        guard case let .pending(since) = state, time - since >= Self.threshold - 0.001 else { return nil }
        guard clean else {
            state = .spoiled
            return nil
        }
        state = .holding(since: since)
        return .start
    }

    /// ⎋, held long enough.
    public mutating func escape() -> Action? {
        guard recording else { return nil }
        state = .idle(lastTap: nil)
        return .cancel(.escape)
    }

    /// Main ended the recording itself (no microphone, too long): no action.
    public mutating func end() {
        switch state {
        case .holding, .latched, .ending: state = .idle(lastTap: nil)
        case .idle, .pending, .tapping, .spoiled, .armed: break
        }
    }

    /// The machine a press of `trigger` goes to, when several shortcuts start
    /// the dictation (a chord and Fn): this one when it has that trigger; a
    /// hands-free recording handed to it, its start kept, so any shortcut
    /// ends it as its own would (a chord's release, Fn's clean release in tap
    /// mode); a new one when at rest; nil while a press of the other kind is
    /// under way: one dictation at a time.
    public func taking(_ trigger: Trigger) -> DictationGesture? {
        if trigger == self.trigger { return self }
        switch state {
        case .latched(_, held: false):
            var handed = DictationGesture(mode: mode, trigger: trigger)
            handed.state = state
            return handed
        case .idle: return DictationGesture(mode: mode, trigger: trigger)
        case .pending, .tapping, .spoiled, .armed, .holding, .latched, .ending: return nil
        }
    }

    /// The shortcut changed under a recording: its release will not come, so
    /// the recording goes on hands-free and the next press of the new key ends it.
    public func carried(into mode: DictationMode, trigger: Trigger) -> DictationGesture {
        var next = DictationGesture(mode: mode, trigger: trigger)
        switch state {
        case let .holding(since), let .latched(since, _), let .ending(since):
            next.state = .latched(since: since, held: false)
        case .idle, .pending, .tapping, .spoiled, .armed:
            break
        }
        return next
    }
}

/// A press of one key alone that started nothing and made no sound (ADR
/// 056), for the helper's log: its name only, never what was typed with it,
/// so the misses can be counted.
public enum PressMiss: String, Sendable {
    /// Alone, let go under the threshold (also the first half of a double tap).
    case short = "press-short"
    /// Held the threshold at least, but another key, a click or a modifier came with it.
    case spoiled = "press-spoiled"

    /// `state`: the machine's just before `release`, its timer checked;
    /// `clean` as given to `release`; `heldFor`: since the press. A quick key
    /// combination (Fn+← under the threshold) is no miss.
    public static func of(state: DictationGesture.State, clean: Bool, heldFor: TimeInterval) -> PressMiss? {
        switch state {
        case .pending:
            if clean { return .short }
            return heldFor >= DictationGesture.threshold ? .spoiled : nil
        case .spoiled:
            return heldFor >= DictationGesture.threshold ? .spoiled : nil
        case .idle, .tapping, .armed, .holding, .latched, .ending:
            return nil
        }
    }
}

/// Which of the dictation's chords is held (ADR 056): one at a time, so
/// another chord's press or release is never this press's.
public struct ChordHold: Equatable, Sendable {
    public private(set) var held: Int?

    public init() {}

    /// A chord went down; `taken`: the gesture takes a chord's press now.
    /// True when the press goes to the gesture.
    public mutating func press(_ index: Int, taken: Bool) -> Bool {
        guard held == nil || held == index, taken else { return false }
        held = index
        return true
    }

    /// A chord came up; `taken`: the gesture takes a chord's release now.
    /// The held chord's release always lets it go, even when the gesture no
    /// longer takes it (a key alone pressed meanwhile), so the next chord is
    /// never blocked. True when the release goes to the gesture.
    public mutating func release(_ index: Int, taken: Bool) -> Bool {
        guard held == index else { return false }
        held = nil
        return taken
    }
}

/// Fn answers at its press, as Hex's key does (ADR 056, Téo's choice
/// 2026-12-06): a clean press of Fn plays the start sound and shows the
/// capsule `grace` after it, without waiting for the threshold. Until the
/// threshold, the press is checked every `every`: spoiled (another key, a
/// modifier, a click: Fn+←) or let go too soon, the sound fades and the
/// capsule goes, and nothing was ever sent. At the threshold the dictation
/// starts as before, its sound already out. Other keys alone keep the
/// threshold: ⌥ and ⌘ alone also type (⌥( is { on a French keyboard).
public struct EarlyAnswer: Equatable, Sendable {
    /// A chord's key coming this soon after Fn is no press of Fn: no sound at all.
    public static let grace: TimeInterval = 0.04
    /// How often the press is checked until its threshold (only while Fn is held).
    public static let every: TimeInterval = 0.01

    public enum Step: Equatable, Sendable {
        /// The start sound and the capsule.
        case show
        /// The sound fades, the capsule goes.
        case retract
    }

    enum Phase: Equatable, Sendable {
        case idle
        case waiting(since: TimeInterval)
        case shown
    }

    private(set) var phase: Phase = .idle

    public init() {}

    /// Only Fn (and 🌐) answers at its press.
    public static func applies(to key: SoloKey) -> Bool {
        key == .fn
    }

    /// Whether the start sound is out for the press under way.
    public var shown: Bool { phase == .shown }

    /// A clean press of Fn, waiting for its threshold: when to check it first.
    public mutating func press(at time: TimeInterval) -> TimeInterval {
        phase = .waiting(since: time)
        return time + Self.every
    }

    /// A check while the press waits; `clean`: nothing else since it. Says
    /// what to show or take back, and when to check again (nil: no more).
    public mutating func check(at time: TimeInterval, clean: Bool) -> (step: Step?, wake: TimeInterval?) {
        switch phase {
        case .idle:
            return (nil, nil)
        case let .waiting(since):
            guard clean else {
                phase = .idle
                return (nil, nil)
            }
            guard time - since >= Self.grace - 0.001 else { return (nil, time + Self.every) }
            phase = .shown
            return (.show, time + Self.every)
        case .shown:
            guard clean else {
                phase = .idle
                return (.retract, nil)
            }
            return (nil, time + Self.every)
        }
    }

    /// The dictation started at the threshold: true when its sound is already out.
    public mutating func started() -> Bool {
        defer { phase = .idle }
        return phase == .shown
    }

    /// The press ended without a start (too short, spoiled): what to take back.
    public mutating func ended() -> Step? {
        defer { phase = .idle }
        return phase == .shown ? .retract : nil
    }
}
