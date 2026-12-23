import Foundation

/// What the punctuation model says of one token.
public struct TokenMarks: Sendable {
    public var before: String
    public var after: String
    /// For each character of the token, whether it is a capital.
    public var capitals: [Bool]
    public init(before: String = "", after: String = "", capitals: [Bool] = []) {
        (self.before, self.after, self.capitals) = (before, after, capitals)
    }
}

public protocol PunctuationModel {
    /// Tokens of one window, its start and end marks included.
    var windowTokens: Int { get }
    /// The marks of each token, those of the start and end included.
    func marks(tokens: [Int64]) throws -> [TokenMarks]
}

/// Writes capitals and punctuation over a transcript that has none, such as DiCoW's (ADR 067).
/// It needs no audio and knows no engine: each voice's words, in order, and their times. The
/// words never change, only their case and the marks around them; what already has marks, and
/// a word the user corrected, come back as they were.
public struct ReadableFormatter {
    public struct Segment: Codable, Equatable, Sendable {
        public var speaker: Int
        public var start: Double
        public var end: Double
        /// Written words, in order.
        public var words: [String]
        /// Places in `words` of those the user corrected.
        public var corrected: [Int]?
        public init(speaker: Int, start: Double, end: Double, words: [String], corrected: [Int]? = nil) {
            (self.speaker, self.start, self.end, self.words, self.corrected) = (speaker, start, end, words, corrected)
        }
    }

    /// A voice silent this long has finished its sentence.
    public static let turnGap = 1.0
    /// Tokens a window shares with the next: neither trusts its last ones.
    private static let overlap = 16
    private static let marks: Set<Character> = [".", ",", "?", "!", ";", ":", "…", "¿", "¡", "\"", "«", "»"]
    private static let sentenceEnds: Set<Character> = [".", "?", "!", "…"]
    /// The marks the model may write; any other label is left out.
    private static let written: Set<String> = [".", ",", "?"]
    /// Of the 47 languages both models know, those written with these marks and measured
    /// (`bench/results/readable-languages-2026-12-22.md`). Another comes back as it was.
    private static let languages = Set(
        "bg de en es et fi fr hr hu id it kk ky lt lv mk nl pl pt ro ru sr uk".split(separator: " ").map(String.init)
    )

    private let model: any PunctuationModel
    private let tokenizer: Tokenizer

    public init(model: any PunctuationModel, tokenizer: Tokenizer) {
        self.model = model
        self.tokenizer = tokenizer
    }

    /// As many words back as given, each in its place. Nil when a word would have changed:
    /// the caller keeps the text it has.
    public func format(_ segments: [Segment], language: String?) throws -> [Segment]? {
        guard let language, Self.languages.contains(language) else { return segments }
        var result = segments
        let punctuated = segments.map(Self.isPunctuated)
        for speaker in Set(segments.map(\.speaker)).sorted() {
            let order = segments.indices.filter { segments[$0].speaker == speaker }
                .sorted { (segments[$0].start, $0) < (segments[$1].start, $1) }
            guard order.contains(where: { !punctuated[$0] }) else { continue }
            // The model reads the punctuated segments too, without their marks: they are the others' context.
            var places: [(segment: Int, word: Int)] = []
            var bare: [String] = []
            for segment in order {
                for (word, text) in segments[segment].words.enumerated() {
                    let text = Self.normalized(text)
                    guard !text.isEmpty else { continue }
                    places.append((segment, word))
                    bare.append(text)
                }
            }
            guard !bare.isEmpty else { continue }
            var words = try write(bare, language: language)
            for i in words.indices {
                let (segment, word) = places[i]
                let original = segments[segment].words[word]
                // « NATO », « SM10 », or a name inside a sentence: a capital the engine heard.
                let capitals = original.filter(\.isUppercase).count
                if capitals >= 2 || (word > 0 && original.first?.isUppercase == true),
                    let range = words[i].range(of: original, options: .caseInsensitive)
                {
                    words[i].replaceSubrange(range, with: original)
                }
                if i == 0 || opens(segment, after: places[i - 1].segment, segments, punctuated) {
                    words[i] = Self.capitalized(words[i])
                }
                if i + 1 == words.count || Self.pauses(segments[segment], segments[places[i + 1].segment], places[i + 1].segment != segment) {
                    if words[i].last == "," { words[i].removeLast() }
                    if words[i].last != ".", words[i].last != "?" { words[i] += "." }
                }
            }
            if language == "fr" { Self.hyphenate(segments, places, &words, punctuated) }
            for (place, word) in zip(places, words)
            where !punctuated[place.segment] && segments[place.segment].corrected?.contains(place.word) != true {
                result[place.segment].words[place.word] = word
            }
        }
        return Self.sameWords(segments, result) ? result : nil
    }

    /// Whether a segment starts a sentence after the same voice's segment before it.
    private func opens(_ segment: Int, after before: Int, _ segments: [Segment], _ punctuated: [Bool]) -> Bool {
        guard before != segment else { return false }
        if Self.pauses(segments[before], segments[segment], true) { return true }
        return punctuated[before] && segments[before].words.last?.last.map(Self.sentenceEnds.contains) == true
    }

    private static func pauses(_ before: Segment, _ after: Segment, _ apart: Bool) -> Bool {
        apart && after.start - before.end >= turnGap
    }

