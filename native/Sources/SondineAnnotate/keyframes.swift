// Ported from Hex (github.com/anomalyco/hex, MIT, Copyright (c) 2026 Christopher Langton):
// crates/capture/src/keyframes.rs (all of it), `keyframe_budget`, `BASE_KEYFRAMES` and
// `MAX_KEYFRAMES` of crates/router/src/model.rs, and `settled_events` and `describe_event` of
// crates/capture/src/sketch.rs for the events Sondine records, at commit 2bf034f.
// See HEX-LICENSE and UPSTREAM.md beside this file.

import Dispatch
import Foundation

/// Keyframes any annotation may fill from ordinary events.
public let baseKeyframes = 6

/// Ordinary keyframe budget ceiling. Distinct marked screens may overflow it so ink is never lost.
public let maxKeyframes = 12

/// Keyframes an annotation of this length may use: `baseKeyframes` up to 40 s, then one more per
/// 20 s, up to `maxKeyframes` at 2:20. This is a soft limit for distinct marked screens.
public func keyframeBudget(durationMs: UInt64) -> Int {
    min(baseKeyframes + Int(saturatingSub(durationMs, 20_000) / 20_000), maxKeyframes)
}

private let thumbWidth = 64
private let thumbHeight = 36
private let thumbPixels = thumbWidth * thumbHeight
/// Two keyframes closer than this must show different screens.
let frameGapMs: UInt64 = 750

@inline(__always) private func saturatingSub(_ a: UInt64, _ b: UInt64) -> UInt64 { a > b ? a - b : 0 }

@inline(__always) private func saturatingAdd(_ a: UInt64, _ b: UInt64) -> UInt64 {
    let (sum, overflow) = a.addingReportingOverflow(b)
    return overflow ? .max : sum
}

@inline(__always) private func absDiff(_ a: UInt64, _ b: UInt64) -> UInt64 { a > b ? a - b : b - a }

/// The first index whose element fails `belongs`, the elements that pass being a prefix (Rust's
/// `partition_point`).
private func partitionPoint<T>(_ items: [T], _ belongs: (T) -> Bool) -> Int {
    var (lo, hi) = (0, items.count)
    while lo < hi {
        let mid = (lo + hi) / 2
        if belongs(items[mid]) { lo = mid + 1 } else { hi = mid }
    }
    return lo
}

/// `items` sorted by `key`, keeping the order of equal keys (Rust's stable sorts).
private func stableSorted<T, K: Comparable>(_ items: [T], by key: (T) -> K) -> [T] {
    items.enumerated().sorted { a, b in
        let (ka, kb) = (key(a.element), key(b.element))
        return ka < kb || (ka == kb && a.offset < b.offset)
    }.map(\.element)
}

/// `body(i)` for each index, on every core, results in order.
private func concurrentMap<T: Sendable>(_ count: Int, _ body: @Sendable (Int) -> T) -> [T] {
    var results = [T?](repeating: nil, count: count)
    results.withUnsafeMutableBufferPointer { buffer in
        nonisolated(unsafe) let slots = buffer
        DispatchQueue.concurrentPerform(iterations: count) { slots[$0] = body($0) }
    }
    return results.map { $0! }
}

// MARK: Luma

/// Sample the centers of a fixed grid; cost is independent of capture resolution.
private func lumaThumbnail(_ frame: RgbaFrame) -> [Float] {
    var thumbnail = [Float](repeating: 0, count: thumbPixels)
    if frame.width <= 0 || frame.height <= 0 {
        return thumbnail
    }
    let (width, height) = (frame.width, frame.height)
    frame.rgba.withUnsafeBufferPointer { pixels in
        for y in 0 ..< thumbHeight {
            let sy = min((2 * y + 1) * height / (2 * thumbHeight), height - 1)
            for x in 0 ..< thumbWidth {
                let sx = min((2 * x + 1) * width / (2 * thumbWidth), width - 1)
                let offset = (sy * width + sx) * 4
                if offset + 3 <= pixels.count {
                    let luma = 0.2126 * Float(pixels[offset]) + 0.7152 * Float(pixels[offset + 1]) + 0.0722 * Float(pixels[offset + 2])
                    thumbnail[y * thumbWidth + x] = luma / 255
                }
            }
        }
    }
    return thumbnail
}

private func thumbnailDiff(_ a: [Float], _ b: [Float]) -> Float {
    var sum: Float = 0
    for i in 0 ..< thumbPixels {
        sum += abs(a[i] - b[i])
    }
    return min(max(sum / Float(thumbPixels), 0), 1)
}

/// Combines global luma diff with localized `8×6`-block diff (using the 4th-highest block
/// so a moving cursor straddling up to a 2×2 block corner in a small region capture never
/// false-triggers, while real UI transitions across ≥4 blocks register cleanly).
private func sceneTransitionDiff(_ a: [Float], _ b: [Float]) -> Float {
    let global = thumbnailDiff(a, b)
    let (cols, rows) = (8, 6)
    let (bw, bh) = (thumbWidth / cols, thumbHeight / rows)
    var top: [Float] = [0, 0, 0, 0]
    for by in 0 ..< rows {
        for bx in 0 ..< cols {
            var sum: Float = 0
            for y in (by * bh) ..< ((by + 1) * bh) {
                let row = y * thumbWidth
                for x in (bx * bw) ..< ((bx + 1) * bw) {
                    sum += abs(a[row + x] - b[row + x])
                }
            }
            let blockDiff = sum / Float(bw * bh)
            if blockDiff > top[3] {
                top[3] = blockDiff
                top.sort(by: >)
            }
        }
    }
    return max(global, min(max(top[3] * 1.4, 0), 1))
}

/// A scene change Hex counts for navigation: a thumbnail difference over this.
public let sceneChangeDiff: Float = 0.08

/// Watches a capture's stills as they come (ADR 065): each one against the one before, with Hex's
/// scene test. A change keeps the capture going.
public struct SceneWatch: Sendable {
    private var last: [Float]?

    public init() {}

    /// Whether `frame` shows another scene than the still before it.
    public mutating func changed(_ frame: RgbaFrame) -> Bool {
        let thumbnail = lumaThumbnail(frame)
        defer { last = thumbnail }
        guard let last else { return false }
        return sceneTransitionDiff(last, thumbnail) > sceneChangeDiff
    }
}

/// The luma difference of two frames' thumbnails, in `0...1` (Hex's test helper `luma_diff`).
func lumaDiff(_ a: RgbaFrame, _ b: RgbaFrame) -> Float {
    thumbnailDiff(lumaThumbnail(a), lumaThumbnail(b))
}

private let gridCells = 128

/// Mean luma over a grid of up to `gridCells`×`gridCells` cells, so a thin line that appears
/// changes its cell.
private struct LumaGrid: Sendable {
    var columns: Int
    var rows: Int
    var cells: [Float]
}

private func lumaGrid(_ frame: RgbaFrame) -> LumaGrid {
    let (width, height) = (max(frame.width, 0), max(frame.height, 0))
    let (columns, rows) = (min(width, gridCells), min(height, gridCells))
    // Large frames are sampled at up to four pixels per cell side.
    let step = max(max(width, height) / (gridCells * 4), 1)
    let cellX = stride(from: 0, to: width, by: step).map { $0 * columns / width }
    var sums = [UInt32](repeating: 0, count: columns * rows)
    var counts = [UInt32](repeating: 0, count: columns * rows)
    let lineBytes = max(width, 1) * 4
    let lines = min(height, frame.rgba.count / lineBytes)
    frame.rgba.withUnsafeBufferPointer { p in
        for y in stride(from: 0, to: lines, by: step) {
            let row = y * rows / height * columns
            let line = y * lineBytes
            for (k, x) in cellX.enumerated() {
                let o = line + k * step * 4
                // Rec. 709 luma in 1/256ths.
                sums[row + x] += (54 * UInt32(p[o]) + 183 * UInt32(p[o + 1]) + 19 * UInt32(p[o + 2])) >> 8
                counts[row + x] += 1
            }
        }
    }
    let cells = zip(sums, counts).map { Float($0) / 255 / Float(max($1, 1)) }
    return LumaGrid(columns: columns, rows: rows, cells: cells)
}

