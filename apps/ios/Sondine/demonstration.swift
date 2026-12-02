import SwiftUI
import UIKit

/// « Voir une démonstration », under « Mac » before pairing (ADR 031, amended
/// 2026-12-02): the app's screens on invented data, for App Review and for
/// anyone with no Mac at hand. Its own model (`AppModel` in `.demo`), in its
/// own folder, with a scripted microphone and an invented Mac: the person's
/// recordings, pairing and settings are never read or touched. A band above
/// every screen, sheets included, says so and quits it.
@MainActor @Observable
final class Demonstration {
    static let shared = Demonstration()

    /// The demonstration's model while it runs; the screens show it instead of the real one.
    private(set) var model: AppModel?
    private var band: UIWindow?

    func start() {
        guard model == nil else { return }
        let demo = AppModel(mode: .demo, primary: false)
        demo.becameActive()
        model = demo
        showBand()
    }

    func stop() {
        guard let demo = model else { return }
        model = nil
        band?.isHidden = true
        band = nil
        Task {
            if demo.snapshot.phase != .idle { await demo.stop() }
            demo.wentToBackground()
            try? FileManager.default.removeItem(at: AppModel.demoFolder)
        }
    }

    private func showBand() {
        let scene = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .first { $0.activationState == .foregroundActive } ?? UIApplication.shared.connectedScenes.first as? UIWindowScene
        guard let scene else { return }
        let host = UIHostingController(rootView: DemonstrationBand { [weak self] in self?.stop() })
        host.view.backgroundColor = .clear
        // Its own small window sits in the home indicator's margin: no margin inside it.
        host.safeAreaRegions = []
        // A window the band's size, at the bottom over the home indicator: the
        // touches elsewhere reach the app's window under it.
        let bounds = scene.coordinateSpace.bounds
        let size = host.sizeThatFits(in: bounds.size)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: (bounds.width - size.width) / 2, y: bounds.height - size.height - 4, width: size.width, height: size.height)
        window.rootViewController = host
        // Above sheets and full-screen covers, below the system's alerts.
        window.windowLevel = .alert - 1
        window.isHidden = false
        band = window
    }
}

/// « Démonstration · données inventées · Quitter », at the very bottom of every
/// screen, over the home indicator, where no control of the app sits.
private struct DemonstrationBand: View {
    let quit: () -> Void

    var body: some View {
        // The whole band quits: a target larger than its last word.
        Button(action: quit) {
            HStack(spacing: Theme.Space.xxs) {
                Text("Demo · invented data ·")
                Text("Quit").underline()
            }
            .font(Theme.Text.s.weight(.semibold))
            .lineLimit(1)
            .foregroundStyle(.white)
            .padding(.horizontal, Theme.Space.s)
            .padding(.vertical, 5)
            .background(Capsule().fill(Theme.ink))
        }
        .buttonStyle(.plain)
        .fixedSize()
        .accessibilityIdentifier("quit-demo")
    }
}
