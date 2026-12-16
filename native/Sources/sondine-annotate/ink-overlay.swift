// Ported from Hex (github.com/anomalyco/hex, MIT, Copyright (c) 2026 Christopher Langton):
// src/rune_ui/capture_capsule/ink.rs (the ink overlay), at commit 2bf034f.
// See SondineAnnotate/HEX-LICENSE and UPSTREAM.md.

import AppKit
import SondineAnnotate

/// What the overlay draws: strokes in the display's own points (top-left origin), each with its
/// opacity, the pointer's dot while ⇧ draws, and the start glow.
struct InkScene {
    var strokes: [(points: [InkPoint], alpha: Float)] = []
    var tip: InkPoint?
    var glow: Float = 0

    var isEmpty: Bool { strokes.isEmpty && tip == nil && glow <= 0 }
}

/// The red ink on screen, as Hex draws it (`ink.rs`): a borderless, transparent panel over the
/// filmed display, above open menus (level 102), on every Space and over full-screen apps. It
/// lets the pointer through, except while drawing with the held key or the pen, when it takes
/// it so the app under it gets no click. Sondine's processes are left out of the film, so the
/// ink never shows in it; the keyframes draw it again from the strokes.
@MainActor
final class InkOverlay {
    private let panel: NSPanel
    private let view: InkView
    private(set) var display: CGRect

    /// `display`: the filmed display, in global top-left points.
    /// `shareable` lets screenshots show it (the lab's checks); otherwise it is kept out of
    /// every capture, as Hex keeps its ink out (`show_overlays_in_recordings` off).
    init(display: CGRect, shareable: Bool = false) {
        self.display = display
        view = InkView(frame: NSRect(origin: .zero, size: display.size))
        panel = NSPanel(contentRect: cocoaFrame(display), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.level = NSWindow.Level(rawValue: NSWindow.Level.popUpMenu.rawValue + 1)
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.ignoresMouseEvents = true
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        panel.sharingType = shareable ? .readOnly : .none
        panel.contentView = view
    }

    func show() { panel.orderFrontRegardless() }

    func hide() { panel.orderOut(nil) }

    /// While drawing, the overlay takes the pointer (Hex's `OverlayInput::All`), with Hex's pen
    /// cursor; otherwise every click goes through to the app.
    func setTakesPointer(_ takes: Bool) {
        panel.ignoresMouseEvents = !takes
        // Taking the pointer, the ink drops under the island (status bar + 1), so the island's
        // pen and ✕ stay clickable, as Hex drops its ink under its capsule (`ink.rs`). Above
        // open menus otherwise.
        panel.level = takes ? .statusBar : NSWindow.Level(rawValue: NSWindow.Level.popUpMenu.rawValue + 1)
        if takes { NSCursor.crosshair.set() } else { NSCursor.arrow.set() }
    }

    func draw(_ scene: InkScene) {
        view.scene = scene
        view.needsDisplay = true
    }
}

/// Global top-left points to Cocoa's bottom-left screen coordinates.
func cocoaFrame(_ rect: CGRect) -> NSRect {
    let primary = CGDisplayBounds(CGMainDisplayID()).height
    return NSRect(x: rect.minX, y: primary - rect.maxY, width: rect.width, height: rect.height)
}

final class InkView: NSView {
    var scene = InkScene()
    override var isFlipped: Bool { true }

    /// Hex's ink red: content drawn on the screen, like a pen's, the same in either appearance.
    static let red = NSColor(srgbRed: 1, green: 0x3B / 255.0, blue: 0x30 / 255.0, alpha: 1)

    override func draw(_ dirtyRect: NSRect) {
        guard let context = NSGraphicsContext.current?.cgContext else { return }
        context.clear(bounds)
        if scene.glow > 0 {
            context.saveGState()
            context.setStrokeColor(InkView.red.withAlphaComponent(CGFloat(0.45 * scene.glow)).cgColor)
            context.setShadow(offset: .zero, blur: 14, color: InkView.red.withAlphaComponent(CGFloat(0.45 * scene.glow)).cgColor)
            context.setLineWidth(20)
            context.stroke(bounds)
            context.restoreGState()
        }
        context.setLineCap(.round)
        context.setLineJoin(.round)
        for (points, alpha) in scene.strokes {
            let smooth = smoothInkPoints(points)
            // Each stroke fades as one, so its overlapping segments don't darken.
            context.saveGState()
            context.setAlpha(CGFloat(alpha))
            context.beginTransparencyLayer(auxiliaryInfo: nil)
            context.setStrokeColor(InkView.red.cgColor)
            context.setFillColor(InkView.red.cgColor)
            if smooth.count == 1 {
                let (p, pressure) = smooth[0]
                let r = CGFloat(inkWidth(pressure: pressure)) / 2
                context.fillEllipse(in: CGRect(x: CGFloat(p.x) - r, y: CGFloat(p.y) - r, width: 2 * r, height: 2 * r))
            }
            for i in smooth.indices.dropLast() {
                let (a, pa) = smooth[i]
                let (b, pb) = smooth[i + 1]
                context.setLineWidth(CGFloat((inkWidth(pressure: pa) + inkWidth(pressure: pb)) * 0.5))
                context.move(to: CGPoint(x: CGFloat(a.x), y: CGFloat(a.y)))
                context.addLine(to: CGPoint(x: CGFloat(b.x), y: CGFloat(b.y)))
                context.strokePath()
            }
            context.endTransparencyLayer()
            context.restoreGState()
        }
        if let tip = scene.tip {
            context.setFillColor(InkView.red.cgColor)
            context.fillEllipse(in: CGRect(x: CGFloat(tip.x) - 2, y: CGFloat(tip.y) - 2, width: 4, height: 4))
        }
    }
}
