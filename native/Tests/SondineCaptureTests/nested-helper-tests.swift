import Testing
@testable import SondineCapture

/// An app that runs from outside `/Applications`, where App Sandbox lets the helper read no bundle:
/// Discord since its December 2026 updater (`/Applications/Discord.app` is only a launcher, the
/// app runs from `~/Library/Application Support/discord/app-…/Discord.app`), an Electron
/// dictation app in `~/Applications`. Its helper processes take the app's identity, so an
/// exclusion, a call or a dictation app is the app's from the first process on.
@Suite(.serialized)
struct NestedHelperTests {
    private static let mic = "BuiltInMicrophoneDevice"
    private static let speakers = "BuiltInSpeakerDevice"
    private static let discord = AppBundle(bundleId: "com.hnc.Discord", name: "Discord")

    private static let discordFolder = "/Users/someone/Library/Application Support/discord/app-0.0.429/Discord.app"
    static let main: Int32 = 30_100
    static let renderer: Int32 = 30_101
    static let audioService: Int32 = 30_102

    /// Discord as `ps` shows it: the main process under launchd, its helpers under it. No bundle
    /// is readable (`app: nil`), as under App Sandbox.
    static func discordRows(folder: String = discordFolder) -> [Int32: FixtureIntrospection.Row] {
        [
            main: .init(responsible: main, parent: 1, path: "\(folder)/Contents/MacOS/Discord", name: "Discord"),
            renderer: .init(
                responsible: main, parent: main,
                path: "\(folder)/Contents/Frameworks/Discord Helper (Renderer).app/Contents/MacOS/Discord Helper (Renderer)",
                name: "Discord Helper (Renderer)"
            ),
            audioService: .init(
                responsible: main, parent: main, path: "\(folder)/Contents/Frameworks/Discord Helper.app/Contents/MacOS/Discord Helper",
                name: "Discord Helper"
            ),
        ]
    }

    /// The launcher left in `/Applications`, readable.
    static let launcher = FixtureIntrospection(rows: discordRows(), installed: ["Discord": discord])
    /// No launcher: only the helper ids' suffixes say whose they are.
    static let noLauncher = FixtureIntrospection(rows: discordRows())

    // MARK: Resolution

    @Test(arguments: [(renderer, "com.hnc.Discord.helper.Renderer"), (audioService, "com.hnc.Discord.helper")])
    func aHelperOfAnUnreadableAppIsTheInstalledAppItsIdStartsWith(pid: Int32, halBundleId: String) {
        for introspection in [Self.launcher, Self.noLauncher] {
            let resolution = ProcessResolver(introspection: introspection).resolve(pid: pid, halBundleID: halBundleId)
            #expect(resolution.app == Self.discord)
            #expect(resolution.evidence == .halBundleId)
            #expect(resolution.confidence == .medium)
        }
        // The main executable keeps its own id.
        let main = ProcessResolver(introspection: Self.launcher).resolve(pid: Self.main, halBundleID: "com.hnc.Discord")
        #expect(main.app == Self.discord)
    }

    @Test func anInstalledAppIsTakenOnlyWhenItsIdIsAStrictPrefixOfTheHelpersAtADot() {
        // Same folder name, another vendor: not Discord's launcher. The suffix still says the app.
        let other = FixtureIntrospection(rows: Self.discordRows(), installed: ["Discord": AppBundle(bundleId: "com.example.Discord", name: "Not Discord")])
        #expect(ProcessResolver(introspection: other).resolve(pid: Self.renderer, halBundleID: "com.hnc.Discord.helper.Renderer").app == Self.discord)
        // `com.hnc.Disc` is a prefix of the text, not of the id.
        let partial = FixtureIntrospection(rows: Self.discordRows(), installed: ["Discord": AppBundle(bundleId: "com.hnc.Disc", name: "Disc")])
        #expect(ProcessResolver(introspection: partial).resolve(pid: Self.renderer, halBundleID: "com.hnc.Discord.helper.Renderer").app == Self.discord)
        // An id without a helper suffix and no installed app: the rule of a main executable, as before.
        let resolution = ProcessResolver(introspection: other).resolve(pid: Self.renderer, halBundleID: "com.hnc.Discord.something")
        #expect(resolution.app == AppBundle(bundleId: "com.hnc.Discord.something", name: "Discord Helper (Renderer)"))
    }

