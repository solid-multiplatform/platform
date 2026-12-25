// The overflow matrix on real text: every framework corpus entry's long
// variant (40-character words, 600-character messages, 50-item menus) at one
// profile, drawn by WebGL with MSDF text, audited at rest against
// tests/verify/burndown/overflow.json under the scope `<entry>@webgl-<profile>`
// (tests/verify/overflow-matrix.ts). jsdom measures little text; this is
// where text-overflow and text cut off by its panel are seen.
import { test } from 'vitest';
import { registerDefaultShaders } from '@solid-multiplatform/platform';
import { renderer, settle } from '../setup';
import { frameworkCorpus } from '../../verify/corpus/framework';
import { checkOverflowEntry } from '../../verify/overflow-matrix';
import type { ProfileId } from '../../verify/profiles';
import { browserBurnDownIo } from './browser-io';

/** One test per corpus entry at `id`: one file per profile, run in parallel. */
export function overflowTextMatrix(id: ProfileId): void {
  // As an app does: the theme's rounded and bordered surfaces.
  registerDefaultShaders(renderer);
  for (const entry of frameworkCorpus)
    test(`${entry.id} at ${id}`, async () => {
      await checkOverflowEntry(
        entry,
        [{ profiles: [id], variant: entry.text ? 'long' : 'default' }],
        {
          scope: (p) => `webgl-${p}`,
          settle,
          // The 1080p canvas stays; the content is laid out at the profile.
          fixedScene: true,
          io: browserBurnDownIo,
        },
      );
    });
}
