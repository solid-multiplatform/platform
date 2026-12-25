// Decodes each supported format on the worker pool and checks the pixels;
// then the crop, the premultiply option, resampling to a size (the
// proportions, the order crop then resize, the filters, alpha at an edge),
// EXIF orientation, flipY, cancelling, closing, the order of file reads and
// decodes, and the ways a load fails. Runs without a window: decoding needs
// none.
var failures = [];
var pending = 0;
function check(name, ok, detail) {
  if (!ok) failures.push(name + (detail === undefined ? '' : ': ' + detail));
}
function finish() {
  if (--pending !== 0) return;
  for (var i = 0; i < failures.length; i++) print('FAILED', failures[i]);
  print('images:', failures.length === 0 ? 'ok' : failures.length + ' failed');
  __solid.exit(failures.length === 0 ? 0 : 6);
}
function rgba(image, x, y) {
  var at = (y * image.width + x) * 4;
  return [
    image.data[at],
    image.data[at + 1],
    image.data[at + 2],
    image.data[at + 3],
  ];
}
function expect(name, image, x, y, expected, tolerance) {
  var actual = rgba(image, x, y);
  var ok = true;
  for (var i = 0; i < 4; i++)
    if (Math.abs(actual[i] - expected[i]) > (tolerance || 0)) ok = false;
  check(name, ok, actual.join(',') + ' != ' + expected.join(','));
}
function size(name, image, width, height) {
  check(
    name,
    image !== undefined && image.width === width && image.height === height,
    image === undefined ? 'no image' : image.width + ' x ' + image.height,
  );
}
var files = {};
function read(file, done) {
  if (files[file] !== undefined) return done(files[file]);
  __solid.readFile(
    __solid.appDir + '/fixtures/' + file,
    function (error, encoded) {
      if (error) throw error;
      files[file] = encoded;
      done(encoded);
    },
  );
}
// `options` as decodeImage takes them: the rectangle (x, y, width, height),
// premultiply, resizeWidth, resizeHeight, resizeQuality, imageOrientation.
function load(file, options, done) {
  pending++;
  read(file, function (encoded) {
    __solid.decodeImage(encoded, options, function (error, image) {
      if (error !== null && !/^Cannot decode/.test(error.message)) {
        check(file + ' ' + JSON.stringify(options), false, error);
      }
      done(error, image);
      finish();
    });
  });
}

