import CSondineOnnx
import Foundation

/// 1-800-BAD-CODE's models for punctuation and case (Apache-2.0), in int8, on the CPU.
public final class OnnxPunctuation: PunctuationModel {
    public enum Size: String, CaseIterable, Sendable {
        /// `xlm-roberta_punctuation_fullstop_truecase`, 279 MB.
        case large
        /// `punct_cap_seg_47_language`, 59 MB.
        case small
    }

    public let windowTokens: Int
    /// The first of the model's `post_labels` (its config.yaml); the others are other scripts' marks.
    private let after: [String]
    /// Its `pre_labels`.
    private static let before = ["", "¿"]

    private let session: OpaquePointer

    public init(modelPath: String, size: Size, threads: Int32 = 4) throws {
        switch size {
        // The second label of the large one is for acronyms (« U.S. »): left out.
        case .large: (windowTokens, after) = (256, ["", "", ".", ",", "?"])
        case .small: (windowTokens, after) = (128, ["", ".", ",", "?"])
        }
        var error = [CChar](repeating: 0, count: 512)
        let threading = SondineOrtThreading(intra_op_threads: threads, inter_op_threads: 1, allow_spinning: 0, sequential: 1)
        guard let options = sondine_ort_options_create(threading, &error, error.count) else { throw Self.failure(error) }
        defer { sondine_ort_options_destroy(options) }
        guard let session = sondine_readable_create(modelPath, options, &error, error.count) else { throw Self.failure(error) }
        self.session = session
    }

    deinit { sondine_readable_destroy(session) }

    public func marks(tokens: [Int64]) throws -> [TokenMarks] {
        let cased = Int(SONDINE_READABLE_CASED)
        var before = [Int64](repeating: 0, count: tokens.count)
        var after = before
        var capitals = [UInt8](repeating: 0, count: tokens.count * cased)
        var error = [CChar](repeating: 0, count: 512)
        guard sondine_readable_run(session, tokens, tokens.count, &before, &after, &capitals, &error, error.count) == 0 else {
            throw Self.failure(error)
        }
        return tokens.indices.map { i in
            TokenMarks(
                before: Self.label(before[i], Self.before),
                after: Self.label(after[i], self.after),
                capitals: capitals[i * cased..<(i + 1) * cased].map { $0 != 0 }
            )
        }
    }

    private static func label(_ index: Int64, _ labels: [String]) -> String {
        labels.indices.contains(Int(index)) ? labels[Int(index)] : ""
    }

    private static func failure(_ message: [CChar]) -> ReadableError {
        ReadableError(String(decoding: message.prefix { $0 != 0 }.map(UInt8.init(bitPattern:)), as: UTF8.self))
    }
}
