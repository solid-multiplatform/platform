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
//   memory.js photos             200 decodes of a 3000 x 2000 PNG (24 MB of
//                                pixels each), six at a time, each closed
//                                when it arrives: resident memory ends where
//                                it began, since freed pixels go back to the
//                                system rather than to the allocator's heaps
//   memory.js cancel             50 decodes of that PNG to 1024 x 1024,
//                                each cancelled, every other one before it
//                                can start and the rest 10 ms into it: none
//                                calls back after its cancel, and resident
//                                memory ends where it began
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
          { premultiply: false },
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

function photoLoop(started) {
  __solid.readFile(
    __solid.appDir + '/fixtures/quadrants.png',
    function (error, encoded) {
      if (error) return fail(error);
      var left = 200;
      var running = 0;
      function next() {
        if (left === 0) {
          if (running > 0) return;
          return memory(function (now) {
            check(
              'resident memory ends within 32 MB of where it began',
              now.rss - started.rss < 32,
              Math.round(started.rss) +
                ' MB, then ' +
                Math.round(now.rss) +
                ' MB',
            );
            finish(400, started);
          });
        }
        left--;
        running++;
        __solid.decodeImage(encoded, {}, function (error, image) {
          if (error) return fail(error);
          check('decoded size', image.data.length === 24000000);
          image.close();
          running--;
          next();
        });
      }
      for (var i = 0; i < 6; i++) next();
    },
  );
}

function cancelLoop(started) {
  __solid.readFile(
    __solid.appDir + '/fixtures/solid-4096.png',
    function (error, encoded) {
      if (error) return fail(error);
      var left = 50;
      var called = 0;
      var before = 0;
      function step() {
        if (--left > 0) return next();
        // Decodes cancelled while they ran end on their own; then their
        // pixels are gone.
        setTimeout(function () {
          memory(function (now) {
            check('no cancelled decode calls back', called === 0, called);
            // A decode that ended before its cancel is not one cancelled
            // while it ran: most must not.
            check('decodes are cancelled while they run', before < 5, before);
            check(
              'resident memory ends within 32 MB of where it began',
              now.rss - started.rss < 32,
              Math.round(started.rss) +
                ' MB, then ' +
                Math.round(now.rss) +
                ' MB',
            );
            finish(600, started);
          });
        }, 1500);
      }
      function next() {
        var cancelled = false;
        var options = { resizeWidth: 1024, resizeQuality: 'high' };
        var id = __solid.decodeImage(encoded, options, function (e, image) {
          if (cancelled) called++;
          else before++;
          if (image) image.close();
        });
        function cancel() {
          cancelled = true;
          __solid.cancelDecode(id);
          step();
        }
        if (left % 2 === 0) cancel();
        else setTimeout(cancel, 10);
      }
      next();
    },
  );
}

memory(function (started) {
  started.at = Date.now();
  if (phase === 'read') readLoop(started);
  else if (phase === 'decode') decodeLoop(started, false);
  else if (phase === 'copy') decodeLoop(started, true);
  else if (phase === 'photos') photoLoop(started);
  else if (phase === 'cancel') cancelLoop(started);
  else fail('usage: memory.js read <file> | decode | copy | photos | cancel');
});
