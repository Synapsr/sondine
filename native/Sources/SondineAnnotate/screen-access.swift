// Ported from Hex (github.com/anomalyco/hex, MIT, Copyright (c) 2026 Christopher Langton):
// crates/capture/src/capture/macos.rs's screen-access probe, at commit 2bf034f.
// See HEX-LICENSE and UPSTREAM.md beside this file.

import CoreGraphics
import Foundation
import ScreenCaptureKit

/// Whether this process may film the screen. `CGPreflightScreenCaptureAccess` keeps the answer it
/// had when the process started, so a grant made since reads as refused there. Hex's way, kept
/// here: ask a fresh process (`sondine-annotate probe`), which takes a real 64×40 shot.
public enum ScreenAccess: String, Sendable, Codable {
    case granted
    case refused

    /// A real shot of the main display, 64×40, then dropped. Never prompts: a refused grant fails.
    public static func probe() async -> ScreenAccess {
        guard CGPreflightScreenCaptureAccess() else { return .refused }
        do {
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
            guard let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() }) ?? content.displays.first else {
                return .refused
            }
            let configuration = SCStreamConfiguration()
            configuration.width = 64
            configuration.height = 40
            configuration.showsCursor = false
            _ = try await SCScreenshotManager.captureImage(
                contentFilter: SCContentFilter(display: display, excludingWindows: []), configuration: configuration
            )
            return .granted
        } catch {
            return .refused
        }
    }

    /// Asks macOS for Screen Recording: its prompt the first time, its answer after. Credited to
    /// the app that started this process (Sondine.app, ADR 010).
    public static func request() -> ScreenAccess {
        CGRequestScreenCaptureAccess() ? .granted : .refused
    }
}
