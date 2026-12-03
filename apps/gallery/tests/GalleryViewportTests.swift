import UIKit
import XCTest

private struct Frame {
    let width: Int
    let height: Int
    let pixels: [UInt8]

    @MainActor init?(_ screenshot: XCUIScreenshot) {
        let image = screenshot.image
        let format = UIGraphicsImageRendererFormat()
        format.scale = image.scale
        format.opaque = true
        format.preferredRange = .standard
        let upright = UIGraphicsImageRenderer(size: image.size, format: format).image { _ in
            image.draw(at: .zero)
        }
        guard let bitmap = upright.cgImage else { return nil }
        let width = bitmap.width
        let height = bitmap.height
        let rowBytes = width * 4
        let colorSpace = CGColorSpace(name: CGColorSpace.sRGB)!
        var data = [UInt8](repeating: 0, count: rowBytes * height)
        let drawn = data.withUnsafeMutableBytes { buffer in
            guard let context = CGContext(
                data: buffer.baseAddress,
                width: width, height: height, bitsPerComponent: 8,
                bytesPerRow: rowBytes, space: colorSpace,
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ) else { return false }
            context.draw(bitmap, in: CGRect(x: 0, y: 0, width: CGFloat(width), height: CGFloat(height)))
            return true
        }
        guard drawn else { return nil }
        self.width = width
        self.height = height
        pixels = data
    }

    func count(_ color: UInt32, _ xs: Range<Int>, _ ys: Range<Int>) -> Int {
        let rgb = [Int(color >> 16), Int((color >> 8) & 255), Int(color & 255)]
        var matches = 0
        for y in ys {
            for x in xs {
                let offset = (y * width + x) * 4
                if abs(Int(pixels[offset]) - rgb[0]) <= 3 &&
                    abs(Int(pixels[offset + 1]) - rgb[1]) <= 3 &&
                    abs(Int(pixels[offset + 2]) - rgb[2]) <= 3 {
                    matches += 1
                }
            }
        }
        return matches
    }

    func reachesEdges() -> Bool {
        let center = (width / 5)..<(width * 4 / 5)
        let middle = (height / 5)..<(height / 2)
        func stripe(_ color: UInt32, _ xs: Range<Int>, _ ys: Range<Int>) -> Bool {
            count(color, xs, ys) * 100 > xs.count * ys.count * 65
        }
        return stripe(0x08080a, center, 1..<9) &&
            stripe(0x111114, center, (height - 9)..<(height - 1)) &&
            stripe(0x08080a, 1..<9, middle) &&
            stripe(0x08080a, (width - 9)..<(width - 1), middle)
    }

    func accents(in column: Range<Int>, pointsHigh: CGFloat) -> Int {
        let scale = CGFloat(height) / pointsHigh
        let rows = (height - Int(105 * scale))..<(height - Int(42 * scale))
        return count(0xe2603f, column, rows)
    }
}

final class GalleryViewportTests: XCTestCase {
    private var lastPromptCheck = Date.distantPast

    @MainActor
    func testOrientationAndTabNavigation() {
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "dev.solidapp.sona")
        XCUIDevice.shared.orientation = .portrait
        launch(app)
        defer { XCUIDevice.shared.orientation = .portrait }

