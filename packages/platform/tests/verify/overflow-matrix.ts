/**
 * The overflow matrix over the framework corpus: each entry mounted at a set
 * of viewport profiles, in its default and long variants and, for an entry
 * with text, at text scale 2, audited at rest and checked against
 * burndown/overflow.json (strict both ways). The jsdom files
 * (tests/verify/overflow-matrix-*.test.tsx) and the Chromium files
 * (tests/webgl/verify/overflow-text-matrix-*.test.tsx) run it; one file per
 * profile family, so vitest runs them in parallel.
 *
 * Scopes are `<entry>@<profile>[-long][-x2]` in jsdom and
 * `<entry>@webgl-<profile>` in Chromium. scripts/lab/README-verify.md
 * ("The overflow matrix workflow") says how to read and burn down a failure.
 */
import { formatOverflowFinding } from '@solid-multiplatform/platform';
import { expectBurnDown, type BurnDownIo } from './burndown.mjs';
import type { CorpusEntry, Variant } from './corpus/index.ts';
import { matrixScope, overflowKeys, runOverflowMatrix } from './overflow.ts';
import { profile, type ProfileId } from './profiles.ts';

/** One pass of an entry: these profiles, this variant, this text scale. */
export interface MatrixRun {
  profiles: readonly ProfileId[];
  variant: Variant;
  textScale?: number;
}

/**
 * The passes of `entry`: every profile in the default variant and, for an
 * entry with text, in the long variant and at text scale 2 at `scaled` in
 * both variants. An entry without text has no long content.
 */
export function matrixRuns(
  entry: CorpusEntry,
  profiles: readonly ProfileId[],
  scaled: readonly ProfileId[] = [],
): MatrixRun[] {
  const runs: MatrixRun[] = [{ profiles, variant: 'default' }];
  if (!entry.text) return runs;
  runs.push({ profiles, variant: 'long' });
  if (scaled.length > 0)
    runs.push(
      { profiles: scaled, variant: 'default', textScale: 2 },
      { profiles: scaled, variant: 'long', textScale: 2 },
    );
  return runs;
}

/**
 * Runs `entry`'s passes and checks the keys they produce against the
 * overflow burn-down, within exactly the scopes that ran. A failure lists the
 * unexpected and fixed keys, the commands to run, and each unexpected key's
 * findings with their numbers.
 */
export async function checkOverflowEntry(
  entry: CorpusEntry,
  runs: readonly MatrixRun[],
  o: {
    /** A run's scope at a profile; default `matrixScope` (`phone-long-x2`). */
    scope?: (id: ProfileId, run: MatrixRun) => string;
    settle?: () => Promise<void>;
    /** `applyProfile`'s: true for a renderer that cannot resize (WebGL tests). */
    fixedScene?: boolean;
    io?: BurnDownIo;
  } = {},
): Promise<void> {
  const scopeOf =
    o.scope ??
    ((id: ProfileId, run: MatrixRun) =>
      matrixScope(id, { variant: run.variant, textScale: run.textScale }));
  const scopes: string[] = [];
  const keys: string[] = [];
  const findings = new Map<string, string[]>();
  for (const run of runs) {
    const reports = await runOverflowMatrix(entry, run.profiles.map(profile), {
      variant: run.variant,
      textScale: run.textScale,
      // The rest state, at once: the audit's keys never wait on motion.
      reducedMotion: true,
      fixedScene: o.fixedScene,
      settle: o.settle,
    });
    for (const [id, report] of reports) {
      const scope = scopeOf(id, run);
      scopes.push(`${entry.id}@${scope}:`);
      keys.push(...overflowKeys(entry.id, scope, report));
      for (const f of report.findings) {
        const key = `${entry.id}@${scope}:${f.rule}:${f.path}`;
        const lines = findings.get(key) ?? [];
        lines.push(formatOverflowFinding(f));
        findings.set(key, lines);
      }
    }
  }
  try {
    await expectBurnDown('overflow', scopes, keys, o.io);
  } catch (error) {
    const message = (error as Error).message;
    const listed = new Set(
      message
        .split('\n')
        .filter((line) => line.startsWith('  + '))
        .map((line) => line.slice(4)),
    );
    const unexpected = [...findings]
      .filter(([key]) => listed.has(key))
      .map(([key, lines]) => `${key}\n    ${lines.join('\n    ')}`);
    throw new Error(
      message +
        (unexpected.length > 0
          ? `\nThe unexpected findings:\n  ${unexpected.join('\n  ')}`
          : ''),
    );
  }
}
