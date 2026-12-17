import AppKit
import SondineDictation

/// What dictation needs from macOS (ADR 056). TCC credits Sondine.app, the
/// process that started the helper: the grants are Sondine's.
enum Permissions {
    static func current() -> DictationPermissions {
        DictationPermissions(
            accessibility: Grant(AXIsProcessTrusted()),
            postEvents: Grant(CGPreflightPostEventAccess()),
            listenEvents: Grant(CGPreflightListenEventAccess())
        )
    }

    /// One key alone may listen: Input Monitoring, or Accessibility, which passes too.
    static var canListen: Bool {
        CGPreflightListenEventAccess() || AXIsProcessTrusted()
    }

    /// Shows macOS's prompt, or opens its pane when it was answered before.
    static func request(_ which: DictationPermission) {
        switch which {
        case .accessibility:
            // `kAXTrustedCheckOptionPrompt`, spelled out: the global is not concurrency-safe.
            _ = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
        case .postEvents:
            _ = CGRequestPostEventAccess()
        case .listenEvents:
            _ = CGRequestListenEventAccess()
        }
    }
}