/// The share of cells inside `rect` (normalized `[x0, y0, x1, y1]`) whose luma changed.
private func regionDiff(_ a: LumaGrid, _ b: LumaGrid, _ rect: [Float]) -> Float {
    if a.columns != b.columns || a.rows != b.rows || a.cells.isEmpty {
        return 1
    }
    func span(_ lo: Float, _ hi: Float, _ n: Int) -> Range<Int> {
        let low = min(Int(max(lo * Float(n), 0)), n - 1)
        let high = min(max(Int(max((hi * Float(n)).rounded(.up), 0)), low + 1), n)
        return low ..< high
    }
    let rows = span(rect[1], rect[3], a.rows)
    let columns = span(rect[0], rect[2], a.columns)
    var changed = 0
    for y in rows {
        for x in columns where abs(a.cells[y * a.columns + x] - b.cells[y * a.columns + x]) > cellChange {
            changed += 1
        }
    }
    return Float(changed) / Float(rows.count * columns.count)
}

// MARK: Candidates

private struct KeyframeCandidate {
    var frame: Int
    var span: (UInt64, UInt64)
    var score: Float
    var reason: KeyframeReason
    var marks: [Int]
    var event: String
    var cursor: [Float]?
}

private func nearestFrame(_ frames: [RgbaFrame], _ t: UInt64) -> Int {
    let after = partitionPoint(frames) { $0.tMs < t }
    if after == 0 {
        return 0
    }
    if after == frames.count {
        return after - 1
    }
    return absDiff(frames[after].tMs, t) < absDiff(frames[after - 1].tMs, t) ? after : after - 1
}

/// The frame for a mark, from an instant its ink was on the filmed screen (Sondine's, ADR 065):
/// the last at or before the mark's end, within it, else the first while its ink is held after
/// it. Hex takes the nearest to the end, which may be after the user moved to another app; with
/// a capture that starts on a stroke, the next frame can already show another window. Nearest
/// only when nothing was filmed under the ink.
func frameUnderInk(_ frames: [RgbaFrame], from t0: UInt64, to t1: UInt64) -> Int {
    let after = partitionPoint(frames) { $0.tMs <= t1 }
    if after > 0, frames[after - 1].tMs >= t0 { return after - 1 }
    if after < frames.count, frames[after].tMs <= t1 + inkHoldMs { return after }
    return nearestFrame(frames, t1)
}

/// Speech that starts a new thought: after clause punctuation, a pause, or a recognizer segment.
private let clauseGapMs: UInt64 = 1_500
/// A spoken cue only cuts a keyframe if its image differs from every keyframe already chosen.
private let cueNovelty: Float = 0.03
/// Marks share a keyframe while the screen around their ink (`inkContext` beyond it, as a
/// fraction of the frame) differs from the latest one's by less than this.
private let sameScreen: Float = 0.05
private let inkContext: Float = 0.08
private let cellChange: Float = 0.04
/// A group of marks on one screen closes past this span or this much ink, so one frame stays
/// legible and its words stay near its ink.
private let groupMs: UInt64 = 20_000
private let groupStrokes = 12
/// A keyframe owns too much when its stretch holds more words or time than this; a frame from
/// inside the stretch is added if the screen changed there.
private let coverageWords: Float = 100
private let coverageMs: Float = 35_000

/// Marks in drawing order, grouped while they were drawn on the same screen with no click or drag
/// (`actions`, sorted times) between them; then neighbouring groups merge until they fit `budget`,
/// same-screen pairs with the least ink first. Distinct screens and flags never merge.
/// The budget is soft: preserving ink on its own screen takes precedence.
private func groupMarks(_ frames: [RgbaFrame], _ marks: [Mark], _ actions: [UInt64], _ budget: Int) -> [[Int]] {
    let at = marks.map { nearestFrame(frames, $0.t1) }
    let drawnFrames = Array(Set(marks.indices.filter { marks[$0].shape != .flag }.map { at[$0] })).sorted()
    let computed = concurrentMap(drawnFrames.count) { lumaGrid(frames[drawnFrames[$0]]) }
    let grids = Dictionary(uniqueKeysWithValues: zip(drawnFrames, computed))
    func grid(_ i: Int) -> LumaGrid? { grids[at[i]] }
    func drawn(_ group: [Int]) -> Bool { marks[group[0]].shape != .flag }
    func ink(_ group: [Int]) -> Int { group.reduce(0) { $0 + marks[$1].strokes.count } }
    // How far the screen around the marks' ink was, as each was drawn, from the screen at
    // `last`, where the keyframe will be.
    func spread(_ group: [Int], _ last: Int) -> Float {
        group.map { j -> Float in
            let b = marks[j].boxNorm
            let around = [max(b[0] - inkContext, 0), max(b[1] - inkContext, 0), min(b[2] + inkContext, 1), min(b[3] + inkContext, 1)]
            if let a = grid(j), let b = grid(last) {
                return regionDiff(a, b, around)
            }
            return 1
        }.reduce(0, max)
    }
    let order = stableSorted(Array(marks.indices)) { marks[$0].t1 }
    var groups: [[Int]] = []
    for i in order {
        func acted(_ j: Int) -> Bool {
            partitionPoint(actions) { $0 <= marks[j].t1 } < partitionPoint(actions) { $0 < marks[i].t0 }
        }
        if let group = groups.last,
           marks[i].shape != .flag,
           drawn(group),
           saturatingSub(marks[i].t1, marks[group[0]].t0) <= groupMs,
           ink(group) + marks[i].strokes.count <= groupStrokes,
           !acted(group.last!),
           spread(group, i) < sameScreen {
            groups[groups.count - 1].append(i)
        } else {
            groups.append([i])
        }
    }
    // Rank only safe, same-screen merges by their combined ink.
    func cost(_ k: Int) -> Int? {
        if k == 0 || !drawn(groups[k - 1]) || !drawn(groups[k]) {
            return nil
        }
        let merged = groups[k - 1] + groups[k]
        return spread(merged, groups[k].last!) < sameScreen ? ink(merged) : nil
    }
    var costs = groups.indices.map { cost($0) }
    while groups.count > budget {
        var best: (k: Int, cost: Int)?
        for k in 1 ..< groups.count {
            if let c = costs[k], best.map({ c < $0.cost }) ?? true {
                best = (k, c)
            }
        }
        guard let k = best?.k else { break }
        let later = groups.remove(at: k)
        groups[k - 1] += later
        costs.remove(at: k)
        costs[k - 1] = cost(k - 1)
        if k < groups.count {
            costs[k] = cost(k)
        }
    }
    return groups
}

// MARK: Spoken cues

/// A word that points at the screen, as `spokenCue` finds it: the cue as listed, its score as a
/// keyframe candidate, and whether it is a deliberate cue.
public struct SpokenCue: Sendable, Equatable {
    public var word: String
    public var score: Float
    public var strong: Bool

    public init(_ word: String, _ score: Float, _ strong: Bool) {
        self.word = word
        self.score = score
        self.strong = strong
    }
}

private func isAlphanumeric(_ scalar: Unicode.Scalar) -> Bool {
    scalar.properties.isAlphabetic || scalar.properties.numericType != nil
}

private func hasAlphanumeric(_ text: some StringProtocol) -> Bool {
    text.unicodeScalars.contains(where: isAlphanumeric)
}

