import AppKit
import QuartzCore
import SondineDictation
import SondineNotch

/// Above the menu bar's items, like the call's island; never key, never
/// activated, and the pointer goes through it.
final class CapsulePanel: NSPanel {
    init(size: CGSize) {
        super.init(
            contentRect: CGRect(origin: .zero, size: size),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: true
        )
        level = NSWindow.Level(rawValue: NSWindow.Level.statusBar.rawValue + 1)
        collectionBehavior = [
            .canJoinAllSpaces, .canJoinAllApplications, .stationary, .ignoresCycle,
            .fullScreenAuxiliary, .fullScreenDisallowsTiling,
        ]
        ignoresMouseEvents = true
        hidesOnDeactivate = false
        becomesKeyOnlyIfNeeded = true
        isOpaque = false
        backgroundColor = .clear
        hasShadow = false
        isMovable = false
        isRestorable = false
        animationBehavior = .none
        // The words said so far never show in a screen share or a recording (ADR 029).
        sharingType = .none
    }

    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    /// AppKit moves windows out of the menu bar; this one may sit under the notch.
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
}

/// The dictation's capsule (ADR 056), drawn after Hex's: a small dark
/// capsule at the top centre of the screen in use. Recording: a dot whose
/// size follows the level, and the text so far on one line (its end); ⎋
/// held fills it from the left, cancelled once full.
/// Transcribing: three dots; cleaning (ADR 064): a word, then the dots. A word for 1.2 s. Then it shrinks away; with
/// Reduce Motion it only fades. The window is as large as the capsule ever
/// is and transparent around it; the capsule moves inside it, in Core
/// Animation layers. Nothing runs while it is hidden.
@MainActor
final class Indicator {
    private enum Content: Equatable {
        case recording(level: Double, text: String?)
        /// The three dots; `label` before them while the text is cleaned (« Nettoyage »).
        case transcribing(label: String?)
        case flash(label: String, tone: FlashTone)

        var waits: Bool {
            if case .transcribing = self { true } else { false }
        }
    }

    private static let canvas = CGSize(width: 440, height: 48)
    private static let height: CGFloat = 30
    private static let padding: CGFloat = 11
    private static let dotBox: CGFloat = 14
    private static let spacing: CGFloat = 8
    private static let textMax: CGFloat = 340
    private static let flashTime: TimeInterval = 1.2
    private static let font = NSFont.systemFont(ofSize: 12.5, weight: .medium)
    private static let recordingColor = CGColor(srgbRed: 1, green: 0.27, blue: 0.23, alpha: 1)
    private static let infoColor = CGColor(srgbRed: 0.19, green: 0.82, blue: 0.35, alpha: 1)
    private static let errorColor = CGColor(srgbRed: 1, green: 0.62, blue: 0.04, alpha: 1)
    private static let island = ["Sondine Notch", "sondine-notch"]

    private let panel = CapsulePanel(size: canvas)
    private let capsule = CALayer()
    private let dot = CALayer()
    private let text = CATextLayer()
    private let dots = (0..<3).map { _ in CALayer() }
    /// ⎋ held: the capsule fills from its left, and is cancelled once full.
    private let holdClip = CALayer()
    private let holdFill = CALayer()
    private var content: Content?
    private var shown = false
    /// Counts the changes, so a flash's end or a finished fade that a newer change replaced does nothing.
    private var generation = 0

    init() {
        let root = NSView(frame: CGRect(origin: .zero, size: Self.canvas))
        root.wantsLayer = true
        panel.contentView = root
        capsule.backgroundColor = CGColor(gray: 0.07, alpha: 0.94)
        capsule.borderColor = CGColor(gray: 1, alpha: 0.12)
        capsule.borderWidth = 0.5
        capsule.cornerRadius = Self.height / 2
        capsule.cornerCurve = .continuous
        capsule.shadowColor = CGColor(gray: 0, alpha: 1)
        capsule.shadowOpacity = 0.25
        capsule.shadowRadius = 6
        capsule.shadowOffset = CGSize(width: 0, height: -2)
        capsule.masksToBounds = false
        capsule.opacity = 0
        root.layer?.addSublayer(capsule)
        holdClip.masksToBounds = true
        holdClip.cornerRadius = Self.height / 2
        holdClip.cornerCurve = .continuous
        holdFill.backgroundColor = CGColor(gray: 1, alpha: 0.2)
        holdFill.anchorPoint = CGPoint(x: 0, y: 0.5)
        holdFill.transform = CATransform3DMakeScale(0, 1, 1)
        holdClip.addSublayer(holdFill)
        capsule.addSublayer(holdClip)
        dot.cornerRadius = 4
        capsule.addSublayer(dot)
        text.font = Self.font
        text.fontSize = Self.font.pointSize
        text.foregroundColor = CGColor(gray: 1, alpha: 0.92)
        text.truncationMode = .start
        text.isWrapped = false
        text.alignmentMode = .left
        // The text changes in place, never by a fade: the level moves ten times a
        // second, and an implicit fade on each change kept the words from showing.
        text.actions = ["contents": NSNull(), "string": NSNull(), "bounds": NSNull(), "position": NSNull()]
        capsule.addSublayer(text)
        for small in dots {
            small.backgroundColor = CGColor(gray: 1, alpha: 0.85)
            small.cornerRadius = 2.5
            capsule.addSublayer(small)
        }
    }

