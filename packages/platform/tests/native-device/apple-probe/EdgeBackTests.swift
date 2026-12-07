import XCTest

final class EdgeBackTests: XCTestCase {
    @MainActor
    func testOnlyACompletedEdgeSwipeGoesBack() {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        let app = XCUIApplication(bundleIdentifier: "dev.solidapp.aswiftprobe")
        app.launchEnvironment["SOLID_EDGE_BACK_PROBE"] = "1"
        app.launch()
        let overlay = app.staticTexts["Overlay open"]
        XCTAssertTrue(overlay.waitForExistence(timeout: 20))

        swipe(app, from: 0.30, to: 0.80)
        XCTAssertTrue(overlay.exists, "A swipe away from the edge must leave the overlay open")
        swipe(app, from: 0.005, to: 0.04)
        XCTAssertTrue(overlay.exists, "A short edge pan must leave the overlay open")

        swipe(app, from: 0.005, to: 0.65)
        XCTAssertTrue(app.staticTexts["Detail screen"].waitForExistence(timeout: 5))
        swipe(app, from: 0.005, to: 0.65)
        let root = app.staticTexts["Root screen"]
        XCTAssertTrue(root.waitForExistence(timeout: 5))
        swipe(app, from: 0.005, to: 0.65)
        XCTAssertTrue(root.exists, "The root has no Back action")
    }

    @MainActor
    private func swipe(_ app: XCUIApplication, from: CGFloat, to: CGFloat) {
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: from, dy: 0.6))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: to, dy: 0.6))
        start.press(forDuration: 0.05, thenDragTo: end)
    }
}
