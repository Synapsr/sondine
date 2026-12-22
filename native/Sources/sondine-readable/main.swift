import Foundation
import SondineReadable

// sondine-readable --size large|small --model <model.onnx> --vocabulary <sp.model>
//
// Reads one request on stdin and writes one answer on stdout, both JSON: a
// conversation's segments, then the same segments with capitals and
// punctuation, each word in its place. `corrected` lists the places of the
// words the user corrected. It opens no file but the model's two and needs no
// network; nothing of what was said goes to stderr.
//
//   {"language":"fr","segments":[{"speaker":0,"start":1.2,"end":2.4,"words":["je","dirais","l'été"],"corrected":[2]}]}
//   {"checked":true,"segments":[{"speaker":0,"start":1.2,"end":2.4,"words":["Je","dirais","l'été"],"corrected":[2]}]}
//
// `checked` is false when a word would have changed: the segments are then the request's.

struct Request: Decodable {
    let language: String?
    let segments: [ReadableFormatter.Segment]
}

struct Answer: Encodable {
    let checked: Bool
    let segments: [ReadableFormatter.Segment]
}

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data("sondine-readable: \(message)\n".utf8))
    exit(1)
}

let arguments = Array(CommandLine.arguments.dropFirst())
guard arguments.count == 6, arguments[0] == "--size", let size = OnnxPunctuation.Size(rawValue: arguments[1]),
    arguments[2] == "--model", arguments[4] == "--vocabulary"
else {
    fail("usage: sondine-readable --size large|small --model <model.onnx> --vocabulary <sp.model> < request.json")
}
guard let request = try? JSONDecoder().decode(Request.self, from: FileHandle.standardInput.readDataToEndOfFile()) else {
    // Never the decoder's own error: it may quote the transcript.
    fail("the request is not the JSON expected")
}
do {
    let formatter = try ReadableFormatter(
        model: OnnxPunctuation(modelPath: arguments[3], size: size),
        tokenizer: Tokenizer(contentsOf: URL(fileURLWithPath: arguments[5]))
    )
    let written = try formatter.format(request.segments, language: request.language)
    let answer = Answer(checked: written != nil, segments: written ?? request.segments)
    FileHandle.standardOutput.write(try JSONEncoder().encode(answer) + Data([10]))
} catch {
    fail("\(error)")
}
