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
import type { JSX } from 'solid-js';
import {
  auditOverflow,
  Config,
  formatOverflowFinding,
  rootNode,
  type ElementNode,
  type OverflowAuditOptions,
  type OverflowReport,
} from '@solid-multiplatform/platform';
import { viewport } from '../../src/sdk/viewport.ts';
import { mountEntry } from './corpus/index.ts';
import {
  applyProfile,
  CORE_PROFILES,
  safeAreaOf,
  type Edges,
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
  /** The platform's least target (44 on iOS, 48 on Android): turns on `small-target`. */
  minTarget?: number;
  /** Where text and targets must stay; default the profile's safe area (`safeAreaOf`). */
  safe?: Edges;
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
    safe: o.safe ?? (p === undefined ? current.insets.safeArea : safeAreaOf(p)),
    rules: o.rules,
    tolerance: o.tolerance,
    minTarget: o.minTarget,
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

export interface OverflowMatrixOptions {
  variant?: 'default' | 'long';
  textScale?: number;
  /**
   * false: `Config.animationsEnabled` is off while the entry is shown (the
   * motion policy's 'off'), so every ui and scroll run lands on its target
   * at once, the audit sees the rest state, and its keys never depend on
   * timing. Reduced Motion does not do this: scroll runs keep running under
   * it. A gesture run (a fling) still runs; its entry's act waits for it.
   * The corpus matrix sets it; default true.
   */
  animations?: boolean;
  /** Describe each profile's size without resizing the scene (`applyProfile`). */
  fixedScene?: boolean;
  rules?: OverflowAuditOptions['rules'];
  /** `auditScreen`'s: the least target at every profile of the run. */
  minTarget?: number;
  /** `auditScreen`'s `safe` at each profile (a platform's title-safe zone). */
  safe?: (p: Profile) => Edges;
  settle?: () => Promise<void>;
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
  o: OverflowMatrixOptions = {},
): Promise<Map<ProfileId, OverflowReport>> {
  const settle = o.settle ?? twoTasks;
  const reports = new Map<ProfileId, OverflowReport>();
  const animations = Config.animationsEnabled;
  for (const p of profiles) {
    const restore = applyProfile(p, {
      textScale: o.textScale,
      fixedScene: o.fixedScene,
    });
    if (o.animations === false) Config.animationsEnabled = false;
    let unmount: (() => void) | undefined;
    try {
      unmount = mountEntry(entry, o.variant ?? 'default');
      await settle();
      if (entry.act !== undefined) {
        await entry.act();
        await settle();
      }
      reports.set(
        p.id,
        auditScreen({
          profile: p,
          rules: o.rules,
          minTarget: o.minTarget,
          safe: o.safe?.(p),
        }),
      );
    } finally {
      // Disposes and removes what the entry left at the root (the unit
      // project shares one scene).
      unmount?.();
      Config.animationsEnabled = animations;
      restore();
    }
  }
  return reports;
}

/**
 * The burn-down scope of one matrix run: `<prefix><profile>[-long][-x<scale>]`
 * (`phone`, `phone-long-x2`, `webgl-tv-1080`).
 */
export function matrixScope(
  profileId: ProfileId,
  o: { variant?: 'default' | 'long'; textScale?: number; prefix?: string } = {},
): string {
  const long = o.variant === 'long' ? '-long' : '';
  const scale =
    o.textScale !== undefined && o.textScale !== 1 ? `-x${o.textScale}` : '';
  return `${o.prefix ?? ''}${profileId}${long}${scale}`;
}
