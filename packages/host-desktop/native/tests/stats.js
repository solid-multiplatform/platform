// Five chained animation frames, then a wait, then the end: what
// SOLID_DESKTOP_STATS=1 reports. run.sh sends SIGUSR1 once "five frames" is
// printed, during the wait.
var frames = 0;
function frame() {
  if (++frames < 5) requestAnimationFrame(frame);
  else print('five frames');
}
requestAnimationFrame(frame);
setTimeout(function () {
  __solid.exit(frames === 5 ? 0 : 4);
}, 1500);