/// Words that point at the screen. The strong ones are deliberate cues ("now", "look");
/// the rest are just as often filler ("I see why", "here and there", "that's weird"), so they
/// rank with ordinary scene changes and only break ties when they coincide with one.
/// Every language's cues match at once, whatever the dictation language, so auto-detected and
/// mixed speech work too.
public func spokenCue(_ word: String) -> SpokenCue? {
    let scalars = Array(word.unicodeScalars)
    guard let first = scalars.firstIndex(where: isAlphanumeric), let last = scalars.lastIndex(where: isAlphanumeric) else {
        return nil
    }
    var view = String.UnicodeScalarView()
    view.append(contentsOf: scalars[first ... last])
    // Turkish İ lowercases to i + a combining dot; drop the dot so "İşte" matches "işte".
    var lowered = Array(String(view).lowercased().unicodeScalars.filter { $0 != "\u{307}" })
    // Rust's lowercasing ends a word with a final sigma (ΑΥΤΟΣ → αυτος); Swift's does not.
    if lowered.count > 1, lowered.last == "σ" {
        lowered[lowered.count - 1] = "ς"
    }
    var normalized = String.UnicodeScalarView()
    normalized.append(contentsOf: lowered)
    return spokenCueIndex[String(normalized)]
}

/// `spokenCues` by word, the first listing winning, as Hex's linear search does.
private let spokenCueIndex: [String: SpokenCue] = spokenCues.reduce(into: [:]) { index, cue in
    if index[cue.word] == nil { index[cue.word] = cue }
}

