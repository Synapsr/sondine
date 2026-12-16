import AppKit
import SondineAnnotate

/// The lab's gesture, scripted (ADR 065), as `lab-demo` plays it and `serve --demo` in the
/// development app's fake call: ⌃⌥⌘A tapped, a circle and an arrow drawn with ⇧ alone, a click,
/// a stroke held with the key, ⌃⌥⌘A again. Each step is a time from `startUptime` and what it
/// does; the key and pointer events go through the session as the monitors' would. `shot` saves a
/// screenshot while the ink shows.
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
    /// The key at the time the script means it, however late the main thread plays the step.
    func key(_ delay: Double, pressed: Bool) {
        t += delay
        let at = startUptime + t
        steps.append((t, { session.simulate(key: .annotate, pressed: pressed, atUptime: at) }))
    }
    let shift = Modifiers(shift: true)
    key(0, pressed: true)
    key(0.08, pressed: false)
    // A circle with ⇧ alone, 0.6 s.
    step(1.0) {}
    for i in 0 ... 48 {
        let a = 2 * Double.pi * Double(i) / 46
        let (x, y) = at(0.35 + 0.08 * cos(a), 0.4 + 0.08 * sin(a) * display.width / display.height)
        step(0.012) { session.simulate(pointer: .moved(x: x, y: y, modifiers: shift)) }
    }
    step(0.02) { let (x, y) = at(0.43, 0.4); session.simulate(pointer: .moved(x: x, y: y, modifiers: Modifiers())) }
    // An arrow in one stroke: a shaft, then two barbs.
    step(1.5) {}
    let corners: [(Double, Double)] = [(0.5, 0.65), (0.7, 0.5), (0.675, 0.505), (0.7, 0.5), (0.69, 0.525)]
    for k in 0 ..< corners.count - 1 {
        let (a, b) = (corners[k], corners[k + 1])
        for j in 0 ..< 20 {
            let f = Double(j) / 20
            let (x, y) = at(a.0 + (b.0 - a.0) * f, a.1 + (b.1 - a.1) * f)
            step(0.01) { session.simulate(pointer: .moved(x: x, y: y, modifiers: shift)) }
        }
    }
    step(0.01) { let (x, y) = at(0.69, 0.525); session.simulate(pointer: .moved(x: x, y: y, modifiers: shift)) }
    if let shot {
        step(0.05) {
            let task = Process()
            task.executableURL = URL(filePath: "/usr/sbin/screencapture")
            task.arguments = ["-x", "-D", "1", shot.path(percentEncoded: false)]
            try? task.run()
            task.waitUntilExit()
        }
    }
    step(0.05) { let (x, y) = at(0.69, 0.525); session.simulate(pointer: .moved(x: x, y: y, modifiers: Modifiers())) }
    // A click on the page.
    step(0.8) { let (x, y) = at(0.2, 0.2); session.simulate(pointer: .button(down: true, right: false, x: x, y: y, modifiers: Modifiers())) }
    step(0.05) { let (x, y) = at(0.2, 0.2); session.simulate(pointer: .button(down: false, right: false, x: x, y: y, modifiers: Modifiers())) }
    // The key held: an underline drawn with no click and no ⇧.
    key(0.8, pressed: true)
    step(0.35) {}
    for j in 0 ... 30 {
        let (x, y) = at(0.25 + 0.3 * Double(j) / 30, 0.8)
        step(0.01) { session.simulate(pointer: .moved(x: x, y: y, modifiers: Modifiers(command: true, control: true, option: true))) }
    }
    key(0.05, pressed: false)
    // The end.
    key(1.0, pressed: true)
    key(0.08, pressed: false)
    return steps
}
