// Ported from Hex (github.com/anomalyco/hex, MIT, Copyright (c) 2026 Christopher Langton):
// crates/capture/src/window_log.rs (the window record, its filters and the sampling rules) and
// `WindowSnapshot`, `WindowEntry`, `CursorSample` of crates/router/src/model.rs, at commit 2bf034f.
// See HEX-LICENSE and UPSTREAM.md beside this file.
//
// Sondine keeps each window's app (owner name, bundle id, pid), id, layer, frame and alpha, never
// its title: `kCGWindowName` is not read (ADR 065). Autocrop needs frames only.

import AppKit
import CoreGraphics

// MARK: - The record

/// One window of a snapshot, in points from the target's top-left corner.
public struct WindowEntry: Codable, Sendable, Equatable {
    public var id: UInt32
    public var app: String
    public var bundleId: String?
    /// `false` for agent apps (menu-bar utilities, overlays) whose windows are rarely what an
    /// annotation is about.
    public var regular: Bool
    /// `[x, y, width, height]`. Windows that hang off the target keep their full size, so `x`
    /// and `y` can be negative.
    public var bounds: SIMD4<Int32>
    /// `0` for normal windows, `20` for the Dock, `24` for the menu bar, up to `101` for an
    /// app's floating panels and pop-up menus.
    public var layer: Int32
    /// The frontmost app's frontmost normal window.
    public var frontmost: Bool

    public init(id: UInt32, app: String, bundleId: String? = nil, regular: Bool = true, bounds: SIMD4<Int32>, layer: Int32 = 0, frontmost: Bool = false) {
        self.id = id
        self.app = app
        self.bundleId = bundleId
        self.regular = regular
        self.bounds = bounds
        self.layer = layer
        self.frontmost = frontmost
    }

    enum CodingKeys: String, CodingKey { case id, app, bundleId, regular, bounds, layer, frontmost }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(UInt32.self, forKey: .id)
        app = try c.decode(String.self, forKey: .app)
        bundleId = try c.decodeIfPresent(String.self, forKey: .bundleId)
        regular = try c.decodeIfPresent(Bool.self, forKey: .regular) ?? true
        bounds = try c.decode(SIMD4<Int32>.self, forKey: .bounds)
        layer = try c.decode(Int32.self, forKey: .layer)
        frontmost = try c.decodeIfPresent(Bool.self, forKey: .frontmost) ?? false
    }

    /// As Hex writes it: `bundleId` when known, `regular` when false, `frontmost` when true.
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(app, forKey: .app)
        try c.encodeIfPresent(bundleId, forKey: .bundleId)
        if !regular { try c.encode(regular, forKey: .regular) }
        try c.encode(bounds, forKey: .bounds)
        try c.encode(layer, forKey: .layer)
        if frontmost { try c.encode(frontmost, forKey: .frontmost) }
    }
}

/// The on-screen windows at one moment, front to back.
public struct WindowSnapshot: Codable, Sendable, Equatable {
    /// Milliseconds from the annotation's start.
    public var t: UInt64
    public var windows: [WindowEntry]

    public init(t: UInt64, windows: [WindowEntry]) {
        self.t = t
        self.windows = windows
    }
}

/// `[tMs, x, y]` with `x`, `y` normalized to the target (`0...1`), like clicks.
public struct CursorSample: Codable, Sendable, Equatable {
    public var t: UInt64
    public var x: Float
    public var y: Float

    public init(_ t: UInt64, _ x: Float, _ y: Float) {
        self.t = t
        self.x = x
        self.y = y
    }

    public init(from decoder: Decoder) throws {
        var c = try decoder.unkeyedContainer()
        t = try c.decode(UInt64.self)
        x = try c.decode(Float.self)
        y = try c.decode(Float.self)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.unkeyedContainer()
        try c.encode(t)
        try c.encode(x)
        try c.encode(y)
    }
}

/// What an annotation logged of the windows and the cursor (Hex's `ActivityLog`), and when the
/// next window snapshot is due. Snapshots are stored only when the list changed; cursor samples
/// only when the cursor moved 2 pt. The session samples the window list (`snapshotWindows`) when
/// `isDue` says so, and calls `record(at:windows:)`; Hex's rules keep that cheap: at the start,
/// right after a request (ink starts, a click), when the frontmost app changes, at most every
/// 500 ms while the cursor moves, every 2 s otherwise, and once more at the end.
public struct WindowLog: Sendable, Equatable {
    /// How often the sampler wakes to sample the cursor and check its triggers.
    public static let tickMs: UInt64 = 66
    /// Snapshots while the cursor moves are at most this often (about 2 Hz).
    public static let movingIntervalMs: UInt64 = 500
    /// A snapshot even when nothing seems to happen, to catch windows opening without input.
    public static let idleIntervalMs: UInt64 = 2_000
    /// Cursor samples closer than this to the previous one (in target points) are dropped.
    public static let cursorMinMovePt: Double = 2