/// Hex's list, whole, then the other languages Parakeet TDT 0.6B v3 transcribes, each with its
/// words for « look », « here / there », « now » and « this / that »: attention words strong
/// (56–58), the weak deictics 42–44. A word that is a very common word of another listed language
/// (an article, a pronoun, « not », « or ») is weak, as Hex makes German « hier », or left out.
public let spokenCues: [SpokenCue] = [
    // English
    .init("now", 58, true),
    .init("here", 56, true),
    .init("look", 58, true),
    .init("watch", 58, true),
    .init("see", 44, false),
    .init("there", 44, false),
    .init("this", 44, false),
    .init("these", 44, false),
    .init("that", 42, false),
    .init("those", 42, false),
    // Spanish
    .init("ahora", 58, true),
    .init("aquí", 56, true),
    .init("aqui", 56, true),
    .init("mira", 58, true),
    .init("mire", 58, true),
    .init("miren", 58, true),
    .init("fíjate", 58, true),
    .init("fijate", 58, true),
    .init("esto", 44, false),
    .init("esta", 44, false),
    .init("está", 44, false),
    .init("este", 44, false),
    .init("estos", 44, false),
    .init("estas", 44, false),
    .init("eso", 42, false),
    .init("esa", 42, false),
    .init("ese", 42, false),
    .init("ahí", 44, false),
    .init("allí", 44, false),
    .init("ves", 44, false),
    // French
    .init("maintenant", 58, true),
    .init("ici", 56, true),
    .init("regarde", 58, true),
    .init("regardez", 58, true),
    .init("voilà", 58, true),
    .init("voila", 58, true),
    .init("voici", 56, true),
    .init("ceci", 44, false),
    .init("cela", 42, false),
    .init("ça", 42, false),
    .init("là", 44, false),
    .init("vois", 44, false),
    // German
    .init("jetzt", 58, true),
    // Also French for "yesterday", so it only counts as a weak cue.
    .init("hier", 44, false),
    .init("schau", 58, true),
    .init("schauen", 58, true),
    .init("guck", 58, true),
    .init("guckt", 58, true),
    .init("dies", 44, false),
    .init("diese", 44, false),
    .init("dieses", 44, false),
    .init("dieser", 44, false),
    .init("dort", 44, false),
    .init("siehst", 44, false),
    // Portuguese
    .init("agora", 58, true),
    .init("olha", 58, true),
    .init("olhe", 58, true),
    .init("veja", 58, true),
    .init("isto", 44, false),
    .init("isso", 42, false),
    .init("aí", 44, false),
    .init("ali", 44, false),
    .init("vê", 44, false),
    // Italian
    .init("ora", 58, true),
    .init("adesso", 58, true),
    // Also French for "who", so it only counts as a weak cue.
    .init("qui", 44, false),
    .init("qua", 56, true),
    .init("guarda", 58, true),
    .init("guardate", 58, true),
    .init("ecco", 58, true),
    .init("questo", 44, false),
    .init("questa", 44, false),
    .init("questi", 44, false),
    .init("quello", 42, false),
    .init("quella", 42, false),
    .init("vedi", 44, false),
    // Turkish: exact words, so the common inflected forms are listed.
    .init("şimdi", 58, true),
    .init("bak", 58, true),
    .init("bakın", 58, true),
    .init("bakalım", 58, true),
    .init("işte", 58, true),
    .init("dikkat", 58, true),
    .init("burada", 56, true),
    .init("burası", 56, true),
    .init("buraya", 56, true),
    .init("bu", 44, false),
    .init("bunu", 44, false),
    .init("burayı", 44, false),
    .init("orada", 44, false),
    .init("şurada", 44, false),
    .init("şurası", 44, false),
    .init("şu", 42, false),
    .init("şunu", 42, false),

    // Sondine's additions (ADR 065), after Hex's list.
    // French, completed: the demonstratives, and the hyphenated ones a transcriber writes as
    // one word.
    .init("regardons", 58, true),
    .init("voyez", 44, false),
    .init("ce", 44, false),
    .init("cette", 44, false),
    .init("ces", 44, false),
    .init("celui-ci", 44, false),
    .init("celle-ci", 44, false),
    .init("ceux-ci", 44, false),
    .init("celles-ci", 44, false),
    .init("celui-là", 42, false),
    .init("celle-là", 42, false),
    .init("ceux-là", 42, false),
    .init("celles-là", 42, false),
    .init("là-bas", 44, false),
    // Dutch. "Die" is German's article, so it is left out.
    .init("kijk", 58, true),
    .init("kijken", 58, true),
    // Also Romanian for "not", so it only counts as a weak cue (Danish and Swedish too).
    .init("nu", 44, false),
    .init("daar", 44, false),
    .init("dit", 44, false),
    .init("deze", 44, false),
    .init("dat", 42, false),
    .init("zie", 44, false),
    // Danish. "Se" is the reflexive of Spanish, Italian, Czech, Croatian…, "der" German's
    // article, "den" and "det" Swedish's: all left out.
    .init("kig", 58, true),
    .init("kigge", 58, true),
    // Also an English pronoun, so it only counts as a weak cue.
    .init("her", 44, false),
    .init("dette", 44, false),
    .init("denne", 44, false),
    .init("disse", 44, false),
    // Swedish
    .init("titta", 58, true),
    .init("kolla", 58, true),
    .init("här", 56, true),
    .init("där", 44, false),
    .init("detta", 44, false),
    .init("denna", 44, false),
    .init("dessa", 44, false),
    // Finnish. "Tuo" is Italian's « your », "tai" Finnish's own « or », "se" left out above.
    .init("katso", 58, true),
    .init("katsokaa", 58, true),
    .init("nyt", 58, true),
    .init("tässä", 56, true),
    .init("täällä", 56, true),
    .init("tämä", 44, false),
    .init("tätä", 44, false),
    .init("nämä", 44, false),
    .init("siellä", 44, false),
    .init("tuossa", 44, false),
    .init("näin", 44, false),
    // Estonian. "Need" (these) and "too" (that) are English words, so they are left out; "see"
    // is English's, above.
    .init("vaata", 58, true),
    .init("vaadake", 58, true),
    .init("nüüd", 58, true),
    .init("praegu", 58, true),
    .init("siin", 56, true),
    .init("seal", 44, false),
    .init("seda", 44, false),
    // Hungarian. "Az" is Hungarian's own article, so it is left out.
    .init("nézd", 58, true),
    .init("nézze", 58, true),
    .init("nézzük", 58, true),
    .init("íme", 58, true),
    // Also English, so it only counts as a weak cue.
    .init("most", 44, false),
    .init("itt", 56, true),
    .init("ott", 44, false),
    .init("ez", 44, false),
    .init("ezt", 44, false),
    .init("ezek", 44, false),
    .init("azt", 42, false),
    .init("azok", 42, false),
    .init("látod", 44, false),
    // Polish. "To", "ta" and "te" are words of English, Spanish or French, so they are left out.
    .init("patrz", 58, true),
    .init("patrzcie", 58, true),
    .init("spójrz", 58, true),
    .init("spojrz", 58, true),
    .init("zobacz", 58, true),
    .init("oto", 58, true),
    .init("teraz", 58, true),
    .init("tutaj", 56, true),
    // Also French for "you", so it only counts as a weak cue (Slovak, Slovenian, Croatian too).
    .init("tu", 44, false),
    .init("tam", 44, false),
    // Also Lithuanian for "there".
    .init("ten", 44, false),
    .init("tego", 44, false),
    .init("tamto", 42, false),
    .init("widzisz", 44, false),
    // Czech
    .init("podívej", 58, true),
    .init("podívejte", 58, true),
    .init("koukej", 58, true),
    .init("koukni", 58, true),
    .init("teď", 58, true),
    .init("nyní", 58, true),
    .init("tady", 56, true),
    .init("zde", 56, true),
    .init("tohle", 44, false),
    .init("toto", 44, false),
    .init("tento", 44, false),
    .init("tato", 44, false),
    .init("tyto", 44, false),
    .init("vidíš", 44, false),
    // Slovak
    .init("pozri", 58, true),
    .init("pozrite", 58, true),
    .init("tuto", 44, false),
    .init("táto", 44, false),
    .init("tieto", 44, false),
    // Slovenian
    .init("poglej", 58, true),
    .init("poglejte", 58, true),
    .init("glej", 58, true),
    .init("zdaj", 58, true),
    .init("sedaj", 58, true),
    .init("tukaj", 56, true),
    .init("tole", 44, false),
    .init("vidiš", 44, false),
    // Croatian
    .init("gledaj", 58, true),
    .init("gledajte", 58, true),
    .init("pogledaj", 58, true),
    .init("pogledajte", 58, true),
    .init("evo", 58, true),
    .init("sada", 58, true),
    // Also English, so it only counts as a weak cue.
    .init("sad", 44, false),
    .init("ovdje", 56, true),
    .init("tamo", 44, false),
    .init("ovo", 44, false),
    .init("ovaj", 44, false),
    .init("ova", 44, false),
    .init("ovi", 44, false),
    .init("taj", 42, false),
    .init("eto", 44, false),
    // Romanian: with the comma below and the older cedilla, as transcribers write both.
    .init("uite", 58, true),
    .init("uitați", 58, true),
    .init("uitaţi", 58, true),
    .init("privește", 58, true),
    .init("priveşte", 58, true),
    .init("iată", 58, true),
    .init("acum", 58, true),
    .init("aici", 56, true),
    .init("acolo", 44, false),
    .init("asta", 44, false),
    .init("acesta", 44, false),
    .init("aceasta", 44, false),
    .init("acestea", 44, false),
    .init("aceștia", 44, false),
    .init("aceştia", 44, false),
    .init("aia", 42, false),
    .init("acela", 42, false),
    .init("vezi", 44, false),
    // Latvian. "Te" is Spanish's and French's, so it is left out.
    .init("skaties", 58, true),
    .init("skatieties", 58, true),
    .init("paskaties", 58, true),
    .init("lūk", 58, true),
    .init("tagad", 58, true),
    .init("šeit", 56, true),
    .init("tur", 44, false),
    .init("šis", 44, false),
    .init("šī", 44, false),
    .init("šo", 44, false),
    .init("šie", 44, false),
    .init("tas", 42, false),
    .init("redzi", 44, false),
    // Lithuanian
    .init("žiūrėk", 58, true),
    .init("žiūrėkite", 58, true),
    .init("pažiūrėk", 58, true),
    .init("pažiūrėkite", 58, true),
    .init("štai", 58, true),
    .init("dabar", 58, true),
    .init("čia", 56, true),
    .init("ši", 44, false),
    .init("šitas", 44, false),
    .init("šitą", 44, false),
    .init("matai", 44, false),
    // Maltese. "Dan" is Dutch for "then" and "din" Danish for "your", so they are left out.
    .init("ara", 58, true),
    .init("ħares", 58, true),
    .init("ħarsu", 58, true),
    .init("issa", 58, true),
    .init("hawn", 56, true),
    .init("hemm", 44, false),
    .init("dawn", 44, false),
    .init("dak", 42, false),
    .init("dik", 42, false),
    .init("dawk", 42, false),
    // Greek, with and without the accent: capitals drop it.
    .init("κοίτα", 58, true),
    .init("κοιτα", 58, true),
    .init("κοιτάξτε", 58, true),
    .init("κοιταξτε", 58, true),
    .init("δες", 58, true),
    .init("δείτε", 58, true),
    .init("δειτε", 58, true),
    .init("τώρα", 58, true),
    .init("τωρα", 58, true),
    .init("εδώ", 56, true),
    .init("εδω", 56, true),
    .init("εκεί", 44, false),
    .init("εκει", 44, false),
    .init("αυτό", 44, false),
    .init("αυτο", 44, false),
    .init("αυτή", 44, false),
    .init("αυτη", 44, false),
    .init("αυτά", 44, false),
    .init("αυτα", 44, false),
    .init("αυτός", 44, false),
    .init("αυτος", 44, false),
    .init("αυτοί", 44, false),
    .init("αυτοι", 44, false),
    .init("εκείνο", 42, false),
    .init("εκεινο", 42, false),
    .init("βλέπεις", 44, false),
    .init("βλεπεις", 44, false),
    // Bulgarian
    .init("виж", 58, true),
    .init("вижте", 58, true),
    .init("гледай", 58, true),
    .init("погледни", 58, true),
    .init("ето", 58, true),
    .init("сега", 58, true),
    .init("тук", 56, true),
    .init("там", 44, false),
    .init("това", 44, false),
    .init("този", 44, false),
    .init("тази", 44, false),
    .init("тези", 44, false),
    .init("онова", 42, false),
    .init("виждаш", 44, false),
    // Russian. "То" and "та" are as common as "the", so they are left out.
    .init("смотри", 58, true),
    .init("смотрите", 58, true),
    .init("посмотри", 58, true),
    .init("посмотрите", 58, true),
    .init("гляди", 58, true),
    .init("вот", 58, true),
    .init("сейчас", 58, true),
    .init("теперь", 58, true),
    .init("здесь", 56, true),
    .init("тут", 56, true),
    .init("это", 44, false),
    .init("этот", 44, false),
    .init("эта", 44, false),
    .init("эти", 44, false),
    .init("тот", 42, false),
    .init("видишь", 44, false),
    // Ukrainian
    .init("дивись", 58, true),
    .init("дивіться", 58, true),
    .init("подивись", 58, true),
    .init("подивіться", 58, true),
    .init("ось", 58, true),
    .init("зараз", 58, true),
    .init("тепер", 58, true),
    .init("це", 44, false),
    .init("цей", 44, false),
    .init("ця", 44, false),
    .init("ці", 44, false),
    .init("той", 42, false),
    .init("бачиш", 44, false),
]

// MARK: Clauses and what was said

/// Punctuation that ends a sentence (Hex's `transcribe::SENTENCE_END`).
private let sentenceEnd: Set<Unicode.Scalar> = [".", "!", "?", ";", ":", "。", "！", "？", "；", "："]
private let closingQuotes: Set<Unicode.Scalar> = ["\"", "'", "”", "’", ")", "]"]

