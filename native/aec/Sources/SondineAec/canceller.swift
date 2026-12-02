import CSondineAec

/// WebRTC's AEC3 over 10 ms frames of 16 kHz PCM16 (ADR 055).
public final class EchoCanceller {
    /// Samples per frame: 10 ms at 16 kHz.
    public static let frameSamples = Int(SONDINE_AEC_FRAME)
    /// The echo path the adaptive filter covers: a room's reverberation, not only the direct path.
    public static let defaultFilterMs = 250
    public static var library: String { String(cString: sondine_aec_library()) }

    private let handle: OpaquePointer

    public init(filterMs: Int = EchoCanceller.defaultFilterMs) throws {
        guard let handle = sondine_aec_create(Int32(filterMs)) else { throw AecError.create }
        self.handle = handle
    }

    deinit { sondine_aec_destroy(handle) }

    /// One frame: `far` is what the speakers played, `near` what the microphone heard; returns the microphone without the far voice.
    public func process(far: UnsafePointer<Int16>, near: UnsafePointer<Int16>, out: UnsafeMutablePointer<Int16>) throws {
        let code = sondine_aec_process(handle, far, near, out)
        if code != 0 { throw AecError.process(Int(code)) }
    }
}

public enum AecError: Error, Equatable {
    case create
    case process(Int)
}
