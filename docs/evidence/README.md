# Device run records

A `device` cell in the [feature matrix](../features.md) cites one of these records. A record is for a run outside CI: when a blocking pull-request job runs the same check on an emulator or a simulator, the cell is `tested` and cites that job, and the record stays as the history of the first run. A record is a redacted summary of one run on a physical device, an emulator or a simulator: when it ran, on what, which script produced the result and what it reported. The raw output (logs, result tables, screenshots, traces) stays outside the repository, because it can carry device serials and addresses.

`node scripts/feature-matrix.mjs --check` (`pnpm docs:check`) fails when a `device` cell cites a record that does not exist, that lacks a field below, whose script is not in the repository, that contains an IP address, a MAC address or a device serial, or that does not list the cell's target.

| Field   | What it holds                                                                                      |
| ------- | -------------------------------------------------------------------------------------------------- |
| Date    | The day of the run, `YYYY-MM-DD`.                                                                  |
| Targets | The matrix targets the run covers, each in backticks.                                              |
| Device  | `physical`, `emulator` or `simulator`, then the model or system image. No serial, name or address. |
| OS      | The OS or firmware version.                                                                        |
| Script  | The script in this repository that produced the result, in backticks, then its arguments.          |
| Result  | What the script reported: pass and fail counts where it prints them.                               |
| Source  | Where the result was first written down in the repository: a document or a commit.                 |

To add one, run the script, copy the versions and counts from its output into a new file named `<date>-<target>-<what>.md` with the table above, and cite it from each cell it verifies: `"evidence": "docs/evidence/<file>.md (what the run showed for this feature)"`. A cell whose run cannot be repeated or recorded is `preview`.

## Records

- [Roku scene conformance on a TV](2026-11-18-roku-conformance.md)
- [Roku shapes and effects on a TV](2026-11-18-roku-visual.md)
- [Roku text on a TV](2026-11-18-roku-text.md)
- [Roku host on a TV](2026-11-18-roku-host.md)
- [Roku render-thread motion on a TV](2026-11-18-roku-motion.md)
- [Roku video adapter on a TV](2026-11-19-roku-video.md)
- [Roku media capabilities and request abort on a TV](2026-12-24-roku-host-capabilities.md)
- [Roku baked motion curves on a TV](2026-12-24-roku-baked-curves.md)
- [Roku request service on a TV](2026-12-24-roku-request.md)
- [Roku connectivity seed, lifecycle and memory pressure on a TV](2026-12-24-roku-signals.md)
- [Roku channel branded from the app config on a TV](2026-12-24-roku-branded-channel.md)
- [Roku launch beacons on a TV](2026-12-24-roku-launch-beacons.md)
- [Roku video player on a TV](2026-12-24-roku-video.md)
- [Android services on a phone emulator](2026-11-18-android-services-phone.md)
- [Android services on a TV emulator](2026-11-18-android-services-tv.md)
- [Android haptics on a phone emulator](2026-12-02-android-haptics-phone.md)
- [Generated starter on a phone emulator](2026-11-18-android-starter-phone.md)
- [Generated starter on a TV emulator](2026-11-18-android-starter-tv.md)
- [Video on a phone emulator](2026-12-03-android-video-phone.md)
- [Picture-in-picture on a phone emulator](2026-12-03-android-video-pip-phone.md)
- [Background video audio on a phone emulator](2026-12-03-android-video-background-phone.md)
- [Gallery Watch on a phone emulator](2026-12-03-android-gallery-watch-phone.md)
- [Video and scene layering on a TV emulator](2026-12-03-android-video-tv.md)
- [Android system bars on a phone emulator](2026-12-02-android-system-bars-phone.md)
- [Android TV viewport on a TV emulator](2026-12-02-android-tv-viewport.md)
- [Android preferences and speech services on a TV emulator](2026-12-24-android-tv-preferences-speech.md)
- [Android preferences and speech services on a phone emulator](2026-12-24-android-phone-preferences-speech.md)
- [Android phone Back with predictive back, API 36 emulator](2026-12-02-android-back-phone-36.md)
- [Android phone Back below API 33, API 30 emulator](2026-12-02-android-back-phone-30.md)
- [Android system bars across a theme change, on a phone emulator](2026-12-03-android-system-bars-phone.md)
- [Android viewport and insets on a phone emulator](2026-12-03-android-viewport-phone.md)
- [Android viewport and insets on an Android 10 phone emulator](2026-12-03-android-viewport-phone-api29.md)
- [Android insets, cutouts and the keyboard over a field on a phone emulator](2026-12-24-android-insets-phone.md)
- [Android keyboard dismissal on a TV emulator](2026-12-24-android-soft-keyboard-tv.md)
- [Generated starter and status bar on a phone emulator](2026-12-03-android-starter-phone.md)
- [Android phone accessibility tree and activation](2026-12-03-android-accessibility-phone.md)