private func trimmingEnd(_ scalars: [Unicode.Scalar], _ drop: (Unicode.Scalar) -> Bool) -> ArraySlice<Unicode.Scalar> {
    var end = scalars.count
    while end > 0, drop(scalars[end - 1]) { end -= 1 }
    return scalars[..<end]
}

private func endsClause(_ text: String, _ clauseWords: Int) -> Bool {
    let trimmed = trimmingEnd(Array(text.unicodeScalars)) { closingQuotes.contains($0) }
    guard let last = trimmed.last else { return false }
    return sentenceEnd.contains(last) || (clauseWords >= 3 && last == ",")
}

private func wordCount(_ text: String) -> Int {
    max(text.split(whereSeparator: \.isWhitespace).filter { hasAlphanumeric($0) }.count, 1)
}

/// Each keyframe's text runs from the start of the clause in progress at its anchor (when its
/// action began, or the cue word) until the next keyframe's start, so the transcript is
/// partitioned in order with nothing repeated or dropped. Speech before the first keyframe
/// belongs to it.
private func alignTranscript(_ selected: inout [(keyframe: Keyframe, frame: RgbaFrame)], _ anchors: [UInt64], _ transcript: TranscriptData) {
    let said = saidPerKeyframe(times: selected.map(\.keyframe.t), anchors: anchors, transcript: transcript)
    for i in selected.indices {
        selected[i].keyframe.said = said[i]
    }
}

