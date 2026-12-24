/**
 * The overflow invariant for tests: no visible text, pointer target or image
 * escapes its clip, its panel or the safe area, and no text is drawn wider
 * than its box (src/core/overflowAudit.ts has the rules).
 *
 *   expectNoOverflow({ profile: profile('phone') })   // after mounting and settling
 *
 * Works in jsdom (unit tests, where text is unmeasured) and in Chromium
 * (tests/webgl, real text). scripts/lab/README-verify.md has the playbook.
 */
import { createRoot, type JSX } from 'solid-js';
import {
  auditOverflow,
  formatOverflowFinding,
  insert,
  isElementNode,
  rootNode,
  type ElementNode,
  type OverflowAuditOptions,
  type OverflowReport,
} from '@solid-multiplatform/platform';
import { viewport } from '../../src/sdk/viewport.ts';
import {
  applyProfile,
  CORE_PROFILES,
  safeAreaOf,
  type Profile,
  type ProfileId,
} from './profiles.ts';

export interface AuditScreenOptions {
  /** The profile the scene is shown at (applyProfile); default the current viewport. */
  profile?: Profile;
  /** Default the scene root. */
  root?: ElementNode;
  rules?: OverflowAuditOptions['rules'];
  tolerance?: number;
}

/** Audits the mounted scene at rest. */
export function auditScreen(o: AuditScreenOptions = {}): OverflowReport {
  const p = o.profile;
  const current = viewport();
  return auditOverflow(o.root ?? rootNode, {
    viewport: {
      x: 0,
      y: 0,
      width: p?.width ?? current.width,
      height: p?.height ?? current.height,
    },
    safe: p === undefined ? current.insets.safeArea : safeAreaOf(p),
    rules: o.rules,
    tolerance: o.tolerance,
  });
}

/** Throws with one line per finding when the scene overflows. */
export function expectNoOverflow(o: AuditScreenOptions = {}): void {
  const { findings } = auditScreen(o);
  if (findings.length === 0) return;
  const at = o.profile === undefined ? '' : ` at ${o.profile.id}`;
  throw new Error(
    `${findings.length} overflow finding${findings.length === 1 ? '' : 's'}${at}:\n` +
      findings.map(formatOverflowFinding).join('\n'),
  );
}

/**
 * The burn-down keys of a report: `<entry>@<scope>:<rule>:<path>`, unique and
 * sorted. No measured numbers, so a finding that grows keeps its key.
 */
export function overflowKeys(
  entryId: string,
  scope: string,
  report: OverflowReport,
): string[] {
  const keys = new Set<string>();
  for (const f of report.findings)
    keys.add(`${entryId}@${scope}:${f.rule}:${f.path}`);
  return [...keys].sort();
}

/** A screen the matrix mounts (the corpus entries have this shape). */
export interface OverflowEntry {
  id: string;
  mount(variant: 'default' | 'long'): JSX.Element;
  /** Open the overlay, press keys: what puts the screen in the state to audit. */
  act?(): Promise<void>;
}

const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const twoTasks = async () => {
  await nextTask();
  await nextTask();
};

/**
 * Mounts `entry` at each profile, settles, audits and unmounts. `settle`
 * defaults to two macrotasks (jsdom); pass tests/webgl/setup.ts's `settle`
 * in Chromium.
 */
export async function runOverflowMatrix(
  entry: OverflowEntry,
  profiles: readonly Profile[] = CORE_PROFILES,
  o: {
    variant?: 'default' | 'long';
    textScale?: number;
    rules?: OverflowAuditOptions['rules'];
    settle?: () => Promise<void>;
  } = {},
): Promise<Map<ProfileId, OverflowReport>> {
  const settle = o.settle ?? twoTasks;
  const reports = new Map<ProfileId, OverflowReport>();
  for (const p of profiles) {
    const restore = applyProfile(p, { textScale: o.textScale });
    const before = new Set(rootNode.children);
    let dispose: (() => void) | undefined;
    try {
      dispose = createRoot((done) => {
        insert(rootNode, () => entry.mount(o.variant ?? 'default'));
        return done;
      });
      await settle();
      if (entry.act !== undefined) {
        await entry.act();
        await settle();
      }
      reports.set(p.id, auditScreen({ profile: p, rules: o.rules }));
    } finally {
      dispose?.();
      // Disposing leaves the nodes in the scene (the unit project shares it).
      for (const child of [...rootNode.children]) {
        if (before.has(child)) continue;
        rootNode.removeChild(child);
        if (isElementNode(child)) child.destroy();
      }
      restore();
    }
  }
  return reports;
}