    func record(level: Double = 0, text: String? = nil) {
        show(.recording(level: level, text: text))
    }

    /// ⎋ went down while recording: the capsule fills in `duration`, at an even pace.
    func holdEscape(for duration: TimeInterval) {
        holdFill.removeAnimation(forKey: "hold")
        let fill = CABasicAnimation(keyPath: "transform.scale.x")
        fill.fromValue = 0
        fill.toValue = 1
        fill.duration = duration
        fill.timingFunction = CAMediaTimingFunction(name: .linear)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        holdFill.transform = CATransform3DIdentity
        CATransaction.commit()
        holdFill.add(fill, forKey: "hold")
    }

    /// ⎋ let go before the end, or the recording ended: the fill empties.
    func releaseEscape() {
        guard holdFill.animation(forKey: "hold") != nil || holdFill.transform.m11 != 0 else { return }
        let now = holdFill.presentation()?.transform.m11 ?? 0
        holdFill.removeAnimation(forKey: "hold")
        // From where it was shown, back to empty.
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        holdFill.transform = CATransform3DMakeScale(now, 1, 1)
        CATransaction.commit()
        CATransaction.begin()
        CATransaction.setAnimationDuration(0.15)
        CATransaction.setAnimationTimingFunction(CAMediaTimingFunction(name: .easeOut))
        holdFill.transform = CATransform3DMakeScale(0, 1, 1)
        CATransaction.commit()
    }

    func transcribe(label: String? = nil) {
        show(.transcribing(label: label))
    }