/// `alignTranscript` for keyframes at `times` (anchored at `anchors`, or their own time where
/// missing): each one's words, or `nil`.
public func saidPerKeyframe(times: [UInt64], anchors: [UInt64], transcript: TranscriptData) -> [String?] {
    if times.isEmpty {
        return []
    }
    var units: [(t0: UInt64, t1: UInt64, text: String)] = transcript.words.isEmpty
        ? transcript.segments.map { ($0.t0, $0.t1, $0.text) }
        : transcript.words.map { ($0.t0, $0.t1, $0.text) }
    units.removeAll { $0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    units = stableSorted(units) { $0.t0 }

    var clauses: [(UInt64, UInt64)] = []
    var previous: (end: UInt64, text: String)?
    var clauseWords = 0
    for (t0, t1, text) in units {
        let segmentStart = transcript.segments.contains { absDiff($0.t0, t0) <= 20 }
        let newClause = previous.map { endsClause($0.text, clauseWords) || saturatingSub(t0, $0.end) >= clauseGapMs || segmentStart } ?? true
        if !newClause, !clauses.isEmpty {
            clauses[clauses.count - 1].1 = max(clauses[clauses.count - 1].1, t1)
            clauseWords += wordCount(text)
        } else {
            clauses.append((t0, t1))
            clauseWords = wordCount(text)
        }
        previous = (t1, text)
    }
    func clauseStart(_ anchor: UInt64) -> UInt64 {
        clauses.first { $0.0 <= anchor && anchor <= $0.1 }?.0 ?? anchor
    }
    var starts: [UInt64] = []
    for (i, t) in times.enumerated() {
        let anchor = i < anchors.count ? anchors[i] : t
        var start = clauseStart(anchor)
        if let prev = starts.last, start <= prev {
            // Two keyframes in one clause: the later one takes the words from its own moment.
            start = max(anchor, prev + 1)
        }
        starts.append(start)
    }

    var text = [String](repeating: "", count: times.count)
    for (t0, _, raw) in units {
        let unit = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        var index = starts.lastIndex { $0 <= saturatingAdd(t0, 50) } ?? 0
        // ASR words normally include their punctuation; separate punctuation tokens
        // and contractions should still produce natural text. A word that merely
        // starts with a mark ('Save', .env, :hover) is a word of its own.
        let attached = closesPreviousWord(unit)
        // A separate punctuation token at a keyframe's start ends the one before.
        if attached, text[index].isEmpty, index > 0 {
            index -= 1
        }
        let open = text[index].unicodeScalars.last.map { ["(", "[", "“"].contains($0) } ?? false
        if !text[index].isEmpty, !attached, !open {
            text[index] += " "
        }
        text[index] += unit
    }
    // Some transcribers supply full text without timings.
    let whole = transcript.text.trimmingCharacters(in: .whitespacesAndNewlines)
    if text.allSatisfy(\.isEmpty), !whole.isEmpty {
        text[0] = whole
    }
    return text.map { $0.isEmpty ? nil : $0 }
}

/// Whether a transcript unit joins the text before it without a space: a
/// standalone punctuation token or a split contraction suffix such as `'s`.
private func closesPreviousWord(_ unit: String) -> Bool {
    let scalars = Array(unit.unicodeScalars)
    if !hasAlphanumeric(unit) {
        guard let first = scalars.first else { return false }
        return sentenceEnd.contains(first) || [",", "、", "’", "'", ")", "]", "”"].contains(first)
    }
    var trimmed = trimmingEnd(scalars) { sentenceEnd.contains($0) }
    trimmed = trimmingEnd(Array(trimmed)) { $0 == "," }
    guard let first = trimmed.first, first == "’" || first == "'" else { return false }
    let suffix = String(String.UnicodeScalarView(trimmed.dropFirst())).lowercased()
    return ["s", "d", "m", "t", "ve", "re", "ll"].contains(suffix)
}

// MARK: Events

/// Clicks, and scrolls, that belong together: a double click, a burst of wheel ticks.
private func coalesces(_ previous: InteractionEvent, _ event: InteractionEvent) -> Bool {
    switch (previous, event) {
    case let (.click(a, x0, y0, b0), .click(b, x1, y1, b1)):
        return b0 == b1 && saturatingSub(b, a) <= 650 && hypotf(x1 - x0, y1 - y0) <= 0.03
    case let (.scroll(a, _, _, _, _), .scroll(b, _, _, _, _)):
        return saturatingSub(b, a) < scrollCoalesceMs
    default:
        return false
    }
}

/// The events in time order, each double click and each burst of scrolling as one, at its last
/// moment, a burst's scroll summed (Hex's `settled_events`).
func settledEvents(_ events: [InteractionEvent]) -> [InteractionEvent] {
    let sorted = stableSorted(events) { $0.tMs }
    var slots: [(t: UInt64, event: InteractionEvent?)] = []
    slots.reserveCapacity(sorted.count)
    var (tail, dead) = (0, 0)
    for original in sorted {
        var event = original
        let now = event.tMs
        while tail < slots.count, saturatingSub(now, slots[tail].t) >= scrollCoalesceMs {
            if slots[tail].event == nil { dead -= 1 }
            tail += 1
        }
        var prior: Int?
        switch event {
        case .click, .scroll:
            prior = slots[tail...].lastIndex { slot in slot.event.map { coalesces($0, event) } ?? false }
        case .drag:
            prior = nil
        }
        if let i = prior {
            if case let .scroll(t, x, y, dx, dy) = event, case let .scroll(_, _, _, px, py)? = slots[i].event {
                event = .scroll(t: t, x: x, y: y, dx: dx + px, dy: dy + py)
            }
            if i + 1 == slots.count {
                slots[i] = (now, event)
                continue
            }
            slots[i].event = nil
            dead += 1
            if dead >= 32, dead * 2 > slots.count - tail {
                let live = slots[tail...].filter { $0.event != nil }
                slots.removeSubrange(tail...)
                slots += live
                dead = 0
            }
        }
        slots.append((now, event))
    }
    return slots.compactMap(\.event)
}

private func two(_ value: Float) -> String { String(format: "%.2f", value) }

private func position(_ x: Float, _ y: Float) -> String { "x \(two(x)), y \(two(y))" }

private func direction(_ dx: Float, _ dy: Float, _ threshold: Float) -> String {
    let h = abs(dx) > threshold ? (dx > 0 ? "right" : "left") : ""
    let v = abs(dy) > threshold ? (dy > 0 ? "down" : "up") : ""
    let parts = abs(dx) > 2 * abs(dy) ? [h] : abs(dy) > 2 * abs(dx) ? [v] : [v, h]
    let text = parts.filter { !$0.isEmpty }.joined(separator: " and ")
    return text.isEmpty ? "a little" : text
}

/// A sentence for an event, as Hex writes it for agents: « clicked (x 0.50, y 0.50) ».
func describeEvent(_ event: InteractionEvent) -> String {
    switch event {
    case let .click(_, x, y, _):
        "clicked (\(position(x, y)))"
    case let .drag(_, _, x0, y0, x1, y1):
        "dragged \(direction(x1 - x0, y1 - y0, 0.04)) (\(position(x0, y0)) → \(position(x1, y1)))"
    case let .scroll(_, _, _, dx, dy):
        "scrolled \(direction(dx, dy, 0))"
    }
}

// MARK: Selection

/// A chosen keyframe and the frame it shows.
public typealias SelectedKeyframe = (keyframe: Keyframe, frame: RgbaFrame)

/// Select representative captured frames. Callers use `keyframeBudget` for the
/// default soft limit; distinct marked screens are preserved even when it is exceeded.
/// An explicit zero requests no keyframes. Sets each mark's `frame` to its keyframe's file.
///
/// Departures from Hex: no laser strokes or pointing events (Sondine has neither); and when the
/// words' times are estimated or missing, a cue word in a segment snaps to the scene change
/// nearest that segment's start, within its span (ADR 065, « Words without times »), where Hex
/// takes no cue at all.
public func selectKeyframes(
    frames input: [RgbaFrame],
    marks: inout [Mark],
    events: [InteractionEvent],
    transcript: TranscriptData,
    maxKeyframes requested: Int
) -> [SelectedKeyframe] {
    for i in marks.indices {
        marks[i].frame = nil
    }
    if input.isEmpty || requested <= 0 {
        return []
    }
    let frames = stableSorted(input) { $0.tMs }
    let thumbnails = frames.count >= 128
        ? concurrentMap(frames.count) { lumaThumbnail(frames[$0]) }
        : frames.map(lumaThumbnail)
    let settled = settledEvents(events)
    let actions: [UInt64] = settled.compactMap { event in
        switch event {
        case let .click(t, _, _, _), let .drag(t, _, _, _, _, _): t
        case .scroll: nil
        }
    }
    let deltas = frames.indices.dropLast().map { sceneTransitionDiff(thumbnails[$0], thumbnails[$0 + 1]) }
    // Leave a third of the ordinary budget for navigation, compressing redundant ink first.
    let navigationSlots = !actions.isEmpty || deltas.contains(where: { $0 > sceneChangeDiff }) ? (requested + 2) / 3 : 0
    let markSnapshot = marks
    var candidates: [KeyframeCandidate] = groupMarks(frames, markSnapshot, actions, requested - navigationSlots).map { group in
        let (first, last) = (markSnapshot[group[0]], markSnapshot[group.last!])
        return KeyframeCandidate(
            frame: frameUnderInk(frames, from: first.t0, to: last.t1),
            span: (first.t0, last.t1),
            score: 100,
            reason: .mark,
            marks: group,
            event: group.map { describeMark(markSnapshot[$0]) }.joined(separator: "; "),
            cursor: nil
        )
    }
    for event in settled {
        let action: (t: UInt64, end: UInt64, x: Float, y: Float)
        switch event {
        case let .click(t, x, y, _): action = (t, t, x, y)
        case let .drag(t, t1, _, _, x1, y1): action = (t, t1, x1, y1)
        case .scroll: continue
        }
        let before = max(partitionPoint(frames) { $0.tMs < action.t } - 1, 0)
        // A short delay captures the result of the action rather than the
        // mouse-down state. Prefer an actual post-action frame when present.
        let firstAfter = partitionPoint(frames) { $0.tMs < action.end }
        let after = max(nearestFrame(frames, saturatingAdd(action.end, 250)), min(firstAfter, frames.count - 1))
        let delta = thumbnailDiff(thumbnails[before], thumbnails[after])
        candidates.append(KeyframeCandidate(
            frame: after,
            span: (action.t, action.end),
            score: 60 + 30 * delta,
            reason: .click,
            marks: [],
            event: describeEvent(event),
            cursor: [action.x, action.y]
        ))
    }
    // A run of changing frames is one transition. Its last changed frame is
    // the settled view, avoiding several near-identical animation keyframes.
    var transitions: [(frame: Int, span: (UInt64, UInt64), diff: Float)] = []
    var transition: (frame: Int, t0: UInt64, max: Float)?
    for (i, delta) in deltas.enumerated() {
        if delta > 0.08 {
            transition = (i + 1, transition?.t0 ?? frames[i].tMs, transition.map { max($0.max, delta) } ?? delta)
        } else if let run = transition {
            transitions.append((run.frame, (run.t0, frames[run.frame].tMs), run.max))
            transition = nil
        }
    }
    if let run = transition {
        transitions.append((run.frame, (run.t0, frames[run.frame].tMs), run.max))
    }
    // A mark group's keyframe already shows the screen its marks were drawn on.
    let drawing = candidates.filter { !$0.marks.isEmpty }.map(\.span)
    for (frame, span, diff) in transitions {
        let t = frames[frame].tMs
        if !drawing.contains(where: { $0.0 <= t && t <= $0.1 }) {
            candidates.append(sceneCandidate(frame, span, diff))
        }
    }
    // A pointing word is a deliberate cue ("if I say now, find the right image"). It looks for
    // a transition that starts around the word; otherwise it takes what was on screen as it
    // was said. Speech alone never cuts a keyframe over an unchanged screen: cues must show
    // something new (checked during selection), and pauses never cut at all.
    if !transcript.estimated, !transcript.words.isEmpty {
        for word in transcript.words {
            guard let cue = spokenCue(word.text) else { continue }
            // The cue lands where the transition settles, so a long, multi-frame scroll that
            // starts on time but settles far later would caption a view that no longer shows
            // what was meant. A one-step change always counts: when sampling is coarse, its
            // end is a whole sampling interval after its start however quick it really was.
            let snapped = transitions.filter { item in
                let (start, end) = item.span
                let oneStep = frames[item.frame - 1].tMs == start
                return saturatingAdd(start, 300) >= word.t0
                    && start <= word.t0 + 1_200
                    && (oneStep || end <= saturatingAdd(word.t0, 2_000))
            }.min { absDiff($0.span.0, word.t0) < absDiff($1.span.0, word.t0) }
            let frame: Int, score: Float, event: String
            if let snapped {
                frame = snapped.frame
                score = max(cue.score, 40 + 40 * snapped.diff) + (cue.strong ? 6 : 1)
                event = "said “\(cue.word)” as the screen changed"
            } else {
                frame = nearestFrame(frames, word.t0 + 150)
                score = cue.score
                event = "said “\(cue.word)”"
            }
            candidates.append(KeyframeCandidate(frame: frame, span: (word.t0, word.t0), score: score, reason: .speech, marks: [], event: event, cursor: nil))
        }
    } else {
        // Words without times (ADR 065): a word takes its segment's span, so a cue word in a
        // segment snaps to the scene change nearest that segment's start, within its span; with
        // no change there, it cuts nothing.
        for segment in transcript.segments {
            let cues = segment.text.split(whereSeparator: \.isWhitespace).compactMap { spokenCue(String($0)) }
            guard let cue = cues.enumerated().max(by: { $0.element.score < $1.element.score || ($0.element.score == $1.element.score && $0.offset > $1.offset) })?.element else {
                continue
            }
            let snapped = transitions.filter { segment.t0 <= $0.span.0 && $0.span.0 <= segment.t1 }
                .min { absDiff($0.span.0, segment.t0) < absDiff($1.span.0, segment.t0) }
            guard let snapped else { continue }
            candidates.append(KeyframeCandidate(
                frame: snapped.frame,
                span: (segment.t0, segment.t0),
                score: max(cue.score, 40 + 40 * snapped.diff) + (cue.strong ? 6 : 1),
                reason: .speech,
                marks: [],
                event: "said “\(cue.word)” as the screen changed",
                cursor: nil
            ))
        }
    }
    if candidates.isEmpty {
        let mid = frames.count / 2
        let t = frames[mid].tMs
        candidates.append(KeyframeCandidate(frame: mid, span: (t, t), score: 0, reason: .initial, marks: [], event: "initial view", cursor: nil))
    }
    func unsnappedSpeech(_ c: KeyframeCandidate) -> Bool {
        c.reason == .speech && !c.event.hasSuffix("as the screen changed")
    }
    candidates = candidates.enumerated().sorted { x, y in
        let (a, b) = (x.element, y.element)
        if a.marks.isEmpty != b.marks.isEmpty { return !a.marks.isEmpty }
        if unsnappedSpeech(a) != unsnappedSpeech(b) { return !unsnappedSpeech(a) }
        if a.score != b.score { return a.score > b.score }
        if frames[a.frame].tMs != frames[b.frame].tMs { return frames[a.frame].tMs < frames[b.frame].tMs }
        return x.offset < y.offset
    }.map(\.element)
    let admissible = { (candidate: KeyframeCandidate, selected: [KeyframeCandidate]) -> Bool in
        if !candidate.marks.isEmpty {
            return true
        }
        // Too close to a chosen frame, or among the marks drawn into one, whose screen it repeats.
        let t = frames[candidate.frame].tMs
        if selected.contains(where: { other in
            (absDiff(frames[other.frame].tMs, t) < frameGapMs || (other.marks.count > 1 && other.span.0 <= t && t <= other.span.1))
                && sceneTransitionDiff(thumbnails[other.frame], thumbnails[candidate.frame]) < cueNovelty
        }) {
            return false
        }
        return !(candidate.reason == .speech || candidate.reason == .sceneChange)
            || selected.allSatisfy { sceneTransitionDiff(thumbnails[$0.frame], thumbnails[candidate.frame]) >= cueNovelty }
    }
    var pending: [KeyframeCandidate?] = candidates
    var selected: [KeyframeCandidate] = []
    for i in pending.indices {
        guard let candidate = pending[i], !candidate.marks.isEmpty else { break }
        selected.append(candidate)
        pending[i] = nil
    }
    // Distinct marked screens may overflow the soft budget. Never discard their ink; the
    // contact sheet has an overflow layout. Navigation still gets its reserved slots.
    let markCount = selected.count
    let limit = max(requested, markCount + navigationSlots)
    let navigationEnd = min(markCount + navigationSlots, limit)
    for i in pending.indices {
        if selected.count >= navigationEnd {
            break
        }
        if let c = pending[i],
           c.reason == .click || c.reason == .sceneChange || (c.reason == .speech && c.event.hasSuffix("as the screen changed")),
           admissible(c, selected) {
            selected.append(c)
            pending[i] = nil
        }
    }
    coverLongStretches(&selected, &pending, limit, frames, transcript, admissible)
    // Past the base, keyframes are only for marks and coverage.
    let base = min(limit, max(baseKeyframes, navigationEnd))
    for i in pending.indices {
        if selected.count >= base {
            break
        }
        if let c = pending[i], admissible(c, selected) {
            selected.append(c)
            pending[i] = nil
        }
    }
    // Order-independent novelty pass: if a speech cue duplicates the screen of any visual/input
    // keyframe selected after it, drop the redundant speech cue (keeping at least one frame).
    if selected.count > 1 {
        let nonSpeechFrames = selected.filter { $0.reason != .speech }.map(\.frame)
        if !nonSpeechFrames.isEmpty {
            selected.removeAll { c in
                c.reason == .speech && !nonSpeechFrames.allSatisfy { sceneTransitionDiff(thumbnails[$0], thumbnails[c.frame]) >= cueNovelty }
            }
        }
    }
    selected = stableSorted(selected) { frames[$0.frame].tMs }
    // Output that grows a line at a time never registers as a transition, yet it can end far from
    // every chosen frame. With a slot to spare, keep the view where the screen last settled.
    if selected.count < base,
       let changed = deltas.lastIndex(where: { $0 > 0 }),
       let last = selected.last,
       frames[last.frame].tMs < frames[changed + 1].tMs {
        let t = frames[changed + 1].tMs
        let result = sceneCandidate(changed + 1, (t, t), 0)
        if admissible(result, selected) {
            selected.append(result)
        }
    }
    let anchors = selected.map { min($0.span.0, frames[$0.frame].tMs) }
    var out: [SelectedKeyframe] = selected.enumerated().map { i, candidate in
        let index = i + 1
        let file = String(format: "frames/frame-%02d.png", index)
        for j in candidate.marks {
            marks[j].frame = file
        }
        let frame = frames[candidate.frame]
        return (
            Keyframe(
                index: index,
                t: frame.tMs,
                reason: candidate.reason,
                file: file,
                event: candidate.event,
                said: nil,
                markId: candidate.marks.first.map { marks[$0].id },
                cursor: candidate.cursor
            ),
            frame
        )
    }
    alignTranscript(&out, anchors, transcript)
    return out
}

/// Two neighbouring keyframes this close (Hex's scene test, `sceneTransitionDiff`) show the same
/// scene: under Hex's own bar for a scene change (`sceneChangeDiff`, 0.08), Hex itself would not
/// cut between them. On Téo's annotations of 2026-12-16 the neighbours fell in three groups: 0
/// to 0.001 (the same frame twice), 0.043 to 0.056 (the same window, the pointer or a caret
/// moved), and from 0.082 up (a page scrolled to new lines, another app): the first two go, the
/// third stays.
public let repeatedKeyframeDiff: Float = sceneChangeDiff

/// Two neighbours on the same front window (the same window, at the same place and size) this
/// close show the same screen moved a little: the page scrolled by a few lines, a panel opened.
/// Téo's « trois fois le même screen » were one conversation scrolled, 0.082 to 0.121 apart;
/// another app is 0.7 and more. A scroll past this stays: most of its screen is new.
public let sameWindowRepeatDiff: Float = 0.15

/// The front window at `t` (ms): the frontmost app's frontmost normal window in the last
/// snapshot at or before it.
func frontWindow(_ windows: [WindowSnapshot], at t: UInt64) -> WindowEntry? {
    windows.last { $0.t <= t }?.windows.first { $0.frontmost }
}

/// Keyframes without their near-repeats (Sondine's, ADR 065, « Fewer repeated keyframes »): of
/// two neighbours in time that show the same screen (`repeatedKeyframeDiff`), one goes and the
/// other takes its words, in order, and its click when it had one. A keyframe drawn with ink (a
/// mark's, or a stroke's of its moment) never goes: of an inked one and a bare one, the bare one
/// goes; two inked ones both stay. Otherwise the one made by the stronger reason stays (a click,
/// then a spoken cue, then a scene change), the later at a tie (the screen as it settled). On
/// the same front window, neighbours closer than `sameWindowRepeatDiff` are repeats too. Every
/// moment (`moments[i]`, the keyframe's) keeps at least one. Files are numbered again and the
/// marks follow.
public func dropRepeatedKeyframes(
    _ selected: [SelectedKeyframe], moments: [Int], strokes: [Stroke], marks: inout [Mark], windows: [WindowSnapshot] = []
) -> [SelectedKeyframe] {
    guard selected.count > 1, moments.count == selected.count else { return selected }
    let thumbnails = selected.count >= 16
        ? concurrentMap(selected.count) { lumaThumbnail(selected[$0].frame) }
        : selected.map { lumaThumbnail($0.frame) }
    let marksNow = marks
    let inked = selected.map { keyframeShowsInk($0.keyframe, strokes: strokes, marks: marksNow) }
    let fronts = selected.map { frontWindow(windows, at: $0.keyframe.t) }
    func bar(_ a: Int, _ b: Int) -> Float {
        guard let wa = fronts[a], let wb = fronts[b], wa.id == wb.id, wa.bounds == wb.bounds else { return repeatedKeyframeDiff }
        return sameWindowRepeatDiff
    }
    func rank(_ reason: KeyframeReason) -> Int {
        switch reason {
        case .mark: 5
        case .click: 4
        case .laser: 3
        case .speech: 2
        case .sceneChange: 1
        case .initial: 0
        }
    }
    var out = selected
    var perMoment: [Int: Int] = [:]
    for moment in moments { perMoment[moment, default: 0] += 1 }
    var kept: [Int] = []
    for i in selected.indices {
        guard let last = kept.last,
              sceneTransitionDiff(thumbnails[last], thumbnails[i]) < bar(last, i),
              !(inked[last] && inked[i])
        else {
            kept.append(i)
            continue
        }
        let dropLater = inked[last] || (!inked[i] && rank(out[last].keyframe.reason) > rank(out[i].keyframe.reason))
        let (gone, stays) = dropLater ? (i, last) : (last, i)
        // A moment keeps one keyframe, even when it shows what the moment before showed.
        if moments[gone] != moments[stays], perMoment[moments[gone]] == 1 {
            kept.append(i)
            continue
        }
        perMoment[moments[gone], default: 1] -= 1
        let (earlier, later) = (out[last].keyframe, out[i].keyframe)
        var keyframe = out[stays].keyframe
        keyframe.said = [earlier.said, later.said].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " ")
        if keyframe.said?.isEmpty == true { keyframe.said = nil }
        let goneFrame = out[gone].keyframe
        if goneFrame.reason == .click || goneFrame.reason == .speech, goneFrame.event != keyframe.event {
            keyframe.event = gone < stays ? "\(goneFrame.event); \(keyframe.event)" : "\(keyframe.event); \(goneFrame.event)"
        }
        if keyframe.cursor == nil { keyframe.cursor = goneFrame.cursor }
        out[stays].keyframe = keyframe
        if !dropLater { kept[kept.count - 1] = i }
    }
    var renamed: [String: String] = [:]
    let result: [SelectedKeyframe] = kept.enumerated().map { position, index in
        var (keyframe, frame) = out[index]
        let file = String(format: "frames/frame-%02d.png", position + 1)
        renamed[keyframe.file] = file
        keyframe.index = position + 1
        keyframe.file = file
        return (keyframe, frame)
    }
    for index in marks.indices {
        marks[index].frame = marks[index].frame.map { renamed[$0] ?? $0 }
    }
    return result
}

