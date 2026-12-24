import XCTest

// Drives remote-probe.tsx with the Siri Remote on a tvOS simulator
// (tests/cli/apple-ui-test.sh tvos). The probe mirrors the scene into
// accessibility labels: `home:left`, `home:right`, `detail`, `detail/2`, and
// `plays:N` for the play/pause presses its media keys received.
final class TVRemoteTests: XCTestCase {
    @MainActor private var remote: XCUIRemote { XCUIRemote.shared }

    @MainActor
    private func launch() -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "dev.solidapp.aswiftprobe")
        app.launchEnvironment["SOLID_REMOTE_PROBE"] = "1"
        app.launch()
        XCTAssertTrue(
            app.staticTexts["home:left"].waitForExistence(timeout: 30),
            "The probe did not start with focus on the left button"
        )
        return app
    }

    @MainActor
    private func expect(_ app: XCUIApplication, _ label: String, _ message: String) {
        XCTAssertTrue(app.staticTexts[label].waitForExistence(timeout: 5), message)
        XCTAssertEqual(app.state, .runningForeground, message)
    }

    @MainActor
    private func expectHome(_ app: XCUIApplication, _ message: String) {
        let home = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'home:'")).firstMatch
        XCTAssertTrue(home.waitForExistence(timeout: 5), message)
        XCTAssertEqual(app.state, .runningForeground, message)
    }

    @MainActor
    private func openDetail(_ app: XCUIApplication) {
        remote.press(.right)
        expect(app, "home:right", "Right did not move focus to the right button")
        remote.press(.select)
        expect(app, "detail", "Select did not open the detail screen")
    }

    @MainActor
    func testMenuGoesBackOneScreenAndHomeAtTheRoot() {
        let app = launch()
        openDetail(app)
        remote.press(.menu)
        expectHome(app, "Menu on a pushed screen must go back, not leave the app")

        // Two screens deep, Menu held well past the key-repeat delay pops one.
        openDetail(app)
        remote.press(.select)
        expect(app, "detail/2", "Select did not open the second detail screen")
        remote.press(.menu, forDuration: 1.5)
        expect(app, "detail", "Holding Menu must pop exactly one screen")
        remote.press(.menu)
        expectHome(app, "Menu did not return to the home screen")

        // At the root nothing takes Menu: the system returns to the Home
        // screen. The app may be suspended at once, so any state but the
        // foreground counts.
        remote.press(.menu)
        let deadline = Date().addingTimeInterval(10)
        while app.state == .runningForeground && Date() < deadline {
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        XCTAssertNotEqual(app.state, .runningForeground, "Menu at the root must leave the app")
        XCTAssertNotEqual(app.state, .notRunning, "Menu at the root must not end the app")
    }

    @MainActor
    func testPlayPauseReachesTheAppMediaKeys() {
        let app = launch()
        XCTAssertTrue(app.staticTexts["plays:0"].waitForExistence(timeout: 5))
        remote.press(.playPause)
        XCTAssertTrue(
            app.staticTexts["plays:1"].waitForExistence(timeout: 5),
            "Play/pause did not reach bindMediaKeys"
        )
        XCTAssertEqual(app.state, .runningForeground)
    }
}
