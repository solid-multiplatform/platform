/**
 * Tours (design 7.5): scripted walks the app runs on itself from a launch
 * parameter (`tour=smoke`), the same way on every target, reporting on the
 * line protocol. Each step goes through the same commands a driver sends
 * (automation/commands.ts) and is answered by one APP_RESULT line named
 * `<tour>/<case>/<step>`; the tour ends with one APP_DONE naming the cases
 * that failed and those that ran on a route still marked pending.
 *
 * A tour uses timers only while it runs: the commands' `waitIdle`, and the
 * hold after each `mark` that keeps the scene still for a screenshot.
 */
import type { Commands, CommandResult, MappedKey } from './commands';
import type { LaunchParams } from './launch';
import type { Protocol } from './protocol';
import { snapshot, type SnapNode } from './snapshot';
import { pendingOf, routes as appRoutes, type RouteDef } from '../routes';
import type { Router } from '../shell/router';

export type Step =
  | { do: 'go'; route: string }
  | { do: 'press'; key: MappedKey; times?: number }
  | { do: 'tap'; id: string }
  | { do: 'waitIdle'; ms?: number }
  | { do: 'snapshot' }
  | { do: 'mark'; name: string }
  | {
      do: 'expect';
      /** The current route's id. */
      route?: string;
      /** The id that has focus. */
      focus?: string;
      /** Some node with an id has focus, and some of it can be seen. */
      focusVisible?: boolean;
      /** Ids that must be on screen. */
      visible?: readonly string[];
    };

/** A named run of steps: one route's visit, one case of a lab. */
export interface TourCase {
  name: string;
  steps: readonly Step[];
}

export interface Tour {
  name: string;
  cases(params: LaunchParams, routes: readonly RouteDef[]): TourCase[];
}

export interface TourResult {
  ok: boolean;
  /** `<tour>/<case>` of every case with a failed step. */
  failed: string[];
  /** `<tour>/<case>` of every case whose route is still a placeholder. */
  pending: string[];
}

export interface TourContext {
  commands: Commands;
  protocol: Protocol;
  router: Router;
  routes?: readonly RouteDef[];
  /** Holds the tour still (after a mark); a timer by default. */
  hold?: (ms: number) => Promise<void>;
  /** Read before each step: a stopped tour ends where it is, reporting nothing more. */
  stopped?: () => boolean;
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Checks an `expect` step against the scene as it is now. */
export function check(
  step: Extract<Step, { do: 'expect' }>,
  router: Router,
  nodes: readonly SnapNode[] = snapshot(),
): CommandResult {
  const current = router.current();
  const focused = nodes.find((node) => node.focused);
  const pending = pendingOf(current);
  const data = {
    route: current.def.id,
    path: current.path,
    focus: focused?.id,
    status: pending === undefined ? 'ready' : 'pending',
    ...(pending !== undefined && { pending }),
  };
  const fail = (reason: string): CommandResult => ({ ok: false, reason, data });
  if (step.route !== undefined && current.def.id !== step.route)
    return fail(`route is ${current.def.id}, expected ${step.route}`);
  if (step.focus !== undefined && focused?.id !== step.focus)
    return fail(
      `focus is on ${focused?.id ?? 'nothing'}, expected ${step.focus}`,
    );
  if (step.focusVisible === true) {
    if (focused === undefined) return fail('nothing with an id has focus');
    if (!focused.visible)
      return fail(`${focused.id} has focus but cannot be seen`);
  }
  for (const id of step.visible ?? []) {
    const node = nodes.find((entry) => entry.id === id);
    if (node === undefined) return fail(`no node ${id}`);
    if (!node.visible) return fail(`${id} cannot be seen`);
  }
  return { ok: true, data };
}

export async function runTour(
  tour: Tour,
  params: LaunchParams,
  context: TourContext,
): Promise<TourResult> {
  const { commands, protocol, router } = context;
  const hold = context.hold ?? sleep;
  const failed: string[] = [];
  const pending: string[] = [];
  const stopped = () => context.stopped?.() === true;
  for (const entry of tour.cases(params, context.routes ?? appRoutes)) {
    const name = tour.name + '/' + entry.name;
    const seen = new Map<string, number>();
    let ok = true;
    let waiting = false;
    for (const step of entry.steps) {
      if (stopped()) return { ok: false, failed, pending };
      const count = (seen.get(step.do) ?? 0) + 1;
      seen.set(step.do, count);
      const id = name + '/' + step.do + (count > 1 ? count : '');
      let result: CommandResult;
      try {
        result = await perform(step);
      } catch (error) {
        result = { ok: false, reason: String(error) };
      }
      // Stopped while the step ran (the app closed during a wait): its
      // answer is about a scene that is gone.
      if (stopped()) return { ok: false, failed, pending };
      if (step.do === 'expect' && result.ok) {
        const status = (result.data as { status?: string } | undefined)?.status;
        waiting ||= status === 'pending';
      }
      ok &&= result.ok;
      protocol.result(id, result.ok, result.data, result.reason);
      if (step.do === 'mark' && params.shotHoldMs > 0)
        await hold(params.shotHoldMs);
    }
    if (!ok) failed.push(name);
    else if (waiting) pending.push(name);
  }
  return { ok: failed.length === 0, failed, pending };

  function perform(step: Step): Promise<CommandResult> {
    switch (step.do) {
      case 'go':
        return commands.run({ op: 'go', route: step.route });
      case 'press':
        return commands.run({ op: 'press', key: step.key, repeat: step.times });
      case 'tap':
        return commands.run({ op: 'tap', id: step.id });
      case 'waitIdle':
        return commands.run({ op: 'waitIdle', ms: step.ms });
      case 'snapshot':
        return commands.run({ op: 'snapshot' });
      case 'mark':
        return commands.run({ op: 'mark', name: step.name });
      case 'expect':
        return Promise.resolve(check(step, router));
    }
  }
}

/** The tours a launch can name, each loaded only when asked for. */
export const tours: Readonly<Record<string, () => Promise<Tour>>> = {
  smoke: () => import('./tours/smoke').then((module) => module.smoke),
};
