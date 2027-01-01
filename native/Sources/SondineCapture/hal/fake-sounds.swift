import Foundation

/// Recordings the fake Mac hears, for labs and measures that need speech rather than a tone:
/// `SONDINE_FAKE_SOUNDS` names a folder with `mic.pcm` (the room), `call.pcm` (the far side of a
/// Zoom call, which goes on while it plays) or both, 16 kHz mono 16-bit. Silence until the
/// folder holds a file `go`; `started` then says when the first sample played (wall ms).
public final class FakeSounds: @unchecked Sendable {
    /// No process has it: what the OS says of it is said here.
    public static let callPID: Int32 = Int32.max - 1
    public static let callApp = AppBundle(bundleId: "us.zoom.xos", name: "Zoom")

    let hasCall: Bool
    private let folder: URL
    private let mic: Data
    private let call: Data
    // Confined to the driver's queue.
    private(set) var begunAt: Double?

    public init?(folder path: String?) {
        guard let path else { return nil }
        folder = URL(filePath: path, directoryHint: .isDirectory)
        let read = { (name: String, folder: URL) in
            (try? Data(contentsOf: folder.appending(path: name), options: .alwaysMapped)) ?? Data()
        }
        mic = read("mic.pcm", folder)
        call = read("call.pcm", folder)
        hasCall = !call.isEmpty
    }

    /// Whether the call is on at `seconds` of the driver's clock.
    func isCalling(at seconds: Double) -> Bool {
        guard hasCall, let begunAt else { return false }
        return seconds < begunAt + Double(call.count / 2) / 16_000 + 2
    }

    /// Looks for `go`, from the driver's clock.
    func look(at seconds: Double) {
        guard begunAt == nil, FileManager.default.fileExists(atPath: folder.appending(path: "go").path(percentEncoded: false)) else { return }
        // The call is on, and its track opened, before anyone speaks.
        begunAt = seconds + 2
        let wallMs = Int((Date().timeIntervalSince1970 + 2) * 1_000)
        try? Data("\(wallMs)\n".utf8).write(to: folder.appending(path: "started"))
    }

    /// The recording at `seconds`, between its samples; 0 before and after it.
    func value(call isCall: Bool, at seconds: Double) -> Float {
        guard let begunAt, seconds >= begunAt else { return 0 }
        let sound = isCall ? call : mic
        let position = (seconds - begunAt) * 16_000
        let index = Int(position)
        let count = sound.count / 2
        guard index + 1 < count else { return 0 }
        // A windowed sinc, not a line between two samples: that one takes 2 to 8 dB off a voice above 4 kHz.
        return sound.withUnsafeBytes { bytes in
            var value = 0.0
            for i in max(0, index + 1 - Self.reach)...min(count - 1, index + Self.reach) {
                let x = Double.pi * (position - Double(i))
                let weight = x == 0 ? 1 : sin(x) / x * (0.5 + 0.5 * cos(x / Double(Self.reach)))
                value += weight * Double(Int16(littleEndian: bytes.loadUnaligned(fromByteOffset: i * 2, as: Int16.self)))
            }
            return Float(value / 32_768)
        }
    }

    /// Samples looked at on each side of a moment.
    private static let reach = 16
}

/// The real OS, which also knows the fake call's process as Zoom.
public struct FakeCallIntrospection: ProcessIntrospection {
    private let real = DarwinProcessIntrospection()

    public init() {}

    private func isCall(_ pid: Int32) -> Bool { pid == FakeSounds.callPID }
    public func responsiblePID(_ pid: Int32) -> Int32? { isCall(pid) ? pid : real.responsiblePID(pid) }
    public func parentPID(_ pid: Int32) -> Int32? { isCall(pid) ? 1 : real.parentPID(pid) }
    public func startWallNs(_ pid: Int32) -> UInt64? { isCall(pid) ? 1 : real.startWallNs(pid) }
    public func executablePath(_ pid: Int32) -> String? { isCall(pid) ? nil : real.executablePath(pid) }
    public func processName(_ pid: Int32) -> String? { isCall(pid) ? "zoom.us" : real.processName(pid) }
    public func runningApp(_ pid: Int32) -> AppBundle? { isCall(pid) ? FakeSounds.callApp : real.runningApp(pid) }
    public func enclosingApp(path: String) -> AppBundle? { real.enclosingApp(path: path) }
    public func installedApp(named name: String) -> AppBundle? { real.installedApp(named: name) }
}