    func flash(_ label: String, tone: FlashTone) {
        show(.flash(label: label, tone: tone))
        let flashed = generation
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.flashTime) { [weak self] in
            MainActor.assumeIsolated {
                guard let self, self.generation == flashed else { return }
                self.hide()
            }
        }
    }

    func hide() {
        generation += 1
        guard shown else { return }
        shown = false
        content = nil
        let hidden = generation
        CATransaction.begin()
        CATransaction.setAnimationDuration(0.16)
        CATransaction.setAnimationTimingFunction(CAMediaTimingFunction(name: .easeIn))
        CATransaction.setCompletionBlock { [weak self] in
            MainActor.assumeIsolated {
                guard let self, self.generation == hidden else { return }
                self.stopDots()
                self.panel.orderOut(nil)
            }
        }
        capsule.opacity = 0
        if !Self.reduceMotion { capsule.transform = CATransform3DMakeScale(0.6, 0.6, 1) }
        CATransaction.commit()
    }

    private static var reduceMotion: Bool {
        NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    }

    private func show(_ next: Content) {
        generation += 1
        let appearing = !shown
        if appearing {
            place()
            shown = true
            panel.orderFrontRegardless()
        }
        guard next != content || appearing else { return }
        let previous = content
        content = next
        if appearing {
            // From where it grows (or fades in), with no animation.
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            layout(next)
            capsule.transform = Self.reduceMotion ? CATransform3DIdentity : CATransform3DMakeScale(0.6, 0.6, 1)
            capsule.opacity = 0
            CATransaction.commit()
        }
        CATransaction.begin()
        let levelOnly: Bool = if case .recording = previous, case .recording = next { !appearing } else { false }
        CATransaction.setAnimationDuration(levelOnly ? 0.1 : 0.2)
        CATransaction.setAnimationTimingFunction(CAMediaTimingFunction(name: .easeOut))
        if Self.reduceMotion && !appearing { CATransaction.setDisableActions(!levelOnly) }
        layout(next)
        capsule.opacity = 1
        capsule.transform = CATransform3DIdentity
        CATransaction.commit()
    }

    /// Lays the capsule out for `content`, centred at the top of the canvas.
    private func layout(_ content: Content) {
        let scale = panel.screen?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2
        text.contentsScale = scale
        var label: String?
        var dotColor = Self.recordingColor
        var dotSize: CGFloat = 8
        var showsDot = true
        switch content {
        case let .recording(level, words):
            label = words
            dotSize = 6 + 8 * CGFloat(level.squareRoot())
        case let .transcribing(words):
            label = words
            showsDot = false
        case let .flash(words, tone):
            label = words
            dotColor = tone == .info ? Self.infoColor : Self.errorColor
        }
        let textWidth = label.map { min(ceil(($0 as NSString).size(withAttributes: [.font: Self.font]).width), Self.textMax) } ?? 0
        let dotsWidth: CGFloat = 5 * 3 + 4 * 2
        var width = Self.padding * 2
        if showsDot { width += Self.dotBox }
        if content.waits { width += dotsWidth }
        if label != nil { width += (showsDot || content.waits ? Self.spacing : 0) + textWidth + 2 }
        width = max(width, Self.height + 6)
        let frame = CGRect(
            x: (Self.canvas.width - width) / 2,
            y: Self.canvas.height - Self.height - 2,
            width: width,
            height: Self.height
        )
        // Grows from its top, where it hangs (layers count y upward here).
        capsule.anchorPoint = CGPoint(x: 0.5, y: 1)
        capsule.bounds = CGRect(origin: .zero, size: frame.size)
        capsule.position = CGPoint(x: frame.midX, y: frame.maxY)
        holdClip.frame = capsule.bounds
        holdFill.bounds = capsule.bounds
        holdFill.position = CGPoint(x: 0, y: frame.height / 2)
        var x = Self.padding
        dot.opacity = showsDot ? 1 : 0
        dot.backgroundColor = dotColor
        dot.bounds = CGRect(x: 0, y: 0, width: dotSize, height: dotSize)
        dot.cornerRadius = dotSize / 2
        dot.position = CGPoint(x: x + Self.dotBox / 2, y: Self.height / 2)
        if showsDot { x += Self.dotBox + Self.spacing }
        let lineHeight = ceil(Self.font.ascender - Self.font.descender)
        if (text.string as? String) != label { text.string = label }
        text.opacity = label == nil ? 0 : 1
        text.frame = CGRect(x: x, y: (Self.height - lineHeight) / 2, width: textWidth + 2, height: lineHeight)
        // After the word when there is one, else centred.
        let dotsStart = label != nil && content.waits ? x + textWidth + 2 + Self.spacing : (width - dotsWidth) / 2
        for (index, small) in dots.enumerated() {
            small.bounds = CGRect(x: 0, y: 0, width: 5, height: 5)
            small.position = CGPoint(x: dotsStart + 2.5 + CGFloat(index) * 9, y: Self.height / 2)
            small.opacity = content.waits ? 1 : 0
        }
        // The breathing drives the dots' opacity itself: stopped whenever they are not shown, or
        // a dictation started while the last one faded out would keep them over its words.
        if content.waits { startDots() } else { stopDots() }
    }

    /// The three dots breathe one after the other; with Reduce Motion they stay still.
    private func startDots() {
        guard !Self.reduceMotion, dots[0].animation(forKey: "breathe") == nil else { return }
        let now = CACurrentMediaTime()
        for (index, small) in dots.enumerated() {
            let breathe = CABasicAnimation(keyPath: "opacity")
            breathe.fromValue = 0.25
            breathe.toValue = 1
            breathe.duration = 0.45
            breathe.autoreverses = true
            breathe.repeatCount = .infinity
            breathe.beginTime = now + Double(index) * 0.15
            breathe.fillMode = .backwards
            small.add(breathe, forKey: "breathe")
        }
    }

    private func stopDots() {
        for small in dots { small.removeAnimation(forKey: "breathe") }
    }

    /// At the top centre of the screen with the pointer: under its notch, or
    /// its menu bar, and under the call's island when that shows there.
    private func place() {
        let mouse = NSEvent.mouseLocation
        guard let screen = NSScreen.screens.first(where: { $0.frame.contains(mouse) }) ?? NSScreen.main else { return }
        let notch = NotchGeometry(
            screenFrame: screen.frame,
            topLeftArea: screen.auxiliaryTopLeftArea,
            topRightArea: screen.auxiliaryTopRightArea,
            topInset: screen.safeAreaInsets.top
        )?.notch
        panel.setFrame(
            CapsulePlacement.frame(
                size: Self.canvas,
                screen: screen.frame,
                visibleTop: screen.visibleFrame.maxY,
                notch: notch,
                island: Self.islandFrame()
            ),
            display: false
        )
    }

    /// The call's island window, if it shows (sondine-notch, ADR 036), in
    /// AppKit's coordinates. Only its owner's name and bounds are read: no permission.
    private static func islandFrame() -> CGRect? {
        guard let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
            as? [[String: Any]],
            let primary = NSScreen.screens.first?.frame
        else { return nil }
        for window in windows {
            guard let owner = window[kCGWindowOwnerName as String] as? String, island.contains(owner),
                  let bounds = window[kCGWindowBounds as String] as? NSDictionary,
                  let rect = CGRect(dictionaryRepresentation: bounds), rect.height > 0
            else { continue }
            // Quartz counts from the top left of the main screen.
            return CGRect(x: rect.minX, y: primary.maxY - rect.maxY, width: rect.width, height: rect.height)
        }
        return nil
    }

    func close() {
        panel.orderOut(nil)
    }
}
