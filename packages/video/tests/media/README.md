# Test media

Generated here, not downloaded. Nothing in these files comes from another work.

| File         | What it is                                                                                                                  |
| ------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `green.webm` | 6 seconds, 160×90, 10 frames a second, every frame plain green (`#00ff00`); VP9 video and a 440 Hz Opus tone. 29,577 bytes. |
| `audio.webm` | 20 seconds of a 550 Hz Opus tone, mono, no video. 36,849 bytes.                                                             |
| `stream/`    | A 60-second HLS and DASH stream in CMAF (fMP4), one-second segments: see [below](#the-stream). 268,025 bytes in all.        |
| `server.mjs` | Serves this directory and the stream's variants over HTTP under `/__video/`; its header comment lists the URLs.             |

VP9 and Opus, because the Chromium that Playwright installs has no H.264 or AAC decoder.

Made with FFmpeg 6.1.1:

```sh
ffmpeg -f lavfi -i "color=c=0x00ff00:s=160x90:r=10:d=6" \
  -f lavfi -i "sine=frequency=440:sample_rate=48000:duration=6" \
  -c:v libvpx-vp9 -b:v 0 -crf 50 -g 10 -pix_fmt yuv420p \
  -c:a libopus -b:a 24k -shortest green.webm
```

`audio.webm`, with FFmpeg n9.1:

```sh
ffmpeg -f lavfi -i "sine=frequency=550:sample_rate=48000:duration=20" \
  -c:a libopus -b:a 12k -ac 1 audio.webm
```

## The stream

`stream/` is one 160×90 VP9 video, green with a white bar that crosses it every 3⅓ seconds, and two Opus audio renditions: English, a 440 Hz tone, and French, 660 Hz. A WebVTT subtitle track has one cue every five seconds. The browser tests use it for alternate audio, subtitles, audio-only HLS and, through `server.mjs`, for a live window, sibling directories, a redirect, an extensionless URL and request headers.

Made with FFmpeg n9.1 in `stream/`:

```sh
ffmpeg -f lavfi -i "color=c=0x00ff00:s=160x90:r=10:d=60[bg];color=c=white:s=16x90:r=10:d=60[bar];[bg][bar]overlay=x=mod(t*48\,160):y=0:shortest=1" \
  -f lavfi -i "sine=frequency=440:sample_rate=48000:duration=60" \
  -f lavfi -i "sine=frequency=660:sample_rate=48000:duration=60" \
  -map 0:v -map 1:a -map 2:a \
  -c:v libvpx-vp9 -b:v 0 -crf 50 -g 10 -keyint_min 10 -pix_fmt yuv420p -row-mt 1 -deadline good \
  -c:a libopus -b:a 12k -ac 1 \
  -metadata:s:a:0 language=eng -metadata:s:a:1 language=fra \
  -f dash -seg_duration 1 -dash_segment_type mp4 -hls_playlist 1 \
  -use_template 1 -use_timeline 0 \
  -adaptation_sets "id=0,streams=0 id=1,streams=1 id=2,streams=2" manifest.mpd
for pair in 0:video 1:audio-en 2:audio-fr; do
  grep -v '^#EXT-X-PROGRAM-DATE-TIME' "media_${pair%%:*}.m3u8" > "${pair#*:}.m3u8"
  rm "media_${pair%%:*}.m3u8"
done
rm master.m3u8
sed -i 's/lang="eng"/lang="en"/; s/lang="fra"/lang="fr"/' manifest.mpd
```

Written by hand: `master.m3u8` (the video, both audio renditions and the subtitles), `audio-only.m3u8` (the English audio alone), `subtitles.m3u8` and `subtitles.vtt`.

## Clear Key browser fixture

`clearkey.webm` is a generated green VP9 clip in an encrypted WebM container.
Its public test key and key identifier are used by the Chromium EME test.

```sh
ffmpeg -f lavfi -i 'color=green:size=160x90:rate=24:duration=4' \
  -an -c:v libvpx-vp9 -crf 36 -b:v 0 -pix_fmt yuv420p clearkey-clear.webm
packager 'in=clearkey-clear.webm,stream=video,output=clearkey.webm' \
  --enable_raw_key_encryption --protection_scheme cenc --clear_lead 0 \
  --keys 'label=:key_id=00112233445566778899aabbccddeeff:key=000102030405060708090a0b0c0d0e0f'
```
