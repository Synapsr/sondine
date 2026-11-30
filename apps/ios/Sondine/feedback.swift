import Gleap
import SwiftUI

/// « Signaler un problème » and « Nous écrire » (ADR 051): Gleap's form and
/// chat. Nothing of Gleap runs before the first tap: no initialisation at
/// launch. What reaches Gleap is what the person writes, attaches or answers;
/// logs, network requests, replays, page views, device data and identity
/// stay off.
enum FeedbackKind: String, Identifiable {
    case problem, message
    var id: String { rawValue }
}

/// A client key: it names the project, not a person.
private let gleapProjectId = "1lnajivp0AIKrtEpxzL2b5uyUe5qX3VP"

@MainActor
final class GleapFeedback: NSObject, GleapDelegate {
    static let shared = GleapFeedback()

    private var started = false
    private var waiting: FeedbackKind?
    private var closed: (() -> Void)?

    /// Opens Gleap over the neutral screen on top; `closed` runs when it goes.
    func open(_ kind: FeedbackKind, closed: @escaping () -> Void) {
        self.closed = closed
        guard started else {
            started = true
            waiting = kind
            Gleap.sharedInstance().delegate = self
            Gleap.disableConsoleLog()
            Gleap.stopNetworkRecording()
            // Matched as a substring of each URL: every request is left out.
            Gleap.setNetworkLogsBlacklist(["/"])
            Gleap.setDisableEnvData(true)
            Gleap.setCaptureEnabled(false)
            Gleap.setRemoteLogCollectionEnabled(false)
            Gleap.setAutoActivationMethodsDisabled()
            // No page views: 19.5.1 sends the top screen's title (a day's
            // date today, whatever title a screen gets tomorrow) only for a
            // NATIVE application, and has no other switch for it. With device
            // data and capture off, the type changes nothing else (ADR 051).
            Gleap.setApplicationType(REACTNATIVE)
            Gleap.showFeedbackButton(false)
            Gleap.setLanguage(Bundle.main.preferredLocalizations.first ?? "en")
            Gleap.initialize(withProjectId: gleapProjectId)
            return
        }
        show(kind)
    }

    private func show(_ kind: FeedbackKind) {
        Self.dropReplays()
        switch kind {
        case .problem:
            if !Gleap.startFeedbackFlow("bugreporting", showBackButton: false) { Gleap.open() }
        case .message:
            Gleap.open()
        }
    }

    /// Replays are a dashboard setting Gleap turns on with its config: none
    /// is kept, whatever the dashboard says (the helper is public in the
    /// pinned SDK, ADR 051).
    private static func dropReplays() {
        GleapReplayHelper.sharedInstance().stop()
        GleapReplayHelper.sharedInstance().clear()
    }

    nonisolated func initialized() {
        Task { @MainActor in
            guard let kind = self.waiting else { return }
            self.waiting = nil
            self.show(kind)
        }
    }

    nonisolated func configLoaded(_ config: [AnyHashable: Any]) {
        Task { @MainActor in Self.dropReplays() }
    }

    nonisolated func widgetClosed() {
        Task { @MainActor in
            self.closed?()
            self.closed = nil
        }
    }
}

/// What Gleap's automatic screenshot sees: Sondine's name on a plain ground,
/// never a recording, a name or a transcript. Gleap opens over it.
struct FeedbackCover: View {
    let kind: FeedbackKind
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(spacing: Theme.Space.m) {
            Text(verbatim: "Sondine").font(Theme.Text.xl).foregroundStyle(Theme.text)
            ProgressView()
            Button("Close") { dismiss() }
                .font(Theme.Text.m)
                .padding(.top, Theme.Space.l)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.canvas)
        .task {
            // On screen first, so the screenshot taken as Gleap opens is this.
            try? await Task.sleep(for: .milliseconds(400))
            GleapFeedback.shared.open(kind) { dismiss() }
        }
    }
}
