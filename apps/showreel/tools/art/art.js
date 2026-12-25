// The one drawing module of Showreel's generated art (design 5, 8.2). It runs
// in a browser page (tools/generate-media.mjs loads it into Chromium) and
// draws with Canvas 2D on an OffscreenCanvas. What to draw comes from the
// app's own table (src/data/art.ts): kind, palette, motif, text.
//
// The style is a festival-poster abstraction: flat fields in a two-tone
// palette (the key, a pale ink, and the key's deep shadow), one bold
// geometric motif per picture, a large edition numeral, and no title text on
// posters: titles are scene text, so 2,400 titles share a pool of 36
// posters. Display type (logos, top-10 numerals, the wordmark) is set in
// Raleway ExtraBold, baked into the pictures as a streaming service ships
// its title art. Flat fields and few edges also keep the JPEGs small.

/** The display face; `loadFont` registers it before anything is drawn. */
const FACE = 'Raleway';

/** Booth, the dark theme's background: what backdrops fade into. */
const BOOTH = [11, 13, 16];

const css = (rgba, alpha = 1) =>
  `rgba(${(rgba >>> 24) & 255}, ${(rgba >>> 16) & 255}, ${(rgba >>> 8) & 255}, ${alpha})`;

const booth = (alpha) =>
  `rgba(${BOOTH[0]}, ${BOOTH[1]}, ${BOOTH[2]}, ${alpha})`;

/** Mulberry32, as src/data/art.ts has it: the same id draws the same picture. */
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export async function loadFont(url) {
  const face = new FontFace(FACE, `url(${url})`, { weight: '800' });
  await face.load();
  document.fonts.add(face);
}

const disc = (ctx, x, y, r) => {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
};

/**
 * The motifs, each drawn in a 100 by 100 box (the caller scales it), in the
 * palette's ink and deep over a key field.
 */
const MOTIFS = {
  // An eclipse: the ink disc behind the deep one leaves a crescent.
  disc(ctx, p, rnd) {
    ctx.fillStyle = css(p.ink);
    disc(ctx, 50, 52, 38);
    ctx.fillStyle = css(p.deep);
    const a = rnd() * Math.PI * 2;
    disc(ctx, 50 + Math.cos(a) * 14, 52 + Math.sin(a) * 14, 33);
  },
  // A skyline of bars on one baseline.
  bars(ctx, p, rnd) {
    for (let i = 0; i < 6; i++) {
      const h = 30 + rnd() * 58;
      ctx.fillStyle = css(i % 2 === 0 ? p.ink : p.deep);
      ctx.fillRect(6 + i * 15, 96 - h, 11, h);
    }
  },
  // Concentric arcs from a corner.
  arcs(ctx, p, rnd) {
    const corner = rnd() < 0.5;
    const cx = corner ? 4 : 96;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, 100, 100);
    ctx.clip();
    ctx.lineWidth = 12;
    for (let i = 0; i < 4; i++) {
      ctx.strokeStyle = css(i % 2 === 0 ? p.ink : p.deep);
      ctx.beginPath();
      ctx.arc(cx, 98, 24 + i * 22, Math.PI, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  },
  // A diagonal split with a disc riding the edge.
  split(ctx, p, rnd) {
    const top = 10 + rnd() * 30;
    ctx.fillStyle = css(p.deep);
    ctx.beginPath();
    ctx.moveTo(0, 100);
    ctx.lineTo(100, top);
    ctx.lineTo(100, 100);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = css(p.ink);
    const x = 30 + rnd() * 30;
    disc(ctx, x, 100 - ((100 - top) * x) / 100, 15);
  },
  // A grid of dots with a few swollen ones.
  dots(ctx, p, rnd) {
    for (let row = 0; row < 4; row++)
      for (let col = 0; col < 4; col++) {
        const big = rnd() < 0.2;
        ctx.fillStyle = css(big ? p.deep : p.ink);
        disc(ctx, 17 + col * 22, 17 + row * 22, big ? 10 : 5.5);
      }
  },
  // A window of diagonal stripes over its own shadow.
  stripes(ctx, p, rnd) {
    const shift = 4 + rnd() * 6;
    ctx.fillStyle = css(p.deep);
    ctx.fillRect(14 + shift, 12 + shift, 70, 76);
    ctx.save();
    ctx.beginPath();
    ctx.rect(14, 12, 70, 76);
    ctx.clip();
    ctx.fillStyle = css(p.ink);
    for (let i = -5; i < 5; i++) {
      ctx.beginPath();
      ctx.moveTo(i * 24, 100);
      ctx.lineTo(i * 24 + 12, 100);
      ctx.lineTo(i * 24 + 112, 0);
      ctx.lineTo(i * 24 + 100, 0);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  },
};

/** Draws `motif` into the box (x, y, size) of the current space. */
function motif(ctx, spec, x, y, size) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 100, size / 100);
  MOTIFS[spec.motif](ctx, spec, random(hash(spec.id)));
  ctx.restore();
}