/// Splits stretches a keyframe owns that hold more than `coverageWords` or `coverageMs`, with a
/// frame from inside them when the screen changed there: the best-ranked candidate that leaves no
/// part above three quarters of the stretch, else the most even split. Like the transcript, the
/// first keyframe's stretch starts at the beginning; but a frame added before it must also split
/// that lead-in evenly, so it lands mid-gap rather than beside the first keyframe.
private func coverLongStretches(
    _ selected: inout [KeyframeCandidate],
    _ pending: inout [KeyframeCandidate?],
    _ limit: Int,
    _ frames: [RgbaFrame],
    _ transcript: TranscriptData,
    _ admissible: (KeyframeCandidate, [KeyframeCandidate]) -> Bool
) {
    var words: [(t: UInt64, n: Int)] = transcript.words.isEmpty
        ? transcript.segments.map { ($0.t0, wordCount($0.text)) }
        : transcript.words.filter { hasAlphanumeric($0.text) }.map { ($0.t0, 1) }
    words.sort { $0.t < $1.t || ($0.t == $1.t && $0.n < $1.n) }
    var counted = [0]
    for word in words {
        counted.append(counted.last! + word.n)
    }
    let end = max(frames.last?.tMs ?? 0, words.last?.t ?? 0) + 1
    func size(_ stretch: (UInt64, UInt64)) -> Float {
        let (a, b) = stretch
        let said = counted[partitionPoint(words) { $0.t < b }] - counted[partitionPoint(words) { $0.t < a }]
        return max(Float(said) / coverageWords, Float(b - a) / coverageMs)
    }
    // What each keyframe owns, or (`seen`) what each frame shows until the next, with the lead-in
    // apart.
    func stretches(_ anchors: [UInt64], _ seen: Bool) -> [(UInt64, UInt64)] {
        let bounds = [0] + anchors.dropFirst(seen ? 0 : 1) + [end]
        return bounds.indices.dropLast().map { (bounds[$0], bounds[$0 + 1]) }
    }
    func worstWithin(_ pieces: [(UInt64, UInt64)], _ range: (UInt64, UInt64)) -> Float {
        pieces.filter { $0.0 >= range.0 && $0.1 <= range.1 }.map(size).reduce(0, max)
    }
    func anchor(_ c: KeyframeCandidate) -> UInt64 { min(c.span.0, frames[c.frame].tMs) }
    // The best-ranked frame goes first, as it would without coverage.
    if selected.isEmpty, let i = pending.firstIndex(where: { $0.map { admissible($0, selected) } ?? false }) {
        selected.append(pending[i]!)
        pending[i] = nil
    }
    var rejected = [Bool](repeating: false, count: pending.count)
    while selected.count < limit {
        let anchors = selected.map(anchor).sorted()
        let long = stableSorted(stretches(anchors, false).map { (size: size($0), stretch: $0) }.filter { $0.size > 1 }) { -$0.size }
        var pick: Int?
        stretchLoop: for (whole, (a, b)) in long {
            // (uneven, worst part, worst part of what was seen, rank)
            var options: [(uneven: Bool, worst: Float, seen: Float, rank: Int)] = []
            for i in pending.indices {
                guard let candidate = pending[i], !rejected[i] else { continue }
                let x = anchor(candidate)
                let at = partitionPoint(anchors) { $0 < x }
                if at < anchors.count, anchors[at] == x {
                    continue
                }
                if x < a || x >= b {
                    continue
                }
                var with = anchors
                with.insert(x, at: at)
                let worst = worstWithin(stretches(with, false), (a, b))
                let gap = stretches(anchors, true).first { $0.0 <= x && x < $0.1 } ?? (a, b)
                let seen = worstWithin(stretches(with, true), gap)
                if worst < whole {
                    let uneven = worst > 0.75 * whole || seen > 0.75 * size(gap)
                    options.append((uneven, worst, seen, i))
                }
            }
            options.sort { p, q in
                if p.uneven != q.uneven { return !p.uneven }
                if p.uneven {
                    if p.worst != q.worst { return p.worst < q.worst }
                    if p.seen != q.seen { return p.seen < q.seen }
                }
                return p.rank < q.rank
            }
            for option in options {
                if let c = pending[option.rank], admissible(c, selected) {
                    pick = option.rank
                    break stretchLoop
                }
                rejected[option.rank] = true
            }
        }
        guard let i = pick else { break }
        selected.append(pending[i]!)
        pending[i] = nil
    }
}

private func sceneCandidate(_ frame: Int, _ span: (UInt64, UInt64), _ diff: Float) -> KeyframeCandidate {
    KeyframeCandidate(frame: frame, span: span, score: 40 + 40 * diff, reason: .sceneChange, marks: [], event: "scene changed", cursor: nil)
}