    @Test func nothingIsGuessedBeyondANestedHelper() {
        // A helper suffix on an app that is not inside another: its own id, as before.
        let alone = FixtureIntrospection(rows: [
            4_300: .init(responsible: 4_300, parent: 1, path: "/Users/someone/Applications/Foo Helper.app/Contents/MacOS/Foo Helper"),
        ])
        #expect(ProcessResolver(introspection: alone).resolve(pid: 4_300, halBundleID: "com.example.foo.helper").app
            == AppBundle(bundleId: "com.example.foo.helper", name: "Foo Helper"))
        // A suffix that is no Chromium helper's: kept.
        let electron = FixtureIntrospection(rows: [
            4_301: .init(responsible: 4_301, parent: 1, path: "/Users/someone/Applications/Sand.app/Contents/Frameworks/Sand Helper.app/Contents/MacOS/Sand Helper"),
        ])
        #expect(ProcessResolver(introspection: electron).resolve(pid: 4_301, halBundleID: "com.example.sand.electron-helper").app?.bundleId
            == "com.example.sand.electron-helper")
        // `.helper` alone is no app.
        #expect(ProcessResolver(introspection: electron).resolve(pid: 4_301, halBundleID: "helper").app?.bundleId == "helper")
    }

    @Test func aChromiumHelperInsideItsFrameworkIsTheOuterApp() {
        let folder = "/Users/someone/.cache/browsers/chrome/Google Chrome for Testing.app"
        let rows: [Int32: FixtureIntrospection.Row] = [
            4_400: .init(
                responsible: 4_401, parent: 4_401,
                path: "\(folder)/Contents/Frameworks/Google Chrome for Testing Framework.framework/Versions/131.0/Helpers/Google Chrome for Testing Helper (Renderer).app/Contents/MacOS/Google Chrome for Testing Helper (Renderer)"
            ),
            4_401: .init(responsible: 4_401, parent: 1, path: "\(folder)/Contents/MacOS/Google Chrome for Testing"),
        ]
        let resolution = ProcessResolver(introspection: FixtureIntrospection(rows: rows)).resolve(pid: 4_400, halBundleID: "com.google.chrome.for.testing.helper.renderer")
        #expect(resolution.app == AppBundle(bundleId: "com.google.chrome.for.testing", name: "Google Chrome for Testing"))
    }

    // MARK: What the engine does with it

    @Test(arguments: [Self.launcher, Self.noLauncher])
    func excludingDiscordLeavesOutEveryOneOfItsProcessesFromTheFirstSecond(introspection: FixtureIntrospection) throws {
        let harness = try EngineHarness(introspection: introspection)
        var config = CaptureConfig()
        config.excludedBundleIds = ["com.hnc.Discord"]
        harness.start(config)
        let renderer = harness.hal.addProcess(pid: Self.renderer, bundleID: "com.hnc.Discord.helper.Renderer")
        let service = harness.hal.addProcess(pid: Self.audioService, bundleID: "com.hnc.Discord.helper")
        harness.settle()
        #expect(harness.engine.state.systemExcludedObjects.contains(renderer))
        #expect(harness.engine.state.systemExcludedObjects.contains(service))
        let tap = try #require(harness.hal.taps.first)
        guard case .globalExcluding(let excluded) = tap.description.scope else {
            Issue.record("system:other must be a global tap")
            return
        }
        #expect(excluded.contains(renderer) && excluded.contains(service))

        // Its call holds the microphone, as any excluded app's, and is never reported.
        harness.hal.setProcessIO(renderer, input: true, output: false, inputDevices: [Self.mic])
        harness.hal.setProcessIO(service, input: false, output: true, outputDevices: [Self.speakers])
        harness.settle()
        #expect(harness.engine.state.heldMicrophone)
        #expect(harness.recorder.holds.last?.holds.first?.bundleId == "com.hnc.Discord")
        #expect(harness.recorder.calls.isEmpty)
        #expect(!harness.recorder.trackOpens.contains { $0.trackKey.hasPrefix("app:com.hnc.Discord") })
        harness.engine.stop()
    }

    @Test func anExclusionSetOnAHelpersOldIdStillLeavesOutTheWholeApp() throws {
        let harness = try EngineHarness(introspection: Self.launcher)
        var config = CaptureConfig()
        config.excludedBundleIds = ["com.hnc.Discord.helper.Renderer"]
        harness.start(config)
        let renderer = harness.hal.addProcess(pid: Self.renderer, bundleID: "com.hnc.Discord.helper.Renderer")
        let service = harness.hal.addProcess(pid: Self.audioService, bundleID: "com.hnc.Discord.helper")
        harness.settle()
        #expect(harness.engine.state.systemExcludedObjects.contains(renderer))
        #expect(harness.engine.state.systemExcludedObjects.contains(service))
        harness.hal.setProcessIO(renderer, input: true, output: false, inputDevices: [Self.mic])
        harness.settle()
        // The hold names the id the user set, so core finds its zone.
        #expect(harness.recorder.holds.last?.holds.first?.bundleId == "com.hnc.Discord.helper.Renderer")
        harness.engine.stop()
    }

    @Test func aDiscordCallStartsWithItsMicrophoneWhateverProcessPlaysTheOtherSide() throws {
        let harness = try EngineHarness(introspection: Self.launcher)
        var config = CaptureConfig()
        config.systemAudio.appTaps.enabled = true
        harness.start(config)
        let renderer = harness.hal.addProcess(pid: Self.renderer, bundleID: "com.hnc.Discord.helper.Renderer")
        let service = harness.hal.addProcess(pid: Self.audioService, bundleID: "com.hnc.Discord.helper")
        harness.settle()

        // The renderer opens the microphone; nothing plays yet: a call app's call on its input.
        harness.hal.setProcessIO(renderer, input: true, output: false, inputDevices: [Self.mic])
        harness.settle()
        let started = try #require(harness.recorder.calls.last)
        #expect(started.state == .active && started.bundleId == "com.hnc.Discord" && started.via == .callApp)

        // The audio service plays the far side: the same call, on Discord's own track.
        harness.hal.setProcessIO(service, input: false, output: true, outputDevices: [Self.speakers])
        harness.settle()
        #expect(harness.recorder.calls.count == 1)
        #expect(harness.engine.state.appTracks.map(\.bundleId) == ["com.hnc.Discord"])

        harness.hal.setProcessIO(renderer, input: false, output: false)
        harness.settle()
        #expect(harness.recorder.calls.last?.state == .ended && harness.recorder.calls.last?.callId == started.callId)
        harness.engine.stop()
    }

    @Test func aDictationAppOutsideApplicationsListensAndIsNeverACall() throws {
        let folder = "/Users/someone/Applications/Wispr Flow.app"
        let rows: [Int32: FixtureIntrospection.Row] = [
            4_500: .init(responsible: 4_500, parent: 1, path: "\(folder)/Contents/MacOS/Wispr Flow"),
            4_501: .init(responsible: 4_500, parent: 4_500, path: "\(folder)/Contents/Frameworks/Wispr Flow Helper (Renderer).app/Contents/MacOS/Wispr Flow Helper (Renderer)"),
            4_502: .init(responsible: 4_500, parent: 4_500, path: "\(folder)/Contents/Frameworks/Wispr Flow Helper.app/Contents/MacOS/Wispr Flow Helper"),
        ]
        let harness = try EngineHarness(introspection: FixtureIntrospection(rows: rows))
        var config = CaptureConfig()
        config.dictationBundleIds = ["com.electron.wispr-flow"]
        harness.start(config)
        let renderer = harness.hal.addProcess(pid: 4_501, bundleID: "com.electron.wispr-flow.helper.Renderer")
        let service = harness.hal.addProcess(pid: 4_502, bundleID: "com.electron.wispr-flow.helper")
        harness.settle()
        // A start sound while it listens: a dictation, not a call.
        harness.hal.setProcessIO(renderer, input: true, output: false, inputDevices: [Self.mic])
        harness.hal.setProcessIO(service, input: false, output: true, outputDevices: [Self.speakers])
        harness.settle()
        #expect(harness.recorder.calls.isEmpty)
        let listens = harness.recorder.all.compactMap { event -> ListenEvent? in if case .listen(let listen) = event { listen } else { nil } }
        #expect(listens.last?.bundleId == "com.electron.wispr-flow" && listens.last?.state == .active)
        harness.engine.stop()
    }
}
