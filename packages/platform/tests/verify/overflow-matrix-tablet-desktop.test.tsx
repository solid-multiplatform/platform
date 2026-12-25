// The overflow matrix over the framework corpus in jsdom at the tablet (768x1024) and the odd desktop window (1003x631):
// every entry in its default and long variants, audited at rest against
// burndown/overflow.json (tests/verify/overflow-matrix.ts). One file per
// profile family, so the families run in parallel. jsdom measures little
// text: tests/webgl/verify/overflow-text-matrix-*.test.tsx audit real text.
import * as v from 'vitest';
import { frameworkCorpus } from './corpus/framework.tsx';
import { checkOverflowEntry, matrixRuns } from './overflow-matrix.ts';
import type { ProfileId } from './profiles.ts';
import '../setup.ts';

const PROFILES: readonly ProfileId[] = ['tablet', 'desktop-odd'];
const SCALED: readonly ProfileId[] = [];

for (const entry of frameworkCorpus)
  v.test(entry.id, { timeout: 30_000 }, async () => {
    await checkOverflowEntry(entry, matrixRuns(entry, PROFILES, SCALED));
  });
