# Gallery media

Generated here, not downloaded. Nothing in these files comes from another work.

| File           | What it is                                                                                                                                        |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session.webm` | 8 seconds, 640×360, 24 frames a second: moving gradients in the gallery's own colours, with a 220 Hz and 330 Hz tone. VP9 and Opus. 63,488 bytes. |

VP9 and Opus play in Chromium (the one Playwright installs has no H.264 or AAC), Firefox and Android. Safari and iOS need an H.264 file, which is not here yet.

Made with FFmpeg 6.1.1:

```sh
ffmpeg -f lavfi -i "gradients=s=640x360:r=24:d=8:c0=0x08080a:c1=0xe2603f:c2=0x18181d:c3=0xf4f4f6:nb_colors=4:speed=0.02" \
  -f lavfi -i "sine=frequency=220:sample_rate=48000:duration=8" \
  -f lavfi -i "sine=frequency=330:sample_rate=48000:duration=8" \
  -filter_complex "[1:a][2:a]amix=inputs=2,volume=0.4,afade=t=in:d=0.5,afade=t=out:st=7.4:d=0.6[a]" \
  -map 0:v -map "[a]" -c:v libvpx-vp9 -b:v 0 -crf 44 -g 48 -pix_fmt yuv420p \
  -c:a libopus -b:a 32k -shortest session.webm
```
