import XCTest

/// The App Store's captures, on the demonstration's invented data
/// (`-SondineDemo`, `demo-data.swift`): `apps/ios/scripts/captures.sh` runs it
/// on a 6.9-inch iPhone, in English and in French. Skipped by `pnpm test:ios`.
final class StoreCaptures: XCTestCase {
    @MainActor
    func testStoreCaptures() throws {
        guard let language = ProcessInfo.processInfo.environment["SONDINE_CAPTURES"] else { throw XCTSkip("Run by apps/ios/scripts/captures.sh") }
        let french = language == "fr"
        let app = XCUIApplication()
        app.launchArguments = [
            "-SondineDemo", "-AppleLanguages", "(\(language))", "-AppleLocale", french ? "fr_FR" : "en_US",
        ]
        app.launch()

        // 1. The day: recordings, the one on its way, the Mac's results.
        let row = app.descendants(matching: .any)["recording-row"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        settle()
        keep(app, "1-home")

        // 2. A conversation the Mac transcribed.
        app.staticTexts[french ? "Point produit avec Marie" : "Product review with Marie"].firstMatch.tap()
        settle()
        keep(app, "2-recording")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        // 3. The day's journal, written on the Mac.
        let today = app.buttons["today"]
        XCTAssertTrue(today.waitForExistence(timeout: 5))
        today.tap()
        settle()
        keep(app, "3-journal")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        // 4. Searching the Mac's memory.
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("version\n")
        sleep(3)
        keep(app, "4-search")
        // The search's close button is named by iOS, in each language: a fresh launch is simpler.
        app.terminate()
        app.launch()

        // 5. Recording, the screen a tap on « Record » opens.
        let record = app.buttons["record"]
        XCTAssertTrue(record.waitForExistence(timeout: 5))
        record.tap()
        XCTAssertTrue(app.staticTexts["elapsed"].waitForExistence(timeout: 5))
        sleep(4)
        keep(app, "5-recording-now")
    }

    private func settle() { sleep(2) }

    @MainActor
    private func keep(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