    private func write(_ bare: [String], language: String) throws -> [String] {
        let pieces = bare.map { tokenizer.pieces(of: $0) }
        let marks = try marks(of: pieces.flatMap { $0.map(\.id) })
        var at = 0
        return zip(bare, pieces).map { text, pieces in
            let mine = marks[at..<at + pieces.count]
            at += pieces.count
            var capitals: [Bool] = []
            for (piece, mark) in zip(pieces, mine) {
                for i in piece.text.indices {
                    let place = piece.text.distance(from: piece.text.startIndex, to: i)
                    if piece.text[i] != Tokenizer.space {
                        capitals.append(place < mark.capitals.count && mark.capitals[place])
                    }
                }
            }
            var word = String(text.enumerated().map { i, character in
                i < capitals.count && capitals[i] ? Self.capital(character) : character
            })
            if mine.first?.before == "¿" { word = "¿" + word }
            if let after = mine.last?.after, Self.written.contains(after) {
                word += after == "?" && language == "fr" ? " ?" : after
            }
            return word
        }
    }

    private func marks(of tokens: [Int64]) throws -> [TokenMarks] {
        let room = model.windowTokens - 2
        var result: [TokenMarks] = []
        var from = 0
        while true {
            let to = min(tokens.count, from + room)
            let window = try model.marks(tokens: [tokenizer.start] + tokens[from..<to] + [tokenizer.end])
            guard window.count == to - from + 2 else { throw ReadableError("the model answered for another window") }
            let last = to == tokens.count
            result += window[(result.count - from + 1)..<((last ? to : to - Self.overlap) - from + 1)]
            if last { return result }
            from = to - 2 * Self.overlap
        }
    }

    /// Whether the engine, or an earlier pass, punctuated a segment. A corrected word's marks are the user's.
    static func isPunctuated(_ segment: Segment) -> Bool {
        segment.words.enumerated().contains { i, word in
            segment.corrected?.contains(i) != true && unmarked(word).count != word.count
        }
    }

    /// A word without its marks; « 3.5 » and « 10,000 » keep theirs.
    private static func unmarked(_ word: String) -> String {
        let characters = Array(word)
        return String(characters.indices.filter { i in
            guard marks.contains(characters[i]) else { return true }
            return i > 0 && i + 1 < characters.count && characters[i - 1].isNumber && characters[i + 1].isNumber
        }.map { characters[$0] })
    }

    /// What must not change of a word: its letters and digits, whatever their case. A hyphen at
    /// its end joins it to the next word (« peut- » « être »), and is no letter.
    static func normalized(_ word: String) -> String {
        let text = String(unmarked(word).filter { !$0.isWhitespace }).lowercased()
        return text.hasSuffix("-") ? String(text.dropLast()) : text
    }

    /// French words written apart take back their hyphen (`FrenchHyphens`): within one segment,
    /// between two neighbouring words the user did not correct, when the first has no mark after it.
    private static func hyphenate(
        _ segments: [Segment], _ places: [(segment: Int, word: Int)], _ words: inout [String], _ punctuated: [Bool]
    ) {
        var start = 0
        while start < places.count {
            var end = start + 1
            while end < places.count, places[end].segment == places[start].segment, places[end].word == places[end - 1].word + 1 {
                end += 1
            }
            let segment = places[start].segment
            let corrected = Set(segments[segment].corrected ?? [])
            if !punctuated[segment] {
                let bare = places[start..<end].map { normalized(segments[segment].words[$0.word]) }
                for (i, family) in FrenchHyphens.joins(bare).enumerated() {
                    let n = start + i
                    guard let family, !corrected.contains(places[n].word), !corrected.contains(places[n + 1].word),
                        let last = words[n].last, last.isLetter || last.isNumber
                    else { continue }
                    let (first, second) = family == "fixed" ? FrenchHyphens.capitals(bare, i) : (false, false)
                    words[n] = (first ? capitalized(words[n]) : words[n]) + "-"
                    if second { words[n + 1] = capitalized(words[n + 1]) }
                }
            }
            start = end
        }
    }

    /// The check on everything returned: the same words, in the same places, and to the byte
    /// those that had marks or that the user corrected.
    static func sameWords(_ before: [Segment], _ after: [Segment]) -> Bool {
        before.count == after.count && zip(before, after).allSatisfy { before, after in
            var words = after
            words.words = before.words
            guard words == before, before.words.count == after.words.count else { return false }
            let untouched = isPunctuated(before)
            return zip(before.words, after.words).enumerated().allSatisfy { i, pair in
                untouched || before.corrected?.contains(i) == true
                    ? Array(pair.0.utf8) == Array(pair.1.utf8)
                    : normalized(pair.0) == normalized(pair.1)
            }
        }
    }

    private static func capitalized(_ word: String) -> String {
        guard let i = word.firstIndex(where: \.isLetter), word[..<i].allSatisfy({ $0 == "¿" }) else { return word }
        return word.replacingCharacters(in: i...i, with: String(capital(word[i])))
    }

    /// Its capital, when that one's small letter is the same again: not « ß », nor a Turkish « ı ».
    private static func capital(_ character: Character) -> Character {
        let upper = character.uppercased()
        return upper.count == 1 && upper.lowercased() == String(character) ? Character(upper) : character
    }
}