    public private(set) var windows: [WindowSnapshot] = []
    public private(set) var cursor: [CursorSample] = []
    /// Window-list samples taken and the time they took, for the log line at the end.
    public private(set) var snapshotCalls: UInt32 = 0
    public private(set) var snapshotMs: Double = 0
    private var lastSnapshotMs: UInt64?
    private var lastFront: Int32?
    private var cursorAtSnapshot: SIMD2<Double>?

    public init() {}

    /// Forgets what was logged from `tMs` on (a capture thrown away, ADR 065): the next
    /// snapshot is due at once.
    public mutating func drop(from tMs: UInt64) {
        windows.removeAll { $0.t >= tMs }
        cursor.removeAll { $0.t >= tMs }
        lastSnapshotMs = nil
        lastFront = nil
        cursorAtSnapshot = nil
    }

    /// Whether a window snapshot is due at `tMs`: the first one, a `requested` one (ink started,
    /// a click), the frontmost app changed, the cursor moved and 500 ms passed, or 2 s passed.
    public func isDue(at tMs: UInt64, requested: Bool = false, frontPid: Int32? = nil, cursor: SIMD2<Double>? = nil) -> Bool {
        guard let last = lastSnapshotMs else { return true }
        let since = tMs >= last ? tMs - last : 0
        return requested || frontPid != lastFront || (cursor != cursorAtSnapshot && since >= Self.movingIntervalMs) || since >= Self.idleIntervalMs
    }

    /// Records a sample of the window list taken at `tMs`, stored unless identical to the last
    /// stored one. `frontPid` and `cursor` are what `isDue` compares the next time against.
    @discardableResult
    public mutating func record(at tMs: UInt64, windows list: [WindowEntry], frontPid: Int32? = nil, cursor point: SIMD2<Double>? = nil, costMs: Double = 0) -> Bool {
        snapshotCalls += 1
        snapshotMs += costMs
        lastSnapshotMs = tMs
        lastFront = frontPid
        cursorAtSnapshot = point
        if windows.last?.windows == list { return false }
        windows.append(WindowSnapshot(t: tMs, windows: list))
        return true
    }

    /// Records the cursor at `(xPt, yPt)` target points unless it is within `cursorMinMovePt` of
    /// the last sample or outside the target.
    @discardableResult
    public mutating func recordCursor(at tMs: UInt64, xPt: Double, yPt: Double, frame: TargetFrame) -> Bool {
        let (w, h) = (max(frame.width, 1), max(frame.height, 1))
        guard (0 ... w).contains(xPt), (0 ... h).contains(yPt) else { return false }
        let (lw, lh) = frame.logicalSize
        let nx = windowLogRound4(xPt / w)
        let ny = windowLogRound4(yPt / h)
        if let last = cursor.last {
            let dx = Double(nx - last.x) * lw
            let dy = Double(ny - last.y) * lh
            if (dx * dx + dy * dy).squareRoot() < Self.cursorMinMovePt { return false }
        }
        cursor.append(CursorSample(tMs, nx, ny))
        return true
    }
}

private func windowLogRound4(_ v: Double) -> Float { Float((v * 10_000).rounded() / 10_000) }

// MARK: - Raw windows and their filters

/// One window as the window server reported it, in global top-left points. No title.
public struct RawWindow: Sendable, Equatable {
    public var id: UInt32
    public var pid: Int32
    public var owner: String
    /// `[x, y, width, height]`.
    public var bounds: SIMD4<Double>
    public var layer: Int32
    public var alpha: Double

    public init(id: UInt32, pid: Int32, owner: String, bounds: SIMD4<Double>, layer: Int32, alpha: Double = 1) {
        self.id = id
        self.pid = pid
        self.owner = owner
        self.bounds = bounds
        self.layer = layer
        self.alpha = alpha
    }
}

