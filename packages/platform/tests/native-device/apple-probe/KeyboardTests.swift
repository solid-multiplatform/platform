import XCTest

// Drives keys-probe.tsx with a hardware keyboard on an iPad simulator
// (tests/cli/apple-ui-test.sh ipad). The probe mirrors the scene into
// accessibility labels: `home:left`, `home:right`, `detail`, `shortcut:N`
// for the Cmd-K presses its createShortcuts layer took, `keys:N` for the
// key-downs that reached the host's key bridge, and `responder:yes` while
// the scene controller is the first responder.
final class KeyboardTests: XCTestCase {
    @MainActor
    private func launch() -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "dev.solidapp.aswiftprobe")
        app.launchEnvironment["SOLID_KEYS_PROBE"] = "1"
        app.launch()
        XCTAssertTrue(
            app.staticTexts["home:left"].waitForExistence(timeout: 30),
            "The probe did not start with focus on the left button"
        )
        return app
    }

    // The String overload, with XCUIKeyboardKey's raw value for a key that
    // types no character: the XCUIKeyboardKey overload does not compile for
    // iOS in every Xcode.
    @MainActor
    private func type(
        _ app: XCUIApplication,
        _ key: String,
        _ flags: XCUIElement.KeyModifierFlags = []
    ) {
        app.typeKey(key, modifierFlags: flags)
    }

    @MainActor
    private func expect(_ app: XCUIApplication, _ label: String, _ message: String) {
        XCTAssertTrue(app.staticTexts[label].waitForExistence(timeout: 5), message)
        XCTAssertEqual(app.state, .runningForeground, message)
    }

    @MainActor
    func testArrowsTabEscapeAndShortcutsReachTheScene() throws {
        let app = launch()
        XCTAssertTrue(
            app.staticTexts["responder:yes"].waitForExistence(timeout: 5),
            "The scene controller is not the first responder: no key can reach the scene"
        )

        type(app, XCUIKeyboardKey.rightArrow.rawValue)
        if !app.staticTexts["home:right"].waitForExistence(timeout: 5) {
            if app.staticTexts["keys:0"].exists {
                // The controller has the keys and none came: the simulator
                // did not deliver typeKey as a UIPress. Recorded, not failed;
                // the workflow step turns this marker into a warning.
                throw XCTSkip(
                    "SOLID_TYPEKEY_NOT_DELIVERED: the scene controller is first responder, but typeKey raised no press"
                )
            }
            XCTFail("Right arrow reached the key bridge but did not move scene focus")
            return
        }

        type(app, XCUIKeyboardKey.return.rawValue)
        expect(app, "detail", "Return did not open the detail screen")
        type(app, XCUIKeyboardKey.escape.rawValue)
        expect(app, "home:left", "Escape did not reach the detail screen's onEscape")

        type(app, XCUIKeyboardKey.tab.rawValue)
        expect(app, "home:right", "Tab did not move focus to the next control")
        type(app, XCUIKeyboardKey.tab.rawValue, .shift)
        expect(app, "home:left", "Shift-Tab did not move focus back")

        XCTAssertTrue(app.staticTexts["shortcut:0"].exists)
        type(app, "k", .command)
        expect(app, "shortcut:1", "Command-K did not reach createShortcuts")
        // A plain k is no shortcut.
        type(app, "k")
        XCTAssertFalse(app.staticTexts["shortcut:2"].waitForExistence(timeout: 1))
    }
}
