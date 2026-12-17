// Ported from Hex (github.com/anomalyco/hex, MIT, Copyright (c) 2026 Christopher Langton):
// crates/capture-core/src/time.rs and session.rs's `FirstFrame`, at commit 2bf034f.
// See HEX-LICENSE and UPSTREAM.md beside this file.

import Darwin

/// The Mach timebase: nanoseconds = ticks × numer / denom.
public struct Timebase: Sendable, Equatable, Codable {
    public let numer: UInt32
    public let denom: UInt32

    public init(numer: UInt32, denom: UInt32) {
        self.numer = numer
        self.denom = denom
    }

    /// The kernel's timebase. It never changes while the machine runs.
    public static var current: Timebase {
        var info = mach_timebase_info_data_t()
        mach_timebase_info(&info)
        guard info.numer != 0, info.denom != 0 else { return Timebase(numer: 1, denom: 1) }
        return Timebase(numer: info.numer, denom: info.denom)
    }

    func nanos(ticks: UInt64) -> UInt64 { scale(ticks, numer, denom) }
    func ticks(nanos: UInt64) -> UInt64 { scale(nanos, denom, numer) }
}

private func scale(_ value: UInt64, _ numer: UInt32, _ denom: UInt32) -> UInt64 {
    let (high, low) = value.multipliedFullWidth(by: UInt64(numer))
    let divisor = UInt64(max(denom, 1))
    guard high < divisor else { return .max }
    return divisor.dividingFullWidth((high, low)).quotient
}

/// A point on the Mach host clock (`mach_absolute_time`), the clock ScreenCaptureKit's frame
/// display times and `NSEvent` timestamps use.
public struct HostTime: Sendable, Equatable, Comparable, Hashable {
    public let ticks: UInt64

    public init(ticks: UInt64) { self.ticks = ticks }

    public static var now: HostTime { HostTime(ticks: mach_absolute_time()) }

    public static func fromNanos(_ nanos: UInt64, timebase: Timebase = .current) -> HostTime {
        HostTime(ticks: timebase.ticks(nanos: nanos))
    }

    public func nanos(timebase: Timebase = .current) -> UInt64 { timebase.nanos(ticks: ticks) }

    public static func < (a: HostTime, b: HostTime) -> Bool { a.ticks < b.ticks }
}

/// Whole milliseconds from `start` to `end`, if `end` is not earlier.
public func hostDeltaMillis(_ start: HostTime, _ end: HostTime, timebase: Timebase = .current) -> UInt64? {
    guard end.ticks >= start.ticks else { return nil }
    return timebase.nanos(ticks: end.ticks - start.ticks) / 1_000_000
}

/// The host clock and the continuous clock read together at an annotation's start. Sondine's
/// audio chunks are timed on `mach_continuous_time` (architecture §3); ScreenCaptureKit and the
/// pointer on `mach_absolute_time`. The two differ by the time the Mac slept, and an annotation
/// ends when the Mac sleeps, so one pair maps every time inside it.
public struct ClockPair: Sendable, Equatable, Codable {
    public let hostTicks: UInt64
    public let continuousTicks: UInt64
    public let timebase: Timebase

    public init(hostTicks: UInt64, continuousTicks: UInt64, timebase: Timebase) {
        self.hostTicks = hostTicks
        self.continuousTicks = continuousTicks
        self.timebase = timebase
    }

    /// Both clocks now, read back to back, the host clock read twice around the continuous one
    /// and averaged so the pair is off by half a read at most.
    public static func now() -> ClockPair {
        let before = mach_absolute_time()
        let continuous = mach_continuous_time()
        let after = mach_absolute_time()
        return ClockPair(hostTicks: before / 2 + after / 2 + (before & after & 1), continuousTicks: continuous, timebase: .current)
    }

    /// A host time as nanoseconds on the continuous clock.
    public func continuousNanos(_ host: HostTime) -> UInt64 {
        let base = timebase.nanos(ticks: continuousTicks)
        if host.ticks >= hostTicks {
            return base &+ timebase.nanos(ticks: host.ticks - hostTicks)
        }
        let back = timebase.nanos(ticks: hostTicks - host.ticks)
        return base > back ? base - back : 0
    }
}

/// A canonical, non-negative rational timestamp, compared exactly.
public struct MediaTime: Sendable, Equatable, Comparable, Hashable {
    public let value: Int64
    public let timescale: Int32

    public static let zero = MediaTime(uncheckedValue: 0, timescale: 1)

    private init(uncheckedValue: Int64, timescale: Int32) {
        value = uncheckedValue
        self.timescale = timescale
    }

    /// A normalized `value / timescale`, or nil when negative, non-positive in scale, or too large.
    public init?(_ value: Int64, _ timescale: Int32) {
        guard value >= 0, timescale > 0 else { return nil }
        guard let time = MediaTime.ratio(Int128(value), Int128(timescale)) else { return nil }
        self = time
    }

    public static func fromMillis(_ millis: UInt64) -> MediaTime? { ratio(Int128(millis), 1_000) }

    public func adding(_ other: MediaTime) -> MediaTime? {
        MediaTime.ratio(
            Int128(value) * Int128(other.timescale) + Int128(other.value) * Int128(timescale),
            Int128(timescale) * Int128(other.timescale)
        )
    }

    /// Rounds up to whole milliseconds.
    public var ceilMillis: UInt64? {
        let numerator = Int128(value) * 1_000
        let denominator = Int128(timescale)
        let (quotient, remainder) = numerator.quotientAndRemainder(dividingBy: denominator)
        return UInt64(exactly: quotient + (remainder != 0 ? 1 : 0))
    }

    public var seconds: Double { Double(value) / Double(timescale) }

    private static func ratio(_ numerator: Int128, _ denominator: Int128) -> MediaTime? {
        guard numerator >= 0, denominator > 0 else { return nil }
        if numerator == 0 { return .zero }
        var (a, b) = (numerator, denominator)
        while b != 0 { (a, b) = (b, a % b) }
        guard let value = Int64(exactly: numerator / a), let scale = Int32(exactly: denominator / a) else { return nil }
        return MediaTime(uncheckedValue: value, timescale: scale)
    }

    public static func < (a: MediaTime, b: MediaTime) -> Bool {
        Int128(a.value) * Int128(b.timescale) < Int128(b.value) * Int128(a.timescale)
    }
}

/// What ScreenCaptureKit says of a frame (`SCFrameStatus`), without importing it here.
public enum FrameStatus: Sendable, Equatable {
    case complete, idle, blank, suspended, started, stopped
}

/// The host time of the first eligible frame after an output is attached: a piece's time zero.
public struct FirstFrame: Sendable {
    private var attached: UInt64?
    public private(set) var first: UInt64?
    private var closed = false

    public init() {}

    public mutating func arm(attachedTicks: UInt64) {
        if !closed { attached = attachedTicks }
    }

    public mutating func observe(status: FrameStatus?, ptsValid: Bool, displayTime: UInt64?) {
        guard !closed, first == nil, let displayTime, let attached, displayTime >= attached else { return }
        if let status, ![.complete, .idle, .started].contains(status) { return }
        guard ptsValid else { return }
        first = displayTime
    }

    public mutating func close() -> UInt64? {
        closed = true
        return first
    }
}
