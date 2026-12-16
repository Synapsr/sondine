import AppKit
import SondineAnnotate

/// The lab's gesture, scripted (ADR 065), as `lab-demo` plays it and `serve --demo` in the
/// development app's fake call: ⌃⌥⌘A pressed (the capture starts), a circle and an arrow drawn
/// with the draw key alone (each held past the draw key's 250 ms first), a click, a stroke held with the key;
/// the capture then ends on its own after the quiet. Each step is a time from `startUptime` and
/// what it does; the key and pointer events go through the session as the monitors' would.
/// `shot` saves a screenshot while the ink shows.
@MainActor
func demoGesture(_ session: AnnotationSession, shot: URL?, startUptime: Double) -> [(Double, () -> Void)] {
    let display = CGDisplayBounds(displayUnderPointer())
    func at(_ x: Double, _ y: Double) -> (Double, Double) { (display.minX + x * display.width, display.minY + y * display.height) }
    var steps: [(Double, () -> Void)] = []
    var t = 0.2
    func step(_ delay: Double, _ action: @escaping () -> Void) {
        t += delay
        steps.append((t, action))
    }
    /// A pointer event at the time the script means it, however late the main thread plays it.
    func pointer(_ delay: Double, _ input: PointerInput) {
        t += delay
        let at = startUptime + t
        steps.append((t, { session.simulate(pointer: input, atUptime: at) }))
    }
    /// The key at the time the script means it, however late the main thread plays the step.
    func key(_ delay: Double, pressed: Bool) {
        t += delay
        let at = startUptime + t
        steps.append((t, { session.simulate(key: .annotate, pressed: pressed, atUptime: at) }))
    }
    let held = session.scriptedDrawKey
    /// The draw key held still at a point past the draw key's hold, before its stroke.
    func hold(_ x: Double, _ y: Double) {
        let (px, py) = at(x, y)
        for _ in 0 ..< 6 { pointer(0.06, .moved(x: px, y: py, modifiers: held)) }
    }
    key(0, pressed: true)
    key(0.08, pressed: false)
    // A circle with the draw key alone, 0.6 s.
    step(1.0) {}
    hold(0.43, 0.4)
    for i in 0 ... 48 {
        let a = 2 * Double.pi * Double(i) / 46
        let (x, y) = at(0.35 + 0.08 * cos(a), 0.4 + 0.08 * sin(a) * display.width / display.height)
        pointer(0.012, .moved(x: x, y: y, modifiers: held))
    }
    do {
        let (x, y) = at(0.43, 0.4)
        pointer(0.02, .moved(x: x, y: y, modifiers: Modifiers()))
    }
    // An arrow in one stroke: a shaft, then two barbs.
    step(1.5) {}
    let corners: [(Double, Double)] = [(0.5, 0.65), (0.7, 0.5), (0.675, 0.505), (0.7, 0.5), (0.69, 0.525)]
    hold(0.5, 0.65)
    for k in 0 ..< corners.count - 1 {
        let (a, b) = (corners[k], corners[k + 1])
        for j in 0 ..< 20 {
            let f = Double(j) / 20
            let (x, y) = at(a.0 + (b.0 - a.0) * f, a.1 + (b.1 - a.1) * f)
            pointer(0.01, .moved(x: x, y: y, modifiers: held))
        }
    }
    do {
        let (x, y) = at(0.69, 0.525)
        pointer(0.01, .moved(x: x, y: y, modifiers: held))
    }
    if let shot {
        step(0.05) {
            let task = Process()
            task.executableURL = URL(filePath: "/usr/sbin/screencapture")
            task.arguments = ["-x", "-D", "1", shot.path(percentEncoded: false)]
            try? task.run()
            task.waitUntilExit()
        }
    }
    do {
        let (x, y) = at(0.69, 0.525)
        pointer(0.05, .moved(x: x, y: y, modifiers: Modifiers()))
    }
    // A click on the page.
    do {
        let (x, y) = at(0.2, 0.2)
        pointer(0.8, .button(down: true, right: false, x: x, y: y, modifiers: Modifiers()))
    }
    do {
        let (x, y) = at(0.2, 0.2)
        pointer(0.05, .button(down: false, right: false, x: x, y: y, modifiers: Modifiers()))
    }
    // The key held: an underline drawn with no click and no draw key.
    key(0.8, pressed: true)
    step(0.35) {}
    for j in 0 ... 30 {
        let (x, y) = at(0.25 + 0.3 * Double(j) / 30, 0.8)
        pointer(0.01, .moved(x: x, y: y, modifiers: Modifiers(command: true, control: true, option: true)))
    }
    key(0.05, pressed: false)
    return steps
}

/// One trigger of `serve --demo-plan`, scripted (the end-to-end check of ADR 065's captures): the
/// key tapped (`key`), a circle drawn with the draw key alone (⌃ by default) held past its 250 ms (`stroke`), or nothing
/// (`none`: a slot the check fills itself, with a phrase heard). Steps as `demoGesture`.
@MainActor
func demoTrigger(_ session: AnnotationSession, kind: String, startUptime: Double) -> [(Double, () -> Void)] {
    let display = CGDisplayBounds(displayUnderPointer())
    func at(_ x: Double, _ y: Double) -> (Double, Double) { (display.minX + x * display.width, display.minY + y * display.height) }
    var steps: [(Double, () -> Void)] = []
    var t = 0.0
    /// A pointer event at the time the script means it, however late the main thread plays it.
    func pointer(_ delay: Double, _ input: PointerInput) {
        t += delay
        let at = startUptime + t
        steps.append((t, { session.simulate(pointer: input, atUptime: at) }))
    }
    switch kind {
    case "none":
        break
    case "key":
        let (down, up) = (startUptime, startUptime + 0.08)
        steps.append((0, { session.simulate(key: .annotate, pressed: true, atUptime: down) }))
        steps.append((0.08, { session.simulate(key: .annotate, pressed: false, atUptime: up) }))
    case "dropped":
        // The draw key held past its hold, ink flows (a capture starts), then a click with it: it was a click,
        // the capture is thrown away and its piece's number never given again.
        let held = session.scriptedDrawKey
        let (sx, sy) = at(0.4, 0.4)
        pointer(0, .moved(x: sx, y: sy, modifiers: Modifiers()))
        for i in 0 ..< 8 { pointer(0.06, .moved(x: sx + Double(i) * 6, y: sy, modifiers: held)) }
        pointer(0.05, .button(down: true, right: false, x: sx + 48, y: sy, modifiers: held))
        pointer(0.05, .button(down: false, right: false, x: sx + 48, y: sy, modifiers: held))
        pointer(0.05, .moved(x: sx + 48, y: sy, modifiers: Modifiers()))
    default:
        // `stroke`, or `shift-stroke` once ⇧ was chosen by hand: drawn with the draw key now. The
        // key is first seen up, as a press starts with it (a key just chosen waits for that).
        let held = session.scriptedDrawKey
        let (sx, sy) = at(0.6, 0.45)
        pointer(0, .moved(x: sx, y: sy, modifiers: Modifiers()))
        for _ in 0 ..< 6 { pointer(0.06, .moved(x: sx, y: sy, modifiers: held)) }
        for i in 0 ... 40 {
            let a = 2 * Double.pi * Double(i) / 38
            let (x, y) = at(0.52 + 0.08 * cos(a), 0.45 + 0.08 * sin(a) * display.width / display.height)
            pointer(0.012, .moved(x: x, y: y, modifiers: held))
        }
        pointer(0.05, .moved(x: sx, y: sy, modifiers: Modifiers()))
    }
    return steps
}