// colours.png and colours.webp hold the same 4x2 pixels: red, green, blue,
// half-transparent red; white, black, yellow, transparent.
['colours.png', 'colours.webp'].forEach(function (file) {
  load(file, {}, function (error, image) {
    check(file + ' decodes', error === null, error);
    check(
      file + ' size',
      image.width === 4 && image.height === 2 && image.data.length === 32,
    );
    check(file + ' is a Uint8Array', image.data instanceof Uint8Array);
    expect(file + ' red', image, 0, 0, [255, 0, 0, 255]);
    expect(file + ' blue', image, 2, 0, [0, 0, 255, 255]);
    expect(file + ' straight alpha', image, 3, 0, [255, 0, 0, 128]);
    expect(file + ' yellow', image, 2, 1, [255, 255, 0, 255]);
    // close() detaches the buffer of `data`, so `data` stays that array.
    image.data = new Uint8Array(32);
    check(file + ' data is read-only', image.data[0] === 255);
    // close() frees the pixels: no view made before it reaches them after.
    var view = image.data.subarray(4);
    var dataView = new DataView(image.data.buffer);
    image.close();
    check(file + ' closes', image.data.length === 0);
    check(
      file + ' a view made before close() is empty',
      view.length === 0 && view[0] === undefined,
      view.length,
    );
    var dataViewThrew = false;
    try {
      dataView.getUint8(0);
    } catch (error) {
      dataViewThrew = error instanceof TypeError;
    }
    check(file + ' a DataView made before close() throws', dataViewThrew);
    pending++;
    __solid.decodeImage(view, {}, function (error) {
      check(
        file + ' a closed image decodes as no image',
        error instanceof Error &&
          /Cannot decode the image/.test(error.message) &&
          error.reason === 'decode',
        error,
      );
      finish();
    });
    var thrown = null;
    try {
      image.close();
    } catch (error) {
      thrown = error;
    }
    check(
      file + ' closes twice',
      thrown === null && image.data.length === 0,
      thrown,
    );
  });
  load(file, { premultiply: true }, function (error, image) {
    expect(file + ' premultiplied', image, 3, 0, [128, 0, 0, 128]);
    expect(file + ' opaque unchanged', image, 0, 0, [255, 0, 0, 255]);
  });
});
// The rectangle starts one pixel in and runs one past the right edge and one
// below the bottom: what lies outside the image is transparent.
load(
  'colours.png',
  { x: 1, y: 1, width: 4, height: 2 },
  function (error, image) {
    check('crop size', image.width === 4 && image.height === 2);
    expect('crop, first pixel', image, 0, 0, [0, 0, 0, 255]);
    expect('crop, yellow', image, 1, 0, [255, 255, 0, 255]);
    expect('crop, past the right edge', image, 3, 0, [0, 0, 0, 0]);
    expect('crop, below the image', image, 0, 1, [0, 0, 0, 0]);
  },
);
// What the host's `<img>` fallback keeps (platform.ts): a copy, which is
// the collector's and outlives the image it closes.
load('colours.png', {}, function (error, image) {
  var copy = new Uint8Array(image.data);
  image.close();
  check(
    'a copy outlives close()',
    copy.length === 32 && copy[0] === 255 && copy[31] === 0,
    copy.length,
  );
});
load('blocks.jpg', { premultiply: true }, function (error, image) {
  check('jpeg decodes', error === null, error);
  check('jpeg size', image.width === 16 && image.height === 8);
  expect('jpeg, left block', image, 3, 3, [200, 40, 40, 255], 6);
  expect('jpeg, right block', image, 12, 3, [40, 40, 200, 255], 6);
});
// Two frames, red then blue: the first is the image.
load('two-frames.gif', {}, function (error, image) {
  check('gif decodes', error === null, error);
  size('gif size', image, 4, 4);
  expect('gif, its first frame', image, 2, 2, [255, 0, 0, 255]);
});

