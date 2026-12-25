# Android insets, cutouts and the keyboard over a field on a phone emulator

| Field   | Value                                                                                                                   |
| ------- | ----------------------------------------------------------------------------------------------------------------------- |
| Date    | 2026-12-24                                                                                                              |
| Targets | `android`                                                                                                               |
| Device  | emulator: Android phone image (Google APIs, x86_64), API 36, Pixel 7 profile (1080 by 2400, a camera cutout at the top) |
| OS      | Android 16 (API 36)                                                                                                     |
| Script  | `packages/platform/tests/native-device/android-probe.mjs` `verify --form phone`                                         |
| Result  | 44 rows, 0 failed. `viewport`, `systemGestures` and `softKeyboard`: pass (the values are below)                         |
| Source  | this record, written from the run's output on the day; the code is that of the pull request that added this record      |

The `viewport` row is `tests/native-device/android-viewport.mjs`. The system's side is `adb shell dumpsys window displays`: the display's size and, for every inset source the window manager lists (status bar, navigation bar, the gesture areas, the tappable bars, the keyboard), its frame and visibility, and the cutout. A kind is the per-edge maximum of its visible sources, mandatory system gestures counted as system gestures too, as `InsetsState` gives it to the app. The app's side is the probe's `viewport` step. In each state every kind (`statusBars`, `navigationBars`, `systemBars`, `displayCutout`, `safeArea`, `systemGestures`, `mandatorySystemGestures`, `tappableElement`, `ime`) must agree per edge within one pixel, and a screenshot must show `<SafeArea>` filling exactly the display less the safe area.

The states: portrait, landscape and reversed landscape; three-button and gesture navigation; with the image's own cutout (the Pixel 7 skin) and with each cutout the image emulates (`cmd overlay list`, `com.android.internal.display.cutout.emulation.*`: `emu01`, `tall`, `corner`, `double`, `hole`, `waterfall`), the skin's overlay off meanwhile. 42 states, each agreed.

System bars and cutout, as top right bottom left in pixels:

| Navigation   | Cutout    | Portrait bars | Portrait cutout | Landscape bars | Landscape cutout | Reversed bars | Reversed cutout |
| ------------ | --------- | ------------- | --------------- | -------------- | ---------------- | ------------- | --------------- |
| three-button | the skin  | 136 0 126 0   | 136 0 0 0       | 74 126 0 0     | 0 0 0 136        | 74 0 0 126    | 0 136 0 0       |
| three-button | emu01     | 171 0 126 0   | 171 0 0 0       | 63 126 0 0     | 0 0 0 171        | 63 0 0 126    | 0 171 0 0       |
| three-button | tall      | 126 0 126 0   | 126 0 0 0       | 63 126 0 0     | 0 0 0 126        | 63 0 0 126    | 0 126 0 0       |
| three-button | corner    | 126 0 126 0   | 126 0 0 0       | 63 126 0 0     | 0 0 0 126        | 63 0 0 126    | 0 126 0 0       |
| three-button | double    | 84 0 126 0    | 84 0 84 0       | 63 126 0 0     | 0 84 0 84        | 63 0 0 126    | 0 84 0 84       |
| three-button | hole      | 136 0 126 0   | 136 0 0 0       | 63 126 0 0     | 0 0 0 136        | 63 0 0 126    | 0 136 0 0       |
| three-button | waterfall | 136 0 126 0   | 0 53 0 53       | 116 126 0 0    | 53 0 53 0        | 116 0 0 126   | 53 0 53 0       |
| gesture      | the skin  | 136 0 63 0    | 136 0 0 0       | 74 0 63 0      | 0 0 0 136        | 74 0 63 0     | 0 136 0 0       |
| gesture      | emu01     | 136 0 63 0    | 171 0 0 0       | 63 0 63 0      | 0 0 0 171        | 63 0 63 0     | 0 171 0 0       |
| gesture      | tall      | 126 0 63 0    | 126 0 0 0       | 63 0 63 0      | 0 0 0 126        | 63 0 63 0     | 0 126 0 0       |
| gesture      | corner    | 126 0 63 0    | 126 0 0 0       | 63 0 63 0      | 0 0 0 126        | 63 0 63 0     | 0 126 0 0       |
| gesture      | double    | 126 0 63 0    | 84 0 84 0       | 63 0 63 0      | 0 84 0 84        | 63 0 63 0     | 0 84 0 84       |
| gesture      | hole      | 136 0 63 0    | 136 0 0 0       | 63 0 63 0      | 0 0 0 136        | 63 0 63 0     | 0 136 0 0       |
| gesture      | waterfall | 63 0 63 0     | 0 53 0 53       | 116 0 63 0     | 53 0 53 0        | 116 0 63 0    | 53 0 53 0       |

The gesture kinds in portrait with the skin's cutout, in scene units (2.625 px a unit):

| Navigation   | `systemGestures` | `tappableElement` | `navigationBars` |
| ------------ | ---------------- | ----------------- | ---------------- |
| three-button | 64 0 48 0        | 51.8 0 48 0       | 0 0 48 0         |
| gesture      | 64 29.7 32 29.7  | 51.8 0 0 0        | 0 0 24 0         |

With gestures the sides are the system's (Back) and the handle takes no taps; with three buttons the bar takes taps and the sides are the app's. The 64 at the top is the notification shade's pull-down, a mandatory gesture.

The keyboard, raised in portrait by a native field: 796 px of the 2400 px window, counted once, and published with the system's animation of it: 285 ms up and 285 ms down.

The keyboard over a form (the `keyboardField` step): a `Screen` whose last field, in a band of its own colour, is laid out at 2043 to 2337 px, in the bottom third. A tap on the field raised the keyboard (its top at 1604 px, `keyboard()` equal to the system's within a pixel), and once the screen stopped moving the band lay wholly at 1289 to 1583 px, below the status bar and above the keyboard, the field 42 px (16 units) clear of it. A tap on the screen's empty space put the keyboard down and the band back where it was laid out; a second tap on the field raised it again, and `dismissKeyboard()` put it down and the band back.

Two services rows: `systemGestures` left a rect at the left edge to the app (0,840 to 63,1092 px, found in the window manager's `mSystemGestureExclusion`) and gave it back; `softKeyboard` put down, with `dismissKeyboard()`, a keyboard the probe's native field had raised (the input method service's `mInputShown` true, then false).

The bar heights in portrait right after a cutout change are SystemUI's and vary between runs: in an earlier run on the same code the status bar was 136 px with `emu01` and 63 px with `waterfall` (three buttons), and the gesture bars were 84 0 84 0 with `double`. The check does not expect a height: it waits until the app and the window manager agree, and in every state of both runs they did. The landscape values and every cutout were the same in both runs.

The three rows were run again the same day by the change's reviewer, on the code merged with the other work of that day: 3 rows, 0 failed, with the same landscape values, cutouts, keyboard and field positions.

The raw output of these runs is not in the repository.
