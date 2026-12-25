// Platform fidelity over the framework corpus in jsdom: what a platform asks
// of a screen beyond fitting it, with the platform's own numbers
// (reference/platform-metrics.mjs, each cited):
//
// - small-target: at every touch profile no pointer target is narrower or
//   shorter than the platform's least target (44 pt on iOS, 48 dp on
//   Android);
// - title-safe: at the TV profiles, text and pointer targets stay inside
//   the platform's safe margins: the Android TV guide's 5% at
//   tv-1080-android, and tvOS's 60/80 pt safe insets at tv-1080-apple, which
//   the profile publishes as the host does so the layout can keep to them.
//   Roku (tv-1080) has two zones: text stays inside title safe (1534x866 of
//   1920x1080), and
// - action-safe: everything else, so every pointer target, inside action
//   safe (1726x970).
//
// Every entry in its default variant, at rest, against burndown/fidelity.json
// (strict both ways). The overflow matrix (overflow-matrix-*.test.tsx) owns
// the other rules; this file turns them off. jsdom does not measure text: a
// target sized by its label is judged at the size the layout gives it here.
import * as v from 'vitest';
import type { OverflowAuditOptions } from '@solid-multiplatform/platform';
import { expectBurnDown } from './burndown.mjs';
import { frameworkCorpus } from './corpus/framework.tsx';
import type { CorpusEntry } from './corpus/index.ts';
import { overflowKeys, runOverflowMatrix } from './overflow.ts';
import { metric, zoneInsets } from './reference/platform-metrics.mjs';
import {
  PROFILES,
  profile,
  type Edges,
  type Profile,
  type ProfileId,
} from './profiles.ts';
import '../setup.ts';

type Rules = NonNullable<OverflowAuditOptions['rules']>;
const ONLY_UNSAFE: Rules = {
  'cut-off': false,
  spill: false,
  'text-overflow': false,
};
const ONLY_SMALL: Rules = { ...ONLY_UNSAFE, unsafe: false };

/** One fidelity pass: profiles, the rule's name in the keys, the audit. */
interface Pass {
  profiles: readonly Profile[];
  rule: 'small-target' | 'title-safe' | 'action-safe';
  rules: Rules;
  /** Judge only the texts, or only the pointer targets. Default both. */
  only?: 'text' | 'target';
  minTarget?: number;
  safe?: (p: Profile) => Edges;
}

const touch = (target: 'ios' | 'android') =>
  PROFILES.filter((p) => p.input === 'touch' && p.target === target);
const tvos = metric('tvos', 'safeInsets') as Edges;
const overscan = metric('androidTv', 'overscan') as number;

const PASSES: readonly Pass[] = [
  {
    profiles: touch('ios'),
    rule: 'small-target',
    rules: ONLY_SMALL,
    minTarget: metric('ios', 'minTarget') as number,
  },
  {
    profiles: touch('android'),
    rule: 'small-target',
    rules: ONLY_SMALL,
    minTarget: metric('android', 'minTarget') as number,
  },
  {
    profiles: [profile('tv-1080')],
    rule: 'title-safe',
    rules: ONLY_UNSAFE,
    only: 'text',
    safe: (p) => zoneInsets(metric('roku', 'titleSafe'), p.width, p.height),
  },
  {
    profiles: [profile('tv-1080')],
    rule: 'action-safe',
    rules: ONLY_UNSAFE,
    only: 'target',
    safe: (p) => zoneInsets(metric('roku', 'actionSafe'), p.width, p.height),
  },
  {
    profiles: [profile('tv-1080-android')],
    rule: 'title-safe',
    rules: ONLY_UNSAFE,
    safe: (p) => ({
      top: p.height * overscan,
      right: p.width * overscan,
      bottom: p.height * overscan,
      left: p.width * overscan,
    }),
  },
  {
    // tvOS reports its safe area to the app: the layout sees it too.
    profiles: [{ ...profile('tv-1080-apple'), safe: tvos }],
    rule: 'title-safe',
    rules: ONLY_UNSAFE,
    safe: () => tvos,
  },
];

async function checkFidelity(entry: CorpusEntry): Promise<void> {
  const scopes: string[] = [];
  const keys: string[] = [];
  const lines = new Map<string, string>();
  for (const pass of PASSES) {
    const reports = await runOverflowMatrix(entry, pass.profiles, {
      animations: false,
      rules: pass.rules,
      minTarget: pass.minTarget,
      safe: pass.safe,
    });
    for (const [id, audited] of reports) {
      const report = {
        ...audited,
        findings: audited.findings.filter(
          (f) =>
            pass.only === undefined ||
            (f.node._type === 'textNode') === (pass.only === 'text'),
        ),
      };
      scopes.push(`${entry.id}@${id}:${pass.rule}:`);
      // The audit names the escape `unsafe`; the key says from which area.
      for (const key of overflowKeys(entry.id, id, report))
        keys.push(key.replace(`@${id}:unsafe:`, `@${id}:${pass.rule}:`));
      for (const f of report.findings)
        lines.set(
          `${entry.id}@${id}:${pass.rule}:${f.path}`,
          `${f.label} ${Math.round(f.rect.width)}x${Math.round(f.rect.height)} at ${Math.round(f.rect.x)},${Math.round(f.rect.y)}, by ${JSON.stringify(f.by)}`,
        );
    }
  }
  try {
    await expectBurnDown('fidelity', scopes, keys);
  } catch (error) {
    const listed = (error as Error).message
      .split('\n')
      .filter((line) => line.startsWith('  + '))
      .map((line) => line.slice(4));
    throw new Error(
      (error as Error).message +
        (listed.length > 0
          ? `\nThe unexpected findings:\n  ${listed.map((k) => `${k}: ${lines.get(k) ?? ''}`).join('\n  ')}`
          : ''),
    );
  }
}

v.test('the passes cover the profiles the platforms name', () => {
  const ids = (rule: Pass['rule']): ProfileId[] =>
    PASSES.filter((p) => p.rule === rule).flatMap((p) =>
      p.profiles.map((q) => q.id),
    );
  v.expect(ids('small-target').sort()).toEqual(
    PROFILES.filter((p) => p.input === 'touch')
      .map((p) => p.id)
      .sort(),
  );
  v.expect(ids('title-safe')).toEqual([
    'tv-1080',
    'tv-1080-android',
    'tv-1080-apple',
  ]);
  v.expect(ids('action-safe')).toEqual(['tv-1080']);
  // Roku's zone at 1920x1080, as its documentation draws it.
  v.expect(zoneInsets(metric('roku', 'titleSafe'), 1920, 1080)).toEqual({
    top: 106,
    right: 194,
    bottom: 108,
    left: 192,
  });
});

for (const entry of frameworkCorpus)
  v.test(entry.id, { timeout: 30_000 }, async () => {
    await checkFidelity(entry);
  });
