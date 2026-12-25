# Roku video player on a TV

| Field   | Value                                                                                                          |
| ------- | -------------------------------------------------------------------------------------------------------------- |
| Date    | 2026-12-24                                                                                                     |
| Targets | `roku`                                                                                                         |
| Device  | physical: TCL 50S435 Roku TV at 1080p                                                                          |
| OS      | Roku OS 16.1.4 build 1213                                                                                      |
| Script  | `packages/platform/tests/roku-device/run-video.mjs`, through `scripts/lab/lab.mjs` with a lease on `roku`      |
| Result  | `VIDEO RESULT passed=19 failed=0`                                                                              |
| Source  | The video-u03 review commit on the video track that updates this file; the raw output is not in the repository |

The player is `createRokuPlayer` (`packages/video/roku.mjs`) on the host's bridge (`packages/platform/hosts/roku/components/SolidVideo.brs`). Every source is public HTTPS: the TV cannot reach this host over the LAN.

What the run showed:

- A paused open of an HLS master at 30 s resolves `paused` at 29 s (the key frame at or before `startAt`) and never reports `playing` (states `loading`, then `paused`). While it opens, the firmware's `buffering`, `playing` and `paused` all find the node muted and hidden; it is ready paused, still muted and hidden, and only then is it shown and heard.
- The Video node is the Scene child under the app surface, and the app's opaque bar covers it.
- Play through the media session plays on from there (33 s after 2.5 s), Play again pauses, and the position holds at 33 s.
- An MP4 opened playing reaches `ended` at its duration (10 of 10 s). Play after the end starts over: `buffering` at 0, then `playing` at 0, 1 and 2 s. The host got the core's seek to 0 and one `play`, and restarted with `playStart` 0.
- A 404 rejects with `not-found`, status 404, and `cause` `{ errorCode: -1, errorInfo }`, `errorInfo` of category `http` with `errcode` 2 and `dbgmsg` `reader pick stream error:HTTP error:Transfer error: HTTP response code said error response code:(404):404:…`.
- Five loads within one second: five `open` commands reach the host with numbers 1 to 5, the first four reject `aborted`, the fifth opens and plays, and the host's last state is source 5's.
- An HLS master with four WebVTT subtitle tracks: the TV's caption setting was On at the open, and the default track showed. `selectTextTrack('webvtt/3')` set `globalCaptionMode` On, `subtitleTrack` webvtt/3 and `suppressCaptions` false, and the French text showed in the screenshot; `selectTextTrack(null)` set `suppressCaptions` true, the snapshot's text track became `null`, no `off` id was sent, and the screenshot showed no caption (caption-band pixels: 1161 by default, 1004 with the track, 0 without).
- An HLS stream with two audio tracks: `selectAudioTrack` switched to the second, the host reported it selected, and playback went on.
- Dispose sends one `stop`, and no JavaScript timer is left (`pending=0`).
- `lab roku idle --seconds 8` with the app settled: after dispose, 0 frames a second and 10 ms of CPU; with an MP4 loaded and paused, 0 frames a second and 30 ms of CPU (the limit is 81 ms).

Not run: the caption path from a TV setting of Off (the setting was On before the run and is On after it; the run does not change the owner's setting to Off), a DRM licence exchange, and a live stream.

An earlier run of the same day, on the implementer's commit, passed 13 of 19: two checks used an MP4 whose key frames are 8.3 s apart (the runner now opens HLS at a segment boundary), three checks were wrong and have been corrected, and it ended before teardown, which used the Options key; after that key the TV started no developer app until it was restarted.