/// What the log needs to know about a window's app.
public struct AppMeta: Sendable, Equatable {
    public var bundleId: String?
    /// A Dock app (`NSApplication.ActivationPolicy.regular`), not an agent or overlay.
    public var regular: Bool

    public init(bundleId: String?, regular: Bool) {
        self.bundleId = bundleId
        self.regular = regular
    }
}

/// Highest window level that is still an app's own window: floating panels, status-level
/// launchers (25) and pop-up menus (101). Above are screen savers, shields and overlays.
public let panelLayerMax: Int32 = 101
/// Pop-up menus, which belong to whichever app opened them, at the top of the panel range.
let popupMenuLayer: Int32 = 101

/// System owners whose floating windows are chrome rather than anything an annotation is about.
private let passivePanelOwners = ["Window Server", "Control Center", "Notification Center", "SystemUIServer", "Dock", "Spotlight"]

/// Apps whose windows are macOS asking the user something: privacy alerts, password sheets.
private let systemPromptOwners = ["UserNotificationCenter", "SecurityAgent"]

/// Whether `owner` is macOS showing its own chrome (menu bar extras, notifications, the Dock).
public func isPassiveSystemOwner(_ owner: String) -> Bool {
    let trimmed = owner.trimmingCharacters(in: .whitespaces)
    return passivePanelOwners.contains { trimmed.caseInsensitiveCompare($0) == .orderedSame }
}

/// Whether `w` is a substantive floating panel: big enough to show content (a card, a picker),
/// not a system overlay or a pop-up menu.
public func isSubstantivePanel(_ w: RawWindow) -> Bool {
    (1 ... panelLayerMax).contains(w.layer) && w.layer != popupMenuLayer && w.bounds[2] >= 120 && w.bounds[3] >= 80
        && !isPassiveSystemOwner(w.owner) && !isSystemPrompt(w)
}

/// The app whose floating panel has the keys while `front` stays the active app (a launcher's
/// non-activating panel). `focused` is the app said to have the keys; it counts when it shows a
/// window at a normal or floating level.
public func panelFront(_ raw: [RawWindow], front: Int32?, focused: Int32?, ownPid: Int32) -> Int32? {
    guard let focused, focused != front, focused != ownPid else { return nil }
    let shows = raw.contains {
        $0.pid == focused && $0.alpha > 0.01 && (0 ... panelLayerMax).contains($0.layer) && $0.bounds[2] >= 24 && $0.bounds[3] >= 16
    }
    return shows ? focused : nil
}

/// Whether the topmost normal window on screen (in `raw`, front to back) is this process's.
public func ownWindowInFront(_ raw: [RawWindow], ownPid: Int32) -> Bool {
    raw.first { $0.layer == 0 && $0.alpha > 0.01 && $0.bounds[2] >= 80 && $0.bounds[3] >= 80 }?.pid == ownPid
}

/// Whether `w` is the host's chrome rather than one of its app windows: a window it named
/// (`excluded`: the ink overlay, the island), or any window of this process above the normal
/// level.
public func isOwnChrome(_ w: RawWindow, ownPid: Int32, excluded: [UInt32]) -> Bool {
    excluded.contains(w.id) || (w.pid == ownPid && w.layer != 0)
}

/// The menu bar: the window server's window at the main menu level. Hex also matched its title
/// ("Menubar"); Sondine reads no titles.
func isMenuBar(owner: String, layer: Int32) -> Bool { layer == 24 && owner == "Window Server" }

