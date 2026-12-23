import Foundation
import Testing
@testable import SondineReadable

// No model here: the marks come from the examples, which the server's readable.py answers too
// (apps/compute/dicow-worker/readable_test.py), so that both write the same text.

private struct Rules: Decodable {
    struct Marks: Decodable {
        var before: String?
        var after: String?
        var capitals: [Bool]?
    }
    struct Case: Decodable, CustomTestStringConvertible {
        let name: String
        let language: String?
        let windowTokens: Int
        let marks: [String: Marks]
        let segments: [ReadableFormatter.Segment]
        let expected: [ReadableFormatter.Segment]
        var testDescription: String { name }
    }
    struct Piece: Decodable {
        let text: String
        let score: Float
        let type: Int
        init(from decoder: Decoder) throws {
            var values = try decoder.unkeyedContainer()
            (text, score, type) = (try values.decode(String.self), try values.decode(Float.self), try values.decode(Int.self))
        }
    }
    struct Word: Decodable {
        let word: String
        let ids: [Int64]
    }
    struct Check: Decodable {
        struct After: Decodable {
            let name: String
            let segments: [ReadableFormatter.Segment]
            let same: Bool
        }
        let before: [ReadableFormatter.Segment]
        let after: [After]
    }
    let vocabulary: [Piece]
    let pieces: [Word]
    let cases: [Case]
    let check: Check

    func tokenizer() throws -> Tokenizer {
        try Tokenizer(pieces: vocabulary.map { ($0.text, $0.score, $0.type) })
    }

    static let shared: Rules = {
        let path = URL(fileURLWithPath: #filePath)
            .appendingPathComponent("../../../../packages/engines/src/readable/fixtures/rules.json").standardized
        // The tests are nothing without it.
        return try! JSONDecoder().decode(Rules.self, from: Data(contentsOf: path))
    }()
}

private struct FixedMarks: PunctuationModel {
    let windowTokens: Int
    let start: Int64
    let end: Int64
    let marksById: [Int64: TokenMarks]
    init(_ example: Rules.Case, _ tokenizer: Tokenizer) {
        (windowTokens, start, end) = (example.windowTokens, tokenizer.start, tokenizer.end)
        let ids = Dictionary(uniqueKeysWithValues: Rules.shared.vocabulary.enumerated().map { ($1.text, Int64($0)) })
        marksById = Dictionary(uniqueKeysWithValues: example.marks.map { piece, marks in
            (ids[piece]!, TokenMarks(before: marks.before ?? "", after: marks.after ?? "", capitals: marks.capitals ?? []))
        })
    }
    func marks(tokens: [Int64]) throws -> [TokenMarks] {
        #expect(tokens.count <= windowTokens && tokens.first == start && tokens.last == end)
        return tokens.map { marksById[$0] ?? TokenMarks() }
    }
}

@Suite("readable formatter")
struct ReadableFormatterTests {
    @Test("answers the golden examples", arguments: Rules.shared.cases)
    fileprivate func answers(_ example: Rules.Case) throws {
        let tokenizer = try Rules.shared.tokenizer()
        let formatter = ReadableFormatter(model: FixedMarks(example, tokenizer), tokenizer: tokenizer)
        #expect(try formatter.format(example.segments, language: example.language) == example.expected)
    }

    @Test("the check refuses a changed, moved or missing word, and a touched one that had marks")
    func check() {
        let check = Rules.shared.check
        for after in check.after {
            #expect(ReadableFormatter.sameWords(check.before, after.segments) == after.same, "\(after.name)")
        }
    }
}

@Suite("tokenizer")
struct TokenizerTests {
    @Test("the most probable pieces, unknown characters as one")
    func pieces() throws {
        let tokenizer = try Rules.shared.tokenizer()
        for piece in Rules.shared.pieces {
            #expect(tokenizer.pieces(of: piece.word).map(\.id) == piece.ids, "\(piece.word)")
        }
    }

    @Test("reads a SentencePiece file, refuses another")
    func file() throws {
        func piece(_ text: String, _ score: Float, _ type: UInt8) -> [UInt8] {
            let body = [0x0A, UInt8(text.utf8.count)] + Array(text.utf8) + [0x15]
                + withUnsafeBytes(of: score.bitPattern.littleEndian, Array.init) + [0x18, type]
            return [0x0A, UInt8(body.count)] + body
        }
        // Another field (the trainer's settings) is passed over.
        let bytes = piece("<unk>", 0, 2) + piece("▁a", -1.5, 1) + [0x12, 2, 1, 2]
        let read = try Tokenizer.pieces(in: bytes)
        #expect(read.map(\.text) == ["<unk>", "▁a"] && read[1].score == -1.5 && read[0].type == 2)
        #expect(throws: ReadableError.self) { try Tokenizer.pieces(in: Array(bytes.dropLast(3)) + [0x50]) }
        #expect(throws: ReadableError.self) { try Tokenizer(pieces: [("a", 0, 1)]) }
    }
}

/// The French hyphens' lists and cases, which the server's hyphens.py answers too
/// (apps/compute/dicow-worker/readable_test.py).
private struct HyphenRules: Decodable {
    struct Case: Decodable, CustomTestStringConvertible {
        let words: [String]
        let families: [String?]
        let expected: [String]
        var testDescription: String { words.joined(separator: " ") }
    }
    let lists: [String: [String]]
    let cases: [Case]

    static let shared: HyphenRules = {
        let path = URL(fileURLWithPath: #filePath)
            .appendingPathComponent("../../../../packages/engines/src/readable/fixtures/hyphens.json").standardized
        return try! JSONDecoder().decode(HyphenRules.self, from: Data(contentsOf: path))
    }()
}

@Suite("French hyphens")
struct FrenchHyphensTests {
    @Test("the lists are the server's")
    func lists() {
        #expect(FrenchHyphens.lists.mapValues { $0.sorted() } == HyphenRules.shared.lists)
    }

    @Test("answers the examples", arguments: HyphenRules.shared.cases)
    fileprivate func answers(_ example: HyphenRules.Case) {
        let families = FrenchHyphens.joins(example.words)
        #expect(families == example.families)
        let written = example.words.enumerated().map { k, word in
            let first = k < families.count && families[k] == "fixed" && FrenchHyphens.capitals(example.words, k).0
            let second = k > 0 && families[k - 1] == "fixed" && FrenchHyphens.capitals(example.words, k - 1).1
            let cased = first || second ? word.prefix(1).uppercased() + word.dropFirst() : word
            return cased + (k < families.count && families[k] != nil ? "-" : "")
        }
        #expect(written == example.expected)
    }

    @Test("a joining hyphen is no letter")
    func check() {
        #expect(ReadableFormatter.normalized("peut-") == "peut")
        #expect(ReadableFormatter.normalized("peut-être") == "peut-être")
        let before = [ReadableFormatter.Segment(speaker: 0, start: 0, end: 1, words: ["peut", "être"])]
        #expect(ReadableFormatter.sameWords(before, [.init(speaker: 0, start: 0, end: 1, words: ["Peut-", "être."])]))
        #expect(!ReadableFormatter.sameWords(before, [.init(speaker: 0, start: 0, end: 1, words: ["Peut-", "-être."])]))
    }
}
