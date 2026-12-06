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