/// Keeps normal windows (plus regular apps' panels and menus, and the frontmost app's even when
/// it is a menu bar app), the menu bar and the Dock that overlap the target, converts them to
/// target points and marks the frontmost app's window: its first normal one, else its largest
/// panel. The host's own chrome is left out. The Dock's own window covers the whole display, so
/// it is replaced by `dock` (the strip the Dock reserves, global points) or dropped when it hides.
public func filterWindows(
    _ raw: [RawWindow],
    frame: TargetFrame,
    ownPid: Int32,
    excluded: [UInt32],
    frontmostPid: Int32?,
    dock: SIMD4<Double>?,
    appMeta: (Int32) -> AppMeta
) -> [WindowEntry] {
    func boundsOf(_ w: RawWindow) -> SIMD4<Double>? {
        w.layer == 20 && w.owner == "Dock" ? dock : w.bounds
    }
    func visible(_ w: RawWindow) -> Bool {
        guard let b = boundsOf(w) else { return false }
        let overlaps = b[0] < frame.x + frame.width && b[0] + b[2] > frame.x && b[1] < frame.y + frame.height && b[1] + b[3] > frame.y
        return !isOwnChrome(w, ownPid: ownPid, excluded: excluded) && w.alpha > 0.01 && b[2] >= 24 && b[3] >= 16 && overlaps
    }
    let frontId: UInt32? = frontmostPid.flatMap { pid in
        let own = raw.filter { $0.pid == pid && visible($0) }
        if let normal = own.first(where: { $0.layer == 0 }) { return normal.id }
        var largest: RawWindow?
        for w in own where (1 ... panelLayerMax).contains(w.layer) {
            // Hex's `max_by` keeps the last of equals.
            if let l = largest, w.bounds[2] * w.bounds[3] < l.bounds[2] * l.bounds[3] { continue }
            largest = w
        }
        return largest?.id
    }
    var out: [WindowEntry] = []
    for w in raw {
        guard visible(w), let b = boundsOf(w) else { continue }
        let isDock = w.layer == 20 && w.owner == "Dock"
        let menubar = isMenuBar(owner: w.owner, layer: w.layer)
        let meta = appMeta(w.pid)
        let panel = (1 ... panelLayerMax).contains(w.layer) && (meta.regular || w.pid == frontmostPid || isSubstantivePanel(w))
        guard w.layer == 0 || menubar || isDock || panel else { continue }
        out.append(WindowEntry(
            id: w.id,
            app: w.owner,
            bundleId: meta.bundleId,
            regular: meta.regular,
            bounds: SIMD4(windowLogInt32(b[0] - frame.x), windowLogInt32(b[1] - frame.y), windowLogInt32(b[2]), windowLogInt32(b[3])),
            layer: w.layer,
            frontmost: w.id == frontId
        ))
    }
    return out
}

private func windowLogInt32(_ v: Double) -> Int32 {
    guard v.isFinite else { return 0 }
    return Int32(min(max(v.rounded(), Double(Int32.min)), Double(Int32.max)))
}

/// `items` front to back by their windows' places in `raw` (the window server's list, front to
/// back). Windows `raw` doesn't list keep their order, behind the rest.
public func inZOrder<T>(_ items: [T], _ raw: [RawWindow], id: (T) -> UInt32) -> [T] {
    let keyed = items.enumerated().map { offset, item in
        (key: raw.firstIndex { $0.id == id(item) } ?? Int.max, offset: offset, item: item)
    }
    return keyed.sorted { ($0.key, $0.offset) < ($1.key, $1.offset) }.map(\.item)
}

/// Whether `owner` asks the user something on macOS's behalf: a privacy alert or a password sheet.
public func isSystemPromptOwner(_ owner: String) -> Bool {
    systemPromptOwners.contains(owner.trimmingCharacters(in: .whitespaces))
}

func isSystemPrompt(_ w: RawWindow) -> Bool { w.alpha > 0.01 && isSystemPromptOwner(w.owner) }

/// System prompts overlapping `frame`, by window id, sorted.
public func systemPromptsOver(_ raw: [RawWindow], frame: TargetFrame) -> [UInt32] {
    raw.filter { w in
        let b = w.bounds
        return isSystemPrompt(w) && b[0] < frame.x + frame.width && b[0] + b[2] > frame.x && b[1] < frame.y + frame.height && b[1] + b[3] > frame.y
    }.map(\.id).sorted()
}

/// A macOS question is in view: a system prompt, or a second System Settings window (an alert)
/// while System Settings is in front.
public func macosIsAsking(_ raw: [RawWindow]) -> Bool {
    let normal = raw.filter { $0.layer == 0 && $0.alpha > 0.01 }
    return raw.contains(where: isSystemPrompt)
        || (normal.first?.owner == "System Settings" && normal.filter { $0.owner == "System Settings" }.count > 1)
}

/// Whether a global point is on a system prompt, so a click there answers macOS.
public func systemPromptAt(_ raw: [RawWindow], x: Double, y: Double) -> Bool {
    raw.contains { w in
        let b = w.bounds
        return isSystemPrompt(w) && x >= b[0] && x <= b[0] + b[2] && y >= b[1] && y <= b[1] + b[3]
    }
}

