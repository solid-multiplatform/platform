/**
 * No route overflows at any size (design I1): every entry of the route
 * corpus (tests/routes.corpus.tsx: each route's sample, every lab, the
 * scrolled end of each long screen, the overlays a lab opens), under the
 * chrome its target builds with, at every verify profile, through verify's
 * `runOverflowMatrix` with animations off (the rest state, at once).
 *
 * A finding is a failure. One whose cause is a framework default is listed
 * in `framework` below with the owning track's finding id and runs as
 * `it.fails`: strict both ways, the owner's fix turns it red.
 *
 * jsdom measures no text, so the audit sees text boxes, not ink: a text
 * whose bound came out negative (a contained text in a content-sized row
 * takes its bound from a parent that has none) draws its whole line past
 * the edge on a real backend, so a negative box is a finding here too. Real
 * text is audited in Chromium and Firefox at the core profiles
 * (tests/web.e2e.mjs) and on devices by the smoke tour's `audit` step.
 */
import * as v from 'vitest';
import {
  formatOverflowFinding,
  isElementNode,
  rootNode,
  type ElementNode,
} from '@solid-multiplatform/platform';
import { PROFILES } from '../../../../packages/platform/tests/verify/profiles';
import { runOverflowMatrix } from '../../../../packages/platform/tests/verify/overflow';
import { routeCorpus, type RouteEntry } from '../routes.corpus';
import '../../../../packages/platform/tests/setup';

/**
 * Entries whose findings a framework default causes, by entry id, with the
 * owning track's finding id. Empty: none today.
 */
const framework: Readonly<Record<string, string>> = {};

/** Texts whose box is negative or, when contained, empty. */
function unboundedTexts(): string[] {
  const out: string[] = [];
  const walk = (node: ElementNode) => {
    if (node._type === 'textNode') {
      const text = (node as unknown as { getText(): string }).getText();
      const width = node.width ?? 0;
      const contained = node.contain === 'width' || node.contain === 'both';
      if (text !== '' && (width < 0 || (contained && width <= 0)))
        out.push(`"${text}" is ${width} wide`);
    }
    for (const child of node.children) if (isElementNode(child)) walk(child);
  };
  walk(rootNode);
  return out;
}

/** Every profile's findings and unbounded texts for one entry; empty when clean. */
async function overflowOf(
  entry: RouteEntry,
): Promise<Record<string, string[]>> {
  const found: Record<string, string[]> = {};
  for (const p of PROFILES) {
    let texts: string[] = [];
    const reports = await runOverflowMatrix(
      {
        id: entry.id,
        mount: () => entry.mount(),
        async act() {
          await entry.act();
          texts = unboundedTexts();
        },
      },
      [p],
      { animations: false },
    );
    const lines = [
      ...reports.get(p.id)!.findings.map(formatOverflowFinding),
      ...texts,
    ];
    if (lines.length > 0) found[p.id] = lines;
  }
  return found;
}

for (const entry of routeCorpus) {
  const owner = framework[entry.id];
  const run = owner === undefined ? v.test : v.test.fails;
  run(
    owner === undefined ? entry.id : `${owner}: ${entry.id}`,
    { timeout: 60_000 },
    async () => {
      v.expect(await overflowOf(entry)).toEqual({});
    },
  );
}
