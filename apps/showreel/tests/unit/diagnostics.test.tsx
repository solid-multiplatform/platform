/**
 * The Diagnostics lab (design 10): one card per staged poster width, each
 * as large as what it shows. The frame around a poster is a flex box, so it
 * hugs the poster and its padding; a plain view would take its parent's
 * size instead and paint a slab a whole screen tall, pushing the poster's
 * status off the screen. Checked at a phone, a desktop window and a TV.
 */
import * as v from 'vitest';
import * as shared from '../../src/shell/Chrome';
import * as tv from '../../src/shell/Chrome.tv';
import { ART_KINDS } from '../../src/data/art';
import { mountShell, profile, until, type Profile } from './harness';

const cases: [string, Profile, typeof shared][] = [
  ['phone', profile('phone'), shared],
  ['desktop', profile('desktop'), shared],
  ['tv', profile('tv-1080'), tv],
];

for (const [name, at, variant] of cases)
  v.test(`${name}: each poster card hugs its poster`, async () => {
    const app = mountShell(variant, {
      profile: at,
      initial: '/lab/diagnostics',
    });
    try {
      await until(() => app.node('diagnostics.art.160.frame') !== undefined);
      for (const width of ART_KINDS.poster.widths) {
        const id = 'diagnostics.art.' + width;
        const image = app.node(id + '.image')!.rect;
        const frame = app.node(id + '.frame')!.rect;
        const card = app.node(id + '.card')!.rect;
        const status = app.node(id)!.rect;
        // The frame is the poster and an even padding round it.
        const pad = image[0] - frame[0];
        v.expect(pad, id).toBeGreaterThan(0);
        v.expect(image[1] - frame[1], id).toBeCloseTo(pad);
        v.expect(frame[2], id).toBeCloseTo(image[2] + 2 * pad);
        v.expect(frame[3], id).toBeCloseTo(image[3] + 2 * pad);
        // The status sits right under the frame, and the card is far
        // shorter than the screen.
        v.expect(status[1], id).toBeGreaterThan(frame[1] + frame[3]);
        v.expect(status[1] - (frame[1] + frame[3]), id).toBeLessThan(
          frame[3] / 2,
        );
        v.expect(card[3], id).toBeLessThan(at.height / 2);
      }
    } finally {
      app.dispose();
    }
  });
