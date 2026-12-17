import CoreGraphics

/// Where the dictation's capsule hangs (ADR 056), in AppKit's global
/// coordinates (origin at the bottom left): at the top centre of the screen,
/// just under the notch where there is one, or under the menu bar; under the
/// call's island when it shows on that screen (ADR 036), so the two never
/// overlap.
public enum CapsulePlacement {
    /// Between the capsule and what it hangs from.
    public static let gap: CGFloat = 6

    /// The frame of a window of `size` whose top centre holds the capsule.
    /// - Parameters:
    ///   - screen: the screen's frame.
    ///   - visibleTop: the top of its visible frame (under the menu bar).
    ///   - notch: the band the camera housing hides, if any.
    ///   - island: the call island's window on this screen, if it shows.
    public static func frame(size: CGSize, screen: CGRect, visibleTop: CGFloat, notch: CGRect?, island: CGRect?) -> CGRect {
        var top = min(visibleTop, screen.maxY)
        if let notch { top = min(top, notch.minY) }
        if let island, island.intersects(screen) { top = min(top, island.minY) }
        let x = (notch?.midX ?? screen.midX) - size.width / 2
        let clampedX = min(max(x, screen.minX), screen.maxX - size.width)
        return CGRect(x: clampedX, y: top - gap - size.height, width: size.width, height: size.height)
    }
}