        let rotations: [(UIDeviceOrientation, String)] = [
            (.portrait, "portrait"), (.landscapeLeft, "landscape left"),
            (.landscapeRight, "landscape right"),
        ]
        for (orientation, name) in rotations {
            // Enter each landscape from portrait so a refused rotation in the
            // second direction cannot leave a landscape screenshot from the first.
            XCUIDevice.shared.orientation = .portrait
            waitFor("portrait layout before \(name)") { app.frame.width < app.frame.height }
            XCUIDevice.shared.orientation = orientation
            waitFor("\(name) edge-to-edge Library") { active(app, false, orientation.isLandscape) }
            attach("\(name) Library")
            tap(app, x: 0.875)
            waitFor("\(name) Settings tap") { active(app, true, orientation.isLandscape) }
            attach("\(name) Settings")
            tap(app, x: 0.125)
            waitFor("\(name) Library tap") { active(app, false, orientation.isLandscape) }
            print("PASS \(name): background reaches all edges and Library/Settings respond to taps")
        }
    }

    @MainActor
    private func active(_ app: XCUIApplication, _ settings: Bool, _ landscape: Bool) -> Bool {
        let bounds = app.frame
        guard bounds.height > 105, (bounds.width > bounds.height) == landscape,
              let frame = Frame(XCUIScreen.main.screenshot()),
              (frame.width > frame.height) == landscape, frame.reachesEdges() else { return false }
        let right = frame.accents(in: (frame.width * 3 / 4)..<frame.width, pointsHigh: bounds.height)
        // This region can also include the mini-player progress line on older
        // phones. The Settings accent alone identifies the active tab reliably.
        return (right >= 20) == settings
    }

    /// The simulator can put an "Open in ...?" confirmation or the App Store
    /// review prompt in front of the scene. Both are system prompts, not the
    /// app: dismiss them before the screenshot checks.
    private var promptApps: [XCUIApplication] {
        [
            XCUIApplication(bundleIdentifier: "com.apple.springboard"),
            XCUIApplication(bundleIdentifier: "com.apple.AppStore"),
            XCUIApplication(bundleIdentifier: "com.apple.StoreKitUIService"),
            XCUIApplication(bundleIdentifier: "dev.solidapp.sona"),
        ]
    }

    @MainActor
    private func launch(_ app: XCUIApplication) {
        app.launch()
        if !dismissPrompt("Open", timeout: 10) {
            let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
            if safari.buttons["Open"].waitForExistence(timeout: 2) {
                safari.buttons["Open"].tap()
            }
        }
        _ = dismissPrompt("Not Now", timeout: 2)
        _ = app.wait(for: .runningForeground, timeout: 10)
    }

    @MainActor
    @discardableResult
    private func dismissPrompt(_ label: String, timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        repeat {
            for app in promptApps {
                let state = app.state
                guard state != .notRunning, state != .unknown else { continue }
                let button = app.buttons[label]
                if button.exists {
                    button.tap()
                    return true
                }
            }
            Thread.sleep(forTimeInterval: 0.25)
        } while Date() < deadline
        return false
    }

    @MainActor
    private func dismissPrompts() {
        for app in promptApps {
            let state = app.state
            guard state != .notRunning, state != .unknown else { continue }
            for label in ["Open", "Not Now"] {
                let button = app.buttons[label]
                if button.exists {
                    button.tap()
                    return
                }
            }
        }
        // The App Store review prompt is a remote view; its buttons are not
        // always exposed to XCUITest. The title is, so use it to recognize the
        // sheet and tap the Not Now button's position instead.
        let title = NSPredicate(format: "label CONTAINS %@", "Enjoying")
        for app in promptApps {
            let state = app.state
            guard state != .notRunning, state != .unknown else { continue }
            guard app.staticTexts.matching(title).firstMatch.exists else {
                continue
            }
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.62))
                .tap()
            return
        }
    }

    @MainActor
    private func dumpPrompts() {
        for (name, id) in [
            ("springboard", "com.apple.springboard"),
            ("appstore", "com.apple.AppStore"),
            ("storekit", "com.apple.StoreKitUIService"),
            ("app", "dev.solidapp.sona"),
        ] {
            let app = XCUIApplication(bundleIdentifier: id)
            guard app.state != .notRunning, app.state != .unknown else {
                continue
            }
            print("PROMPT DUMP \(name)\n\(app.debugDescription)")
        }
    }

    @MainActor
    private func tap(_ app: XCUIApplication, x: CGFloat) {
        // The tab targets sit 14–70 pt above the safe bottom. An offset of
        // 65 pt lies inside them for the iPhone home inset in each orientation.
        let y = 1 - 65 / app.frame.height
        app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y)).tap()
    }

    @MainActor
    private func attach(_ name: String) {
        let result = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        result.name = name
        result.lifetime = .keepAlways
        add(result)
    }

    @MainActor
    private func waitFor(_ name: String, _ condition: () -> Bool) {
        let deadline = Date().addingTimeInterval(60)
        repeat {
            if Date().timeIntervalSince(lastPromptCheck) > 2 {
                dismissPrompts()
                lastPromptCheck = Date()
            }
            if condition() { return }
            Thread.sleep(forTimeInterval: 0.25)
        } while Date() < deadline
        dumpPrompts()
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "\(name) timeout"
        shot.lifetime = .keepAlways
        add(shot)
        XCTFail("Timed out waiting for \(name)")
    }
}
