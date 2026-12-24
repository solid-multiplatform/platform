// Native memory the collector must see. Each phase hands large buffers to
// JavaScript in a loop, keeps no reference to any of them and never calls
// gc(): the process's peak resident memory (VmHWM) must stay near one
// buffer's worth. A buffer the collector cannot see piles up until some
// unrelated collection, and the peak is every buffer of the loop at once.
//
//   memory.js read <16 MB file>  120 sequential readFile calls
//   memory.js decode             40 decodes of a 4096 x 4096 PNG (64 MB of
//                                pixels each), each closed when it arrives
//   memory.js copy               the same decodes copied and then closed,
//                                as the `<img>` fallback of the host does:
//                                the copies are the collector's own, so a
//                                few of them at once, not all 40
//
// Linux only: resident memory comes from /proc/self/status.
var phase = __solid.args[0];
var MB = 1024 * 1024;
var failures = [];
function check(name, ok, detail) {
  if (!ok) failures.push(name + (detail === undefined ? '' : ': ' + detail));
}
// A thrown error would leave the script waiting: fail at once instead.
function fail(error) {
  print('FAILED', error);
  __solid.exit(7);
}
function memory(done) {
  __solid.readText('/proc/self/status', function (error, text) {
    if (error) return fail(error);
    function field(name) {
      var match = new RegExp('^' + name + ':\\s+(\\d+) kB', 'm').exec(text);
      return match ? Number(match[1]) / 1024 : NaN;
    }
    done({ rss: field('VmRSS'), peak: field('VmHWM') });
  });
}
function finish(limit, started) {
  memory(function (now) {
    print(
      'memory ' +
        phase +
        ': peak ' +
        Math.round(now.peak) +
        ' MB, ' +
        'resident ' +
        Math.round(now.rss) +
        ' MB (' +
        Math.round(started.rss) +
        ' MB at the start), ' +
        (Date.now() - started.at) +
        ' ms',
    );
    check(
      'peak below ' + limit + ' MB',
      now.peak < limit,
      Math.round(now.peak),
    );
    for (var i = 0; i < failures.length; i++) print('FAILED', failures[i]);
    __solid.exit(failures.length === 0 ? 0 : 7);
  });
}

function readLoop(started) {
  var left = 120;
  (function next() {
    __solid.readFile(__solid.args[1], function (error, data) {
      if (error) return fail(error);
      if (left === 120) check('the file is 16 MB', data.byteLength === 16 * MB);
      if (--left > 0) next();
      else finish(400, started);
    });
  })();
}

function decodeLoop(started, copy) {
  __solid.readFile(
    __solid.appDir + '/fixtures/solid-4096.png',
    function (error, encoded) {
      if (error) return fail(error);
      var left = 40;
      var open = 0;
      (function next() {
        __solid.decodeImage(
          encoded,
          undefined,
          undefined,
          undefined,
          undefined,
          false,
          function (error, image) {
            if (error) return fail(error);
            check('decoded size', image.data.length === 64 * MB);
            if (copy) {
              var pixels = new Uint8Array(image.data);
              check('the copy has the pixels', pixels[4 * MB + 2] === 0xcc);
            }
            image.close();
            if (image.data.length !== 0) open++;
            if (--left > 0) return next();
            check('every close() empties its image', open === 0, open);
            finish(copy ? 600 : 300, started);
          },
        );
      })();
    },
  );
}

memory(function (started) {
  started.at = Date.now();
  if (phase === 'read') readLoop(started);
  else if (phase === 'decode') decodeLoop(started, false);
  else if (phase === 'copy') decodeLoop(started, true);
  else fail('usage: memory.js read <file> | decode | copy');
});
