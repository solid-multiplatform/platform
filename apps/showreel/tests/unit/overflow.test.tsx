/**
 * No route overflows at any size (design I1): every route's sample path,
 * under the chrome its target builds with, at every verify profile, passes
 * the overflow audit, and no text is given a box it cannot be drawn in.
 *
 * jsdom measures no text, so the audit sees text boxes, not ink: a text
 * whose bound came out negative (a contained text in a content-sized row
 * takes its bound from a parent that has none) draws its whole line past
 * the edge on a real backend, so a negative box is a finding here too.
 */
import * as v from 'vitest';
import {
  formatOverflowFinding,
  isElementNode,
  rootNode,
  type ElementNode,
} from '@solid-multiplatform/platform';
import type { PlatformTarget } from '@solid-multiplatform/platform/capabilities';
import { PROFILES } from '../../../../packages/platform/tests/verify/profiles';
import { auditScreen } from '../../../../packages/platform/tests/verify/overflow';
import * as shared from '../../src/shell/Chrome';
import * as ios from '../../src/shell/Chrome.ios';
import * as desktop from '../../src/shell/Chrome.desktop';
import * as tv from '../../src/shell/Chrome.tv';
import * as appleTv from '../../src/shell/Chrome.apple-tv';
import type { ChromeVariant } from '../../src/shell/nav';
import { routes } from '../../src/routes';
import { mountShell, settle, until } from './harness';

/** The Chrome each target builds with (`solid-platform explain <t> shell/Chrome`). */
const chromeOf: Record<PlatformTarget, ChromeVariant> = {
  web: shared,
  android: shared,
  ios,
  desktop,
  roku: tv,
  'android-tv': tv,
  tizen: tv,
  webos: tv,
  vizio: tv,
  ps4: tv,
  'apple-tv': appleTv,
} as Record<PlatformTarget, ChromeVariant>;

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

for (const p of PROFILES)
  v.describe(`${p.id} (${p.width}x${p.height}, ${p.target})`, () => {
    for (const route of routes)
      v.test(route.sample, async () => {
        const mounted = mountShell(chromeOf[p.target], {
          profile: p,
          initial: route.sample,
        });
        try {
          await until(() => mounted.node('screen:' + route.id) !== undefined);
          await settle(20);
          const report = auditScreen({ profile: p });
          v.expect(report.findings.map(formatOverflowFinding)).toEqual([]);
          v.expect(unboundedTexts()).toEqual([]);
        } finally {
          mounted.dispose();
        }
      });
  });
