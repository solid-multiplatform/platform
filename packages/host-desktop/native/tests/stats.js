// Five chained animation frames, then a wait, then the end: what
// SOLID_DESKTOP_STATS=1 reports (run.sh sends SIGUSR1 during the wait).
var frames = 0;
function frame() {
  if (++frames < 5) requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
setTimeout(function () {
  __solid.exit(frames === 5 ? 0 : 4);
}, 1500);
