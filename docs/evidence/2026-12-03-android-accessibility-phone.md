# Android phone accessibility

| Field   | Value                                                                                                                                                            |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Date    | 2026-12-03                                                                                                                                                       |
| Targets | `android`                                                                                                                                                        |
| Device  | emulator: Pixel 4 profile, Google APIs x86_64 at 1080×2280                                                                                                       |
| OS      | Android 15 (API 35)                                                                                                                                              |
| Script  | `packages/platform/cli/main.mjs` init and build, then external `adb shell uiautomator dump`, tap, and separate UiAutomation instrumentation using `ACTION_CLICK` |
| Result  | Accessible button reported the correct name, class and bounds, and updated after touch and accessibility activation                                              |
| Source  | Captured hierarchy and instrumentation result from the generated app on the branch adding this record                                                            |

- App: the generated starter, built from the platform and renderer packages in this checkout.
- An external `uiautomator dump` returned an enabled, clickable `android.widget.Button` named `Pressed 0 times` with screen bounds `[88,423][673,572]` on the 1080×2280 display. A tap at (380,497) changed its accessible name to `Pressed 1 times`.
- A separate instrumentation APK used Android's UiAutomation to walk the active window's accessibility tree, find the button by name and class, and call `AccessibilityNodeInfo.performAction(ACTION_CLICK)`. The action returned true. A second read found `Pressed 1 times`. No touch input was sent in this run.
- The phone starter procedure in `packages/platform/tests/native-device/android-starter.mjs` reads the accessibility tree before and after three taps and checks the virtual button bounds contain the centre of its painted rectangle.
- This run exercised Android's accessibility API on the emulator. Screen-reader speech and physical-device interaction remain unverified.