// Resampling. quadrants.png is 3000 x 2000: red, green above blue, white.
load('quadrants.png', { resizeWidth: 300 }, function (error, image) {
  size('resizeWidth alone keeps the proportions', image, 300, 200);
  expect('resized, red quadrant', image, 70, 45, [255, 0, 0, 255], 1);
  expect('resized, green quadrant', image, 230, 45, [0, 255, 0, 255], 1);
  expect('resized, blue quadrant', image, 70, 155, [0, 0, 255, 255], 1);
  expect('resized, white quadrant', image, 230, 155, [255, 255, 255, 255], 1);
  check('resized pixels', image.data.length === 300 * 200 * 4);
});
load('quadrants.png', { resizeHeight: 7 }, function (error, image) {
  // 3000 * 7 / 2000 = 10.5, rounded up.
  size('resizeHeight alone rounds the width up', image, 11, 7);
});
load(
  'quadrants.png',
  { resizeWidth: 64, resizeHeight: 10, resizeQuality: 'high' },
  function (error, image) {
    size('both sides are taken as given', image, 64, 10);
  },
);
// The rectangle is in source pixels and is cut before the resize: the
// middle 1000 x 1000 of the top half, half red and half green, to 100 x 50.
load(
  'quadrants.png',
  {
    x: 1000,
    y: 0,
    width: 1000,
    height: 1000,
    resizeWidth: 100,
    resizeHeight: 50,
    resizeQuality: 'medium',
  },
  function (error, image) {
    size('crop then resize', image, 100, 50);
    expect('crop then resize, red half', image, 20, 25, [255, 0, 0, 255], 1);
    expect('crop then resize, green half', image, 80, 25, [0, 255, 0, 255], 1);
  },
);
// Pixelated is the nearest pixel: each one twice as wide.
load(
  'colours.png',
  { resizeWidth: 8, resizeHeight: 2, resizeQuality: 'pixelated' },
  function (error, image) {
    size('pixelated', image, 8, 2);
    expect('pixelated, red', image, 1, 0, [255, 0, 0, 255]);
    expect('pixelated, green', image, 2, 0, [0, 255, 0, 255]);
    expect('pixelated, half-transparent red', image, 7, 0, [255, 0, 0, 128]);
  },
);
// edge.png is red at alphas 0 to 255, white where it is fully transparent.
// Resampled with colour multiplied by alpha, the white never shows: in
// premultiplied pixels red equals alpha and there is no green or blue, and
// in straight pixels any pixel opaque enough to tell is pure red.
['low', 'medium', 'high'].forEach(function (quality) {
  [true, false].forEach(function (premultiply) {
    load(
      'edge.png',
      {
        resizeWidth: 7,
        resizeHeight: 9,
        resizeQuality: quality,
        premultiply: premultiply,
      },
      function (error, image) {
        var name =
          'alpha edge, ' +
          quality +
          (premultiply ? ', premultiplied' : ', straight');
        size(name, image, 7, 9);
        var worst = 0;
        var where = '';
        for (var y = 0; y < image.height; y++) {
          for (var x = 0; x < image.width; x++) {
            var p = rgba(image, x, y);
            var off = premultiply
              ? Math.max(Math.abs(p[0] - p[3]), p[1], p[2])
              : p[3] < 128
                ? 0
                : Math.max(255 - p[0], p[1], p[2]);
            if (off > worst) {
              worst = off;
              where = x + ',' + y + ' ' + p.join(',');
            }
          }
        }
        check(
          name + ': within 2 levels of the premultiplied reference',
          worst <= 2,
          worst + ' at ' + where,
        );
      },
    );
  });
});
// Upscaling resamples too.
load('colours.png', { resizeWidth: 40 }, function (error, image) {
  size('upscaled', image, 40, 20);
  expect('upscaled, red corner', image, 0, 0, [255, 0, 0, 255], 2);
});

// orientation-6.jpg is stored 16 x 8, red left of blue, and tagged to be
// turned a quarter clockwise: 8 x 16, red above blue.
load('orientation-6.jpg', {}, function (error, image) {
  size('EXIF orientation applied by default', image, 8, 16);
  expect('oriented, red on top', image, 4, 3, [220, 30, 30, 255], 8);
  expect('oriented, blue below', image, 4, 12, [30, 30, 220, 255], 8);
});
load(
  'orientation-6.jpg',
  { imageOrientation: 'none' },
  function (error, image) {
    size('imageOrientation none keeps the stored pixels', image, 16, 8);
    expect('as stored, red on the left', image, 3, 4, [220, 30, 30, 255], 8);
    expect('as stored, blue on the right', image, 12, 4, [30, 30, 220, 255], 8);
  },
);
// The rectangle is in the oriented image: its top half is red.
load(
  'orientation-6.jpg',
  { x: 0, y: 0, width: 8, height: 8, imageOrientation: 'from-image' },
  function (error, image) {
    size('crop of the oriented image', image, 8, 8);
    expect(
      'crop of the oriented image is red',
      image,
      4,
      6,
      [220, 30, 30, 255],
      8,
    );
  },
);
// flipY: upside down, after the orientation.
load('colours.png', { imageOrientation: 'flipY' }, function (error, image) {
  expect('flipY, white first', image, 0, 0, [255, 255, 255, 255]);
  expect('flipY, red below', image, 0, 1, [255, 0, 0, 255]);
});
load(
  'orientation-6.jpg',
  { imageOrientation: 'flipY' },
  function (error, image) {
    size('flipY of an oriented image', image, 8, 16);
    expect('flipY, blue on top', image, 4, 3, [30, 30, 220, 255], 8);
  },
);

