import Foundation
import Testing
@testable import SondineReadable

// No model here: the marks come from a rule on the tokens.

private let vocabulary: [(text: String, score: Float, type: Int)] = [
    ("<s>", 0, 3), ("<pad>", 0, 3), ("</s>", 0, 3), ("<unk>", 0, 2), ("▁", -5, 1),
] + "abcdefghijklmnopqrstuvwxyzéù'0123456789.".map { (String($0), -4, 1) } + [
    ("▁paul", -2, 1), ("▁est", -2, 1), ("▁là", -2, 1), ("▁vous", -2, 1), ("▁venez", -2, 1), ("▁pa", -2.5, 1), ("ul", -1, 1),
]

private struct Rule: PunctuationModel {
    var windowTokens = 256
    var mark: @Sendable (Int64) -> TokenMarks = { _ in TokenMarks() }
    func marks(tokens: [Int64]) throws -> [TokenMarks] {
        #expect(tokens.count <= windowTokens && tokens.first == 0 && tokens.last == 2)
        return tokens.map(mark)
    }
}

private func id(_ text: String) -> Int64 { Int64(vocabulary.firstIndex { $0.text == text }!) }

private func formatter(windowTokens: Int = 256, _ rules: [String: TokenMarks] = [:]) throws -> ReadableFormatter {
    let byId = Dictionary(uniqueKeysWithValues: rules.map { (id($0.key), $0.value) })
    return ReadableFormatter(
        model: Rule(windowTokens: windowTokens) { byId[$0] ?? TokenMarks() }, tokenizer: try Tokenizer(pieces: vocabulary)
    )
}

private func segment(_ text: String, _ start: Double = 0, _ end: Double = 1, speaker: Int = 0, corrected: [Int]? = nil) -> ReadableFormatter.Segment {
    .init(speaker: speaker, start: start, end: end, words: text.split(separator: "_").map(String.init), corrected: corrected)
}

private let paul = TokenMarks(capitals: [false, true])

@Suite("readable formatter")
struct ReadableFormatterTests {
    @Test("writes the model's capitals and marks, and closes a voice's last sentence")
    func writes() throws {
        let f = try formatter(["▁paul": paul, "▁là": .init(after: ",")])
        #expect(try f.format([segment("vous_venez_là_paul_est_là")], language: "fr") == [segment("Vous_venez_là,_Paul_est_là.")])
    }

    @Test("a silence ends a sentence; a segment cut in the middle of one does not")
    func silence() throws {
        let f = try formatter()
        let result = try f.format([segment("paul_est", 0, 1), segment("là", 1.2, 2), segment("vous_venez", 3.1, 4)], language: "fr")
        #expect(result == [segment("Paul_est", 0, 1), segment("là.", 1.2, 2), segment("Vous_venez.", 3.1, 4)])
    }

    @Test("each voice is read apart, in time order, whatever the order given")
    func voices() throws {
        let f = try formatter()
        let result = try f.format(
            [segment("là", 1.1, 2), segment("venez", 0.5, 1.5, speaker: 1), segment("paul", 0, 1)], language: "fr")
        #expect(result == [segment("là.", 1.1, 2), segment("Venez.", 0.5, 1.5, speaker: 1), segment("Paul", 0, 1)])
    }

    @Test("a question: a space before its mark in French only, ¿ in Spanish")
    func questions() throws {
        let f = try formatter(["▁vous": .init(before: "¿"), "▁venez": .init(after: "?")])
        #expect(try f.format([segment("vous_venez")], language: "es") == [segment("¿Vous_venez?")])
        #expect(try formatter(["▁venez": .init(after: "?")]).format([segment("vous_venez")], language: "fr") == [segment("Vous_venez ?")])
    }

    @Test("a segment that has marks comes back to the byte, and opens the next one's sentence")
    func punctuated() throws {
        let f = try formatter(["▁là": .init(after: ",")])
        let result = try f.format([segment("paul_est,_là.Vous", 0, 1), segment("PAUL_est_là.", 1, 2), segment("vous_là_venez", 2, 3)], language: "fr")
        #expect(result == [segment("paul_est,_là.Vous", 0, 1), segment("PAUL_est_là.", 1, 2), segment("Vous_là,_venez.", 2, 3)])
        #expect(try f.format(try #require(result), language: "fr") == result)
    }

    @Test("a corrected word comes back to the byte, its own marks not taken for the engine's")
    func corrected() throws {
        let f = try formatter(["▁paul": paul, "▁là": .init(after: "?")])
        let result = try f.format([segment("paul_est_là", corrected: [0, 2])], language: "en")
        #expect(result == [segment("paul_est_là", corrected: [0, 2])])
        #expect(try f.format([segment("vous,_paul_est", corrected: [0])], language: "en") == [segment("vous,_Paul_est.", corrected: [0])])
    }

    @Test("the engine's own capitals stay inside a segment, and a number's point is no mark")
    func capitals() throws {
        let f = try formatter()
        #expect(try f.format([segment("est_Paul_NATO_3.5")], language: "en") == [segment("Est_Paul_NATO_3.5.")])
    }

    @Test("windows that overlap give each token its marks once")
    func windows() throws {
        let words = (0..<200).map { $0 % 7 == 0 ? "paul" : "est" }
        let rules = ["▁paul": TokenMarks(after: ",", capitals: [false, true])]
        let long = ReadableFormatter.Segment(speaker: 0, start: 0, end: 60, words: words)
        #expect(try formatter(windowTokens: 50, rules).format([long], language: "en") == formatter(rules).format([long], language: "en"))
    }

    @Test("the check refuses a changed, moved or missing word, and a touched one that had marks")
    func check() {
        let before = [segment("paul_est_là"), segment("oui,_Paul", corrected: nil), segment("x_y", corrected: [1])]
        let same = { (after: [ReadableFormatter.Segment]) in ReadableFormatter.sameWords(before, after) }
        #expect(same([segment("Paul_est_là ?"), before[1], segment("X_y", corrected: [1])]))
        #expect(!same([segment("Paul_es_là"), before[1], before[2]]))
        #expect(!same([segment("est_paul_là"), before[1], before[2]]))
        #expect(!same([segment("paul_est"), before[1], before[2]]))
        #expect(!same([before[0], segment("Oui,_Paul"), before[2]]))
        #expect(!same([before[0], before[1], segment("x_Y", corrected: [1])]))
        #expect(!same([before[0], before[1]]))
    }

    @Test("nothing to write: no segment, no word, a word of marks alone")
    func empty() throws {
        let f = try formatter()
        for segments in [[], [segment("")], [segment("...")], [segment("?_!")]] {
            #expect(try f.format(segments, language: nil) == segments)
        }
    }
}

@Suite("tokenizer")
struct TokenizerTests {
    @Test("the most probable pieces, unknown characters as one")
    func pieces() throws {
        let tokenizer = try Tokenizer(pieces: vocabulary)
        #expect(tokenizer.pieces(of: "paul").map(\.text) == ["▁paul"])
        #expect(tokenizer.pieces(of: "paulé").map(\.text) == ["▁paul", "é"])
        #expect(tokenizer.pieces(of: "a漢字b").map(\.id) == [id("▁"), id("a"), 3, id("b")])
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
