import Foundation

public struct ReadableError: Error, CustomStringConvertible {
    public let description: String
    public init(_ description: String) { self.description = description }
}

/// A SentencePiece unigram vocabulary (`sp.model`): one word to its most probable pieces.
/// Only what the punctuation model needs: no sampling, no byte fallback, no text back.
public struct Tokenizer: Sendable {
    public struct Piece: Equatable, Sendable {
        public let id: Int64
        public let text: String
    }

    static let space: Character = "\u{2581}"
    /// SentencePiece's own penalty below the least probable piece.
    private static let unknownPenalty: Float = 10

    private let ids: [String: (id: Int64, score: Float)]
    private let longest: Int
    private let unknownScore: Float
    public let unknown: Int64
    public let start: Int64
    public let end: Int64

    /// `type` is SentencePiece's: 1 normal, 2 unknown, 3 control.
    public init(pieces: [(text: String, score: Float, type: Int)]) throws {
        var ids: [String: (id: Int64, score: Float)] = [:]
        var longest = 1
        var lowest: Float = 0
        var named: [String: Int64] = [:]
        for (index, piece) in pieces.enumerated() {
            if piece.type == 1 {
                ids[piece.text] = (Int64(index), piece.score)
                longest = max(longest, piece.text.unicodeScalars.count)
                lowest = min(lowest, piece.score)
            } else {
                named[piece.text] = Int64(index)
            }
        }
        guard let unknown = named["<unk>"], let start = named["<s>"], let end = named["</s>"], !ids.isEmpty else {
            throw ReadableError("the vocabulary has no <unk>, <s> or </s>")
        }
        self.ids = ids
        self.longest = longest
        self.unknownScore = lowest - Self.unknownPenalty
        self.unknown = unknown
        self.start = start
        self.end = end
    }

    public init(contentsOf url: URL) throws {
        try self.init(pieces: Self.pieces(in: [UInt8](Data(contentsOf: url))))
    }

    /// The pieces of one word, a leading `▁` on the first.
    public func pieces(of word: String) -> [Piece] {
        let scalars = Array(([Self.space] + word.precomposedStringWithCompatibilityMapping).flatMap(\.unicodeScalars))
        let count = scalars.count
        var best = [Float](repeating: -.infinity, count: count + 1)
        var from = [Int](repeating: 0, count: count + 1)
        best[0] = 0
        for i in 0..<count {
            var text = ""
            for j in i..<min(count, i + longest) {
                text.unicodeScalars.append(scalars[j])
                guard let piece = ids[text] else { continue }
                if best[i] + piece.score > best[j + 1] { (best[j + 1], from[j + 1]) = (best[i] + piece.score, i) }
            }
            if best[i] + unknownScore > best[i + 1] { (best[i + 1], from[i + 1]) = (best[i] + unknownScore, i) }
        }
        var pieces: [Piece] = []
        var j = count
        while j > 0 {
            let text = String(String.UnicodeScalarView(scalars[from[j]..<j]))
            let id = ids[text]?.id ?? unknown
            // SentencePiece writes neighbouring unknown characters as one piece.
            if id == unknown, let next = pieces.last, next.id == unknown {
                pieces[pieces.count - 1] = Piece(id: unknown, text: text + next.text)
            } else {
                pieces.append(Piece(id: id, text: text))
            }
            j = from[j]
        }
        return pieces.reversed()
    }

    /// `ModelProto.pieces` (field 1), each a message of `piece` (1), `score` (2) and `type` (3).
    static func pieces(in bytes: [UInt8]) throws -> [(text: String, score: Float, type: Int)] {
        var pieces: [(text: String, score: Float, type: Int)] = []
        try fields(of: bytes[...]) { field, _, body in
            guard field == 1 else { return }
            var piece = (text: "", score: Float(0), type: 1)
            try fields(of: body) { field, number, body in
                switch field {
                case 1: piece.text = String(decoding: body, as: UTF8.self)
                case 2: piece.score = Float(bitPattern: UInt32(truncatingIfNeeded: number))
                case 3: piece.type = Int(truncatingIfNeeded: number)
                default: break
                }
            }
            pieces.append(piece)
        }
        return pieces
    }

    /// Protocol buffers' fields: a number (varint or fixed), or a body (length-delimited).
    private static func fields(of bytes: ArraySlice<UInt8>, _ take: (Int, UInt64, ArraySlice<UInt8>) throws -> Void) throws {
        let broken = ReadableError("the vocabulary is not a SentencePiece model")
        var at = bytes.startIndex
        func varint() throws -> UInt64 {
            var value: UInt64 = 0
            for shift in stride(from: 0, to: 64, by: 7) {
                guard at < bytes.endIndex else { throw broken }
                let byte = bytes[at]
                at += 1
                value |= UInt64(byte & 0x7F) << UInt64(shift)
                if byte < 0x80 { return value }
            }
            throw broken
        }
        func fixed(_ size: Int) throws -> UInt64 {
            guard bytes.endIndex - at >= size else { throw broken }
            defer { at += size }
            return bytes[at..<at + size].reversed().reduce(0) { $0 << 8 | UInt64($1) }
        }
        while at < bytes.endIndex {
            let key = try varint()
            let field = Int(truncatingIfNeeded: key >> 3)
            switch key & 7 {
            case 0: try take(field, varint(), [])
            case 1: try take(field, fixed(8), [])
            case 5: try take(field, fixed(4), [])
            case 2:
                let length = try varint()
                guard length <= UInt64(bytes.endIndex - at) else { throw broken }
                let body = bytes[at..<at + Int(length)]
                at += Int(length)
                try take(field, 0, body)
            default: throw broken
            }
        }
    }
}
