import Foundation
import SondineKit
import Testing
@testable import SondineCapture

/// A call on a microphone that is not the Mac's, heard in earphones (Lily, 2026-12-02): one
/// call, the microphone on the call's USB microphone, the far side on the app's own track. Not
/// the official Discord app, the call was taken for an app that listens: her voice and the far
/// side were two episodes.
@Suite struct ExternalMicCallTests {
    static let usbMic = "AppleUSBAudioEngine:Blue:Yeti:1"
    static let earphones = "AirPods-Output"

    static func calls(_ harness: EngineHarness) -> [CallEvent] {
        harness.recorder.all.compactMap { event -> CallEvent? in if case .call(let call) = event { call } else { nil } }
    }

    static func listens(_ harness: EngineHarness) -> [ListenEvent] {
        harness.recorder.all.compactMap { event -> ListenEvent? in if case .listen(let listen) = event { listen } else { nil } }
    }

    /// `app` reads the USB microphone and plays in the earphones (`output`), which macOS made the
    /// default input and output.
    static func scene(_ app: AppBundle, output: Bool = true, dictation: [String] = []) throws -> EngineHarness {
        let hal = FakeAudioHardware.macBook()
        hal.addDevice(uid: usbMic, name: "Yeti Stereo Microphone", transport: "usb ", input: 2, output: 2)
        hal.addDevice(uid: earphones, name: "AirPods", transport: "blue", input: 1, output: 2)
        hal.setDefault(.output, uid: earphones)
        hal.setDefault(.input, uid: earphones)
        let harness = try EngineHarness(hal: hal, introspection: FixtureIntrospection(rows: [7_001: .init(app: app)]))
        var config = CaptureConfig()
        config.systemAudio.appTaps.enabled = true
        config.dictationBundleIds = dictation
        harness.start(config)
        let process = hal.addProcess(pid: 7_001, bundleID: app.bundleId)
        harness.settle()
        hal.setProcessIO(process, input: true, output: output, inputDevices: [usbMic], outputDevices: output ? [earphones] : [])
        harness.settle()
        return harness
    }

    @Test(arguments: [
        AppBundle(bundleId: "com.hnc.Discord", name: "Discord"),
        AppBundle(bundleId: "com.hnc.DiscordPTB", name: "Discord PTB"),
        AppBundle(bundleId: "dev.vencord.vesktop", name: "Vesktop"),
        AppBundle(bundleId: "org.whispersystems.signal-desktop", name: "Signal"),
        AppBundle(bundleId: "app.zen-browser.zen", name: "Zen"),
        AppBundle(bundleId: "com.example.unknown-browser", name: "Some Browser"),
    ])
    func aCallOnAUSBMicrophoneInEarphonesIsOneCall(app: AppBundle) throws {
        let harness = try Self.scene(app)
        let call = try #require(Self.calls(harness).last)
        #expect(call.state == .active && call.bundleId == app.bundleId && call.inputDeviceUid == Self.usbMic)
        #expect(Self.listens(harness).isEmpty)
        // The microphone follows the call to the USB microphone; the far side has its track.
        #expect(harness.engine.state.microphoneUid == Self.usbMic)
        #expect(harness.engine.state.appTracks.map(\.bundleId) == [app.bundleId])
    }

    @Test func discordsOwnBuildsAreCallsBeforeTheyPlay() throws {
        for bundleId in ["com.hnc.Discord", "com.hnc.DiscordPTB", "com.hnc.DiscordCanary", "dev.vencord.vesktop"] {
            let harness = try Self.scene(AppBundle(bundleId: bundleId, name: "Discord"), output: false)
            #expect(Self.calls(harness).last?.bundleId == bundleId)
        }
    }

    @Test func anAppThatOnlyListensIsNoCall() throws {
        // Recording a voice message, a page dictating: nothing plays.
        for bundleId in ["org.whispersystems.signal-desktop", "app.zen-browser.zen"] {
            let harness = try Self.scene(AppBundle(bundleId: bundleId, name: nil), output: false)
            #expect(Self.calls(harness).isEmpty)
            #expect(Self.listens(harness).map(\.bundleId) == [bundleId])
        }
    }