/// Whether the topmost window under a global point (in `raw`, front to back) is one `ours`
/// accepts, looking through `passthrough` windows (click-through overlays).
public func ownedWindowAt(_ raw: [RawWindow], x: Double, y: Double, passthrough: [UInt32], ours: (RawWindow) -> Bool) -> Bool {
    let top = raw.first { w in
        let b = w.bounds
        return w.alpha > 0.01 && x >= b[0] && x <= b[0] + b[2] && y >= b[1] && y <= b[1] + b[3] && !passthrough.contains(w.id)
    }
    return top.map(ours) ?? false
}

// MARK: - macOS

/// Reads the on-screen window list (front to back) from the window server: number, owner pid
/// and name, layer, alpha and bounds. Never `kCGWindowName`.
public func rawWindows() -> [RawWindow] {
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
        return []
    }
    return list.compactMap { dict in
        guard let boundsDict = dict[kCGWindowBounds as String] as? NSDictionary,
              let rect = CGRect(dictionaryRepresentation: boundsDict as CFDictionary)
        else { return nil }
        return RawWindow(
            id: (dict[kCGWindowNumber as String] as? NSNumber)?.uint32Value ?? 0,
            pid: (dict[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value ?? 0,
            owner: dict[kCGWindowOwnerName as String] as? String ?? "",
            bounds: SIMD4(rect.origin.x, rect.origin.y, rect.size.width, rect.size.height),
            layer: (dict[kCGWindowLayer as String] as? NSNumber)?.int32Value ?? 0,
            alpha: (dict[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1
        )
    }
}

/// The app behind `pid`: its bundle id and whether it is a Dock app.
public func appMeta(pid: Int32) -> AppMeta {
    guard let app = NSRunningApplication(processIdentifier: pid) else { return AppMeta(bundleId: nil, regular: false) }
    return AppMeta(bundleId: app.bundleIdentifier, regular: app.activationPolicy == .regular)
}

/// The frontmost app's pid, unless it is this process.
public func frontmostExternalPid(ownPid: Int32 = ProcessInfo.processInfo.processIdentifier) -> Int32? {
    guard let pid = NSWorkspace.shared.frontmostApplication?.processIdentifier, pid > 0, pid != ownPid else { return nil }
    return pid
}

/// The strip the Dock reserves on the display at `frame` (global top-left points), from the
/// difference between the screen's frame and visible frame. `nil` when the Dock hides.
@MainActor
public func dockRect(frame: TargetFrame) -> SIMD4<Double>? {
    let screens = NSScreen.screens
    // AppKit's origin is the primary display's bottom-left corner, y up.
    guard let primaryHeight = screens.first?.frame.size.height else { return nil }
    func flip(_ r: NSRect) -> SIMD4<Double> {
        SIMD4(r.origin.x, primaryHeight - r.origin.y - r.size.height, r.size.width, r.size.height)
    }
    guard let screen = screens.first(where: {
        let f = flip($0.frame)
        return abs(f[0] - frame.x) < 1 && abs(f[1] - frame.y) < 1 && abs(f[2] - frame.width) < 1 && abs(f[3] - frame.height) < 1
    }) else { return nil }
    let f = flip(screen.frame)
    let v = flip(screen.visibleFrame)
    let (left, right, bottom) = (v[0] - f[0], (f[0] + f[2]) - (v[0] + v[2]), (f[1] + f[3]) - (v[1] + v[3]))
    // A hidden Dock still leaves a few points at the edge.
    let minimum = 8.0
    if bottom >= minimum { return SIMD4(f[0], v[1] + v[3], f[2], bottom) }
    if left >= minimum { return SIMD4(f[0], v[1], left, v[3]) }
    if right >= minimum { return SIMD4(v[0] + v[2], v[1], right, v[3]) }
    return nil
}

/// One snapshot of the windows overlapping `frame`, front to back. `cache` keeps each pid's app
/// lookup for the annotation's length. `excluded` is Sondine's own chrome by window id.
public func snapshotWindows(
    frame: TargetFrame,
    dock: SIMD4<Double>?,
    excluded: [UInt32],
    frontmostPid: Int32?,
    cache: inout [Int32: AppMeta]
) -> [WindowEntry] {
    autoreleasepool {
        let raw = rawWindows()
        return filterWindows(
            raw,
            frame: frame,
            ownPid: ProcessInfo.processInfo.processIdentifier,
            excluded: excluded,
            frontmostPid: frontmostPid,
            dock: dock
        ) { pid in
            if let known = cache[pid] { return known }
            let meta = appMeta(pid: pid)
            cache[pid] = meta
            return meta
        }
    }
}
