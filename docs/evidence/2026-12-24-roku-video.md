# Roku video player on a TV

| Field   | Value                                                                                                                                             |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Date    | 2026-12-24                                                                                                                                        |
| Targets | `roku`                                                                                                                                            |
| Device  | physical: TCL 50S435 Roku TV at 1080p                                                                                                             |
| OS      | Roku OS 16.1.4 build 1213                                                                                                                         |
| Script  | `packages/platform/tests/roku-device/run-video.mjs`, through `scripts/lab/lab.mjs` with a lease on `roku`                                         |
| Result  | 13 passed, 6 failed: 3 checks were wrong (the console and screenshots show the behaviour), 2 follow from the clip's key frames, 1 was not reached |
| Source  | The video-u03 commit on the video track that adds this file; the raw output is not in the repository                                              |

The player is `createRokuPlayer` (`packages/video/roku.mjs`) on the host's bridge (`packages/platform/hosts/roku/components/SolidVideo.brs`). Every source is public HTTPS: the TV cannot reach this host over the LAN.

Passed:

- A paused open of an MP4 resolves `paused` and never reports `playing` (states `loading`, `paused`). While it opens, the firmware's `buffering`, `playing` and `paused` all find the node muted and hidden; it is ready paused, still muted and hidden, and only then is it shown and heard.
- The Video node is the Scene child under the app surface, and the app's opaque bar covers it.
- Play through the media session plays (from 0 s, below), Play again pauses, and the position holds at 3 s.
- The clip reaches `ended` at its duration (10 of 10 s).
- Play after the end starts over: `ended` at 10, then `buffering` at 0 and `playing` at 0, 1, 2 s. (The check counted the snapshot at 0 that the seek to 0 reports while the source is still ended, and failed.)
- A 404 rejects with `not-found`, status 404, and `cause` `{ errorCode: -1, errorInfo }`, `errorInfo` of category `http` with `errcode` 2 and `dbgmsg` `reader pick stream error:HTTP error:Transfer error: HTTP response code said error response code:(404):404:…`.
- Five loads within one second: five `open` commands reach the host with numbers 1 to 5, the first four reject `aborted`, the fifth opens and plays, and the host's last state is source 5's.
- An HLS master with WebVTT subtitles: the TV's caption setting was already On (read at the open, before any selection) and the English track showed. `selectTextTrack('webvtt/3')` set `globalCaptionMode` On, `subtitleTrack` webvtt/3, `suppressCaptions` false, and the French text showed in the screenshot; `selectTextTrack(null)` set `suppressCaptions` true, the snapshot's text track became `null`, no `off` id was sent, and the screenshot showed no caption. (The pixel check used too high a threshold for the grey caption text and failed; the three screenshots were read.)
- An HLS stream with English and Italian audio: `selectAudioTrack` switched to the second track, the host reported it selected, and playback went on after 1 s of buffering.

Failed:

- Opening an MP4 paused at 3 s opened at 0 s, and Play played from 0 (two checks): the clip has key frames at 0 and 8.3 s only, and the firmware starts at the key frame at or before `playStart`. The runner now opens an HLS stream at a segment boundary instead; that version has not run.
- Three checks that were wrong, marked above: Play after the end, the restart's commands (the core sends a seek to 0 and a play; the host keeps the seek for the restart), and the caption pixels.
- Dispose and its timer count were not reached. The teardown key was Options (`*`): the app got no key event, and from the next launch on no developer app reached its `main` on this TV (a generated starter neither) until the TV is restarted. The runner now disposes with Right.

The TV's caption setting was On before the run and is On after it.