    @Test(arguments: [
        (AppBundle(bundleId: "com.superduper.superwhisper", name: "superwhisper"), true),
        // An app of the call list the user counts as dictation, playing or not.
        (AppBundle(bundleId: "dev.vencord.vesktop", name: "Vesktop"), true),
        (AppBundle(bundleId: "com.hnc.DiscordPTB", name: "Discord PTB"), false),
    ])
    func aDictationAppIsNoCall(app: AppBundle, output: Bool) throws {
        let harness = try Self.scene(app, output: output, dictation: [app.bundleId])
        #expect(Self.calls(harness).isEmpty)
        #expect(Self.listens(harness).map(\.bundleId) == [app.bundleId])
        #expect(harness.engine.state.microphoneUid != Self.usbMic)
    }

    @Test(arguments: [
        AppBundle(bundleId: "com.example.talker", name: "Talker"),
        AppBundle(bundleId: "dev.vencord.vesktop", name: "Vesktop"),
    ])
    func anAppCountedAsDictationDuringACallStopsBeingOne(app: AppBundle) throws {
        let harness = try Self.scene(app)
        let call = try #require(Self.calls(harness).last)
        #expect(call.state == .active)
        var config = CaptureConfig()
        config.systemAudio.appTaps.enabled = true
        config.dictationBundleIds = [app.bundleId]
        harness.send(.config(id: "c2", config))
        #expect(Self.calls(harness).last?.state == .ended && Self.calls(harness).last?.callId == call.callId)
        #expect(Self.listens(harness).last?.state == .active && Self.listens(harness).last?.bundleId == app.bundleId)
    }

    @Test func aBrowserCountedAsDictationStaysAWebCallWhileItPlays() throws {
        let app = AppBundle(bundleId: "com.google.Chrome", name: "Google Chrome")
        let harness = try Self.scene(app, dictation: [app.bundleId])
        #expect(Self.calls(harness).last?.via == .browser)
    }

    /// Lily's own case: Discord's own app on the Yeti, earphones, and Parler (a dictation app)
    /// listening before the call, or taking the microphone during it. The helper says one
    /// Discord call and Parler's listening apart; which speech is a dictation is core's
    /// grouping (grouping/7).
    @Test(arguments: [true, false])
    func discordWithParlerListeningIsOneCallAndOneListener(parlerFirst: Bool) throws {
        let hal = FakeAudioHardware.macBook()
        hal.addDevice(uid: Self.usbMic, name: "Yeti Nano", transport: "usb ", input: 2, output: 2)
        hal.addDevice(uid: Self.earphones, name: "AirPods", transport: "blue", input: 1, output: 2)
        hal.setDefault(.output, uid: Self.earphones)
        hal.setDefault(.input, uid: Self.earphones)
        let discordApp = AppBundle(bundleId: "com.hnc.Discord", name: "Discord")
        let parlerApp = AppBundle(bundleId: "app.synapsr.parler", name: "Parler")
        let harness = try EngineHarness(hal: hal, introspection: FixtureIntrospection(rows: [7_001: .init(app: discordApp), 7_002: .init(app: parlerApp)]))
        var config = CaptureConfig()
        config.systemAudio.appTaps.enabled = true
        config.dictationBundleIds = ["app.synapsr.parler"]
        harness.start(config)
        let discord = hal.addProcess(pid: 7_001, bundleID: discordApp.bundleId)
        let parler = hal.addProcess(pid: 7_002, bundleID: parlerApp.bundleId)
        harness.settle()
        let listenParler = { hal.setProcessIO(parler, input: true, output: false, inputDevices: [Self.earphones]); harness.settle() }
        if parlerFirst { listenParler() }
        hal.setProcessIO(discord, input: true, output: true, inputDevices: [Self.usbMic], outputDevices: [Self.earphones])
        harness.settle()
        if !parlerFirst { listenParler() }
        #expect(Self.calls(harness).map(\.bundleId) == ["com.hnc.Discord"])
        #expect(Self.listens(harness).map(\.bundleId) == ["app.synapsr.parler"])
        #expect(harness.engine.state.microphoneUid == Self.usbMic)
        #expect(harness.engine.state.appTracks.map(\.bundleId) == ["com.hnc.Discord"])
    }

    @Test func theConfigCarriesTheDictationApps() throws {
        var config = CaptureConfig()
        config.dictationBundleIds = ["anomaly.hex"]
        let line = try JSONSerialization.data(withJSONObject: ControlMessage.config(id: "c", config).jsonObject)
        guard case .success(.config(_, let decoded)) = ControlMessage.decode(line: line) else {
            Issue.record("not a config")
            return
        }
        #expect(decoded.dictationBundleIds == ["anomaly.hex"])
    }
}