// Options it refuses, synchronously.
pending++;
read('colours.png', function (encoded) {
  [
    [{ resizeWidth: 0 }, /resize side/],
    [{ resizeHeight: -3 }, /resize side/],
    [{ resizeQuality: 'best' }, /resizeQuality/],
    [{ imageOrientation: 'sideways' }, /imageOrientation/],
    [{ width: 0, height: 2 }, /positive size/],
  ].forEach(function (pair) {
    var thrown = null;
    try {
      __solid.decodeImage(encoded, pair[0], function () {
        check(
          'refused options never call back',
          false,
          JSON.stringify(pair[0]),
        );
      });
    } catch (error) {
      thrown = error;
    }
    check(
      'refuses ' + JSON.stringify(pair[0]),
      thrown !== null && pair[1].test(thrown.message),
      thrown,
    );
  });
  finish();
});

// Cancelling: the callback never comes, whether the decode had started or
// not, and other decodes go on. Ids are numbers; an unknown one is ignored.
pending++;
read('solid-4096.png', function (encoded) {
  var ids = [];
  for (var i = 0; i < 6; i++) {
    ids.push(
      __solid.decodeImage(encoded, {}, function (error, image) {
        check('a cancelled decode calls back', false, error || image.width);
        if (image) image.close();
      }),
    );
  }
  check(
    'decodeImage returns distinct ids',
    ids.every(function (id, i) {
      return typeof id === 'number' && id > 0 && ids.indexOf(id) === i;
    }),
    ids.join(),
  );
  // Half before any can start, half while they run.
  for (var c = 0; c < 3; c++) __solid.cancelDecode(ids[c]);
  setTimeout(function () {
    for (var c = 3; c < 6; c++) __solid.cancelDecode(ids[c]);
    __solid.cancelDecode(123456789);
    pending++;
    var after = __solid.decodeImage(
      encoded,
      { resizeWidth: 16 },
      function (error, image) {
        size('a decode after cancelled ones', image, 16, 16);
        // Already called back: cancelling it now changes nothing.
        __solid.cancelDecode(after);
        check('its image is whole', image.data.length === 16 * 16 * 4);
        // The cancelled ones had their chance to call back.
        setTimeout(finish, 300);
      },
    );
    finish();
  }, 30);
});

// File reads have threads of their own: one queued after more large decodes
// than there are decode threads still completes before any of them.
pending++;
read('solid-4096.png', function (encoded) {
  var decoded = 0;
  for (var i = 0; i < 4; i++) {
    pending++;
    __solid.decodeImage(encoded, {}, function (error, image) {
      decoded++;
      image.close();
      finish();
    });
  }
  pending++;
  __solid.readText(__solid.appDir + '/timers.js', function (error, text) {
    check(
      'a file read does not wait for decodes',
      error === null && text.length > 0 && decoded === 0,
      decoded + ' decodes came first',
    );
    finish();
  });
  finish();
});

pending++;
__solid.decodeImage(
  new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
  {},
  function (error, image) {
    check(
      'bytes that are no image fail',
      error instanceof Error &&
        /Cannot decode the image/.test(error.message) &&
        error.reason === 'decode' &&
        image === undefined,
      error,
    );
    finish();
  },
);
// AVIF's signature: a format it knows and does not decode.
pending++;
__solid.decodeImage(
  new Uint8Array([
    0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66, 0, 0, 0, 0,
  ]),
  {},
  function (error) {
    check(
      'a format that is not decoded is unsupported',
      error instanceof Error && error.reason === 'unsupported',
      error && error.reason + ' ' + error.message,
    );
    finish();
  },
);
pending++;
__solid.readFile(
  __solid.appDir + '/fixtures/missing.png',
  function (error, data) {
    check(
      'a missing file fails',
      error instanceof Error &&
        /Cannot read .*missing\.png/.test(error.message) &&
        data === undefined,
      error,
    );
    finish();
  },
);