/** Sets the display face at `size` units, tracked by `tracking` em. */
function face(ctx, size, tracking = 0) {
  ctx.font = `800 ${size}px ${FACE}`;
  ctx.letterSpacing = `${size * tracking}px`;
}

/** The largest size, up to `max`, at which `text` is at most `width` wide. */
function fit(ctx, text, width, max, tracking = 0) {
  face(ctx, max, tracking);
  const measured = ctx.measureText(text).width;
  return measured <= width ? max : (max * width) / measured;
}

const DRAW = {
  // 100 x 150 units: the motif above, a rule, and the edition numeral.
  poster(ctx, spec) {
    ctx.fillStyle = css(spec.key);
    ctx.fillRect(0, 0, 100, 150);
    motif(ctx, spec, 8, 10, 84);
    ctx.fillStyle = css(spec.ink);
    ctx.fillRect(8, 106, 84, 0.8);
    face(ctx, 36, -0.02);
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(String(spec.index + 1).padStart(2, '0'), 7, 143);
    ctx.fillStyle = css(spec.deep);
    disc(ctx, 88, 134, 4);
  },
  // 160 x 90 units: the motif on the right, faded to Booth on the left
  // (where the billboard's text sits) and at the foot (where rails begin).
  backdrop(ctx, spec) {
    ctx.fillStyle = css(spec.key);
    ctx.fillRect(0, 0, 160, 90);
    motif(ctx, spec, 74, 2, 86);
    const left = ctx.createLinearGradient(0, 0, 104, 0);
    left.addColorStop(0, booth(0.96));
    left.addColorStop(0.45, booth(0.78));
    left.addColorStop(1, booth(0));
    ctx.fillStyle = left;
    ctx.fillRect(0, 0, 160, 90);
    const foot = ctx.createLinearGradient(0, 50, 0, 90);
    foot.addColorStop(0, booth(0));
    foot.addColorStop(1, booth(0.9));
    ctx.fillStyle = foot;
    ctx.fillRect(0, 50, 160, 40);
  },
  // 250 x 100 units, transparent: the title in capitals, one line or two,
  // and a bar of the key under it.
  logo(ctx, spec) {
    const text = spec.text.toUpperCase();
    const words = text.split(' ');
    const tracking = 0.04;
    let lines = [text];
    let size = fit(ctx, text, 236, 40, tracking);
    if (size < 28 && words.length > 1) {
      // Two lines, broken where they are most even.
      let best;
      for (let i = 1; i < words.length; i++) {
        const pair = [words.slice(0, i).join(' '), words.slice(i).join(' ')];
        face(ctx, 40, tracking);
        const wide = Math.max(...pair.map((l) => ctx.measureText(l).width));
        if (best === undefined || wide < best.wide) best = { pair, wide };
      }
      lines = best.pair;
      size = Math.min(34, (40 * 236) / best.wide);
    }
    face(ctx, size, tracking);
    ctx.fillStyle = css(spec.ink);
    ctx.textBaseline = 'alphabetic';
    const lead = size * 1.02;
    const block = lead * (lines.length - 1) + size * 0.72;
    const top = (86 - block) / 2;
    lines.forEach((line, i) =>
      ctx.fillText(line, 6, top + size * 0.72 + i * lead),
    );
    ctx.fillStyle = css(spec.key);
    ctx.fillRect(7, top + block + 7, 44, 4);
  },
  // 100 x 100 units: a portrait pictogram.
  avatar(ctx, spec) {
    ctx.fillStyle = css(spec.key);
    ctx.fillRect(0, 0, 100, 100);
    const rnd = random(hash(spec.id));
    ctx.fillStyle = css(spec.deep);
    ctx.beginPath();
    ctx.ellipse(50 + (rnd() - 0.5) * 8, 112, 44, 40, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = css(spec.ink);
    disc(ctx, 50 + (rnd() - 0.5) * 6, 44, 19);
  },
  // 50 x 100 units, transparent: the rank in the key, right-aligned on the
  // foot of the box, which sits beside its poster.
  numeral(ctx, spec) {
    const text = spec.text;
    const size = Math.min(118, fit(ctx, text, 48, 118, -0.06));
    face(ctx, size, -0.06);
    ctx.textAlign = 'right';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = css(spec.key);
    ctx.fillText(text, 49, 97);
  },
  // 250 x 50 units, transparent: the service's name in the key.
  wordmark(ctx, spec) {
    const text = spec.text.toUpperCase();
    const size = fit(ctx, text, 244, 40, 0.08);
    face(ctx, size, 0.08);
    ctx.textBaseline = 'middle';
    ctx.fillStyle = css(spec.key);
    ctx.fillText(text, 3, 26);
  },
};

/** The unit box each kind is drawn in. */
const BOX = {
  poster: [100, 150],
  backdrop: [160, 90],
  logo: [250, 100],
  avatar: [100, 100],
  numeral: [50, 100],
  wordmark: [250, 50],
};

const base64 = (bytes) => {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
};

/**
 * A JPEG as Chromium encodes it, as base64; for a PNG, the raw RGBA pixels
 * (unpremultiplied), which the generator encodes itself with the smallest
 * form a file can take (Chromium's encoder favours speed over size).
 */
async function encode(canvas, format) {
  if (format === 'png') {
    const ctx = canvas.getContext('2d');
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return base64(new Uint8Array(data.buffer));
  }
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
  return base64(new Uint8Array(await blob.arrayBuffer()));
}

/** `spec` drawn `width` pixels wide, as base64: a JPEG, or RGBA pixels for a PNG. */
export async function render(spec, width) {
  const height = Math.round(width / spec.aspect);
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const [w, h] = BOX[spec.kind];
  ctx.scale(width / w, height / h);
  DRAW[spec.kind](ctx, spec);
  return encode(canvas, spec.format);
}

/**
 * Frame `frame` of the test clip, as base64 RGBA pixels: a backdrop's field with
 * a disc that crosses it, bars that breathe, a progress rule and a
 * timecode, so a screenshot says how far playback got.
 */
export async function renderClipFrame(
  palette,
  frame,
  fps,
  seconds,
  width,
  height,
) {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.scale(width / 160, height / 90);
  const t = frame / fps;
  ctx.fillStyle = css(palette.key);
  ctx.fillRect(0, 0, 160, 90);
  ctx.fillStyle = css(palette.deep);
  for (let i = 0; i < 8; i++) {
    const h = 14 + 10 * (1 + Math.sin(t * 1.6 + i * 0.8));
    ctx.fillRect(6 + i * 19, 84 - h, 12, h);
  }
  ctx.fillStyle = css(palette.ink);
  disc(ctx, 24 + (112 * t) / seconds, 34 + 8 * Math.sin((t * Math.PI) / 4), 16);
  ctx.fillRect(0, 87.6, (160 * frame) / (fps * seconds - 1), 2.4);
  face(ctx, 5.4, 0.12);
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('SHOWREEL TEST CLIP', 6, 10);
  const s = Math.floor(t);
  const f = frame % fps;
  // The timecode, top right, clear of the bars.
  face(ctx, 7, 0.04);
  ctx.textAlign = 'right';
  ctx.fillText(`00:0${s}:${String(f).padStart(2, '0')}`, 154, 11);
  return encode(canvas, 'png');
}
