// Run with --headless and the absolute path to the package's green WebM.
const mpv = __solid.mpv;
const source = __solid.args[0];
if (!source || !mpv?.available()) {
  throw new Error('mpv test requires libmpv and a local green WebM');
}

let loaded = false;
const deadline = setTimeout(() => {
  console.error('libmpv did not produce a green frame');
  mpv.dispose(player);
  __solid.exit(1);
}, 10_000);

const player = mpv.create((events) => {
  for (const event of events) {
    if (event.kind === 'loaded') {
      loaded = true;
      mpv.command(player, 2, ['set', 'pause', 'no']);
    }
    if (event.kind === 'frame' && loaded) {
      const frame = new Uint8Array(mpv.frame(player, 160, 90));
      const center = (45 * 160 + 80) * 4;
      if (
        frame[center + 1] > 220 &&
        frame[center] < 40 &&
        frame[center + 2] < 40
      ) {
        if (frame[center + 3] !== 255) throw new Error('invalid alpha channel');
        clearTimeout(deadline);
        mpv.dispose(player);
        print('libmpv rendered the expected green frame');
        __solid.exit(0);
        return;
      }
    }
    if (
      event.kind === 'failure' ||
      (event.kind === 'reply' && event.error < 0) ||
      (event.kind === 'end' && event.error < 0)
    ) {
      console.error(JSON.stringify(event));
      clearTimeout(deadline);
      mpv.dispose(player);
      __solid.exit(1);
      return;
    }
  }
});
mpv.command(player, 1, ['loadfile', source, 'replace']);
