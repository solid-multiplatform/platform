# Test media

Generated here, not downloaded. Nothing in these files comes from another work.

| File         | What it is                                                                                                                  |
| ------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `green.webm` | 6 seconds, 160×90, 10 frames a second, every frame plain green (`#00ff00`); VP9 video and a 440 Hz Opus tone. 29,577 bytes. |

VP9 and Opus, because the Chromium that Playwright installs has no H.264 or AAC decoder.

Made with FFmpeg 6.1.1:

```sh
ffmpeg -f lavfi -i "color=c=0x00ff00:s=160x90:r=10:d=6" \
  -f lavfi -i "sine=frequency=440:sample_rate=48000:duration=6" \
  -c:v libvpx-vp9 -b:v 0 -crf 50 -g 10 -pix_fmt yuv420p \
  -c:a libopus -b:a 24k -shortest green.webm
```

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
