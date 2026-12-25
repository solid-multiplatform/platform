/**
 * The commands a driver sends while the app runs (design 7.3). They act as a
 * user would, through the framework: `press` sends a mapped key through the
 * focus manager (`pressKey`), `tap` activates a node as a remote's OK does
 * (`activateNode`). A driver that needs the host's own input path (a system
 * Back, an IME) sends real keys instead.
 */
import {
  getRenderer,
  imageStats,
  type ElementNode,
} from '@solid-multiplatform/platform';
import {
  pressKey,
  type KeyEventLike,
} from '@solid-multiplatform/platform/focusManager';
import { activateNode } from '@solid-multiplatform/platform/input';
import type { BackDispatcher } from '@solid-multiplatform/platform/shortcuts';
import { findById, snapshot } from './snapshot';
import { appState, type AppHandle } from './state';
import type { Protocol } from './protocol';

export type MappedKey = 'Up' | 'Down' | 'Left' | 'Right' | 'Enter' | 'Back';

export type Command =
  | { op: 'go'; route: string }
  | { op: 'back' }
  | { op: 'press'; key: MappedKey; repeat?: number }
  | { op: 'tap'; id: string }
  | { op: 'focus'; id: string }
  | { op: 'snapshot' }
  | { op: 'state' }
  | { op: 'waitIdle'; ms?: number }
  | { op: 'mark'; name: string }
  /** The overflow audit of the scene as it is (automation/audit.ts). */
  | { op: 'audit' }
  /** Every unattended service probe (labs/services/probe.ts). */
  | { op: 'probe' };

export interface CommandResult {
  ok: boolean;
  reason?: string;
  data?: unknown;
}

/** The key event each mapped key arrives as from a keyboard or remote. */
const keyEvents: Record<MappedKey, KeyEventLike> = {
  Up: { key: 'ArrowUp', keyCode: 38, repeat: false },
  Down: { key: 'ArrowDown', keyCode: 40, repeat: false },
  Left: { key: 'ArrowLeft', keyCode: 37, repeat: false },
  Right: { key: 'ArrowRight', keyCode: 39, repeat: false },
  Enter: { key: 'Enter', keyCode: 13, repeat: false },
  Back: { key: 'Escape', keyCode: 27, repeat: false },
};

const isKey = (key: unknown): key is MappedKey =>
  typeof key === 'string' && key in keyEvents;

/** A command from a link's query (`?op=press&key=Down&repeat=3`) or a record. */
export function parseCommand(
  input: string | Readonly<Record<string, unknown>>,
): Command | undefined {
  let fields: Record<string, unknown>;
  if (typeof input === 'string') {
    fields = {};
    const at = input.indexOf('?');
    if (at < 0) return undefined;
    for (const part of input
      .slice(at + 1)
      .split('#')[0]!
      .split('&')) {
      const eq = part.indexOf('=');
      if (eq > 0)
        fields[decodeURIComponent(part.slice(0, eq))] = decodeURIComponent(
          part.slice(eq + 1).replace(/\+/g, ' '),
        );
    }
  } else fields = { ...input };
  const text = (key: string) =>
    typeof fields[key] === 'string' && fields[key] !== ''
      ? (fields[key] as string)
      : undefined;
  const count = (key: string) => {
    const n = Number(fields[key]);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
  };
  switch (fields['op']) {
    case 'go': {
      const route = text('route');
      return route?.startsWith('/') ? { op: 'go', route } : undefined;
    }
    case 'press':
      return isKey(fields['key'])
        ? { op: 'press', key: fields['key'], repeat: count('repeat') }
        : undefined;
    case 'tap':
    case 'focus': {
      const id = text('id');
      return id === undefined ? undefined : { op: fields['op'], id };
    }
    case 'waitIdle':
      return { op: 'waitIdle', ms: count('ms') };
    case 'mark': {
      const name = text('name');
      return name === undefined ? undefined : { op: 'mark', name };
    }
    case 'back':
    case 'snapshot':
    case 'state':
    case 'audit':
    case 'probe':
      return { op: fields['op'] };
    default:
      return undefined;
  }
}

interface FrameSource {
  on(event: string, listener: () => void): void;
  off?(event: string, listener: () => void): void;
}

// The one pair of renderer listeners, shared by every wait.
const waiters = new Set<() => void>();
const ticked = new Set<() => void>();
let attached: FrameSource | undefined;
const onIdle = () => {
  for (const waiter of [...waiters]) waiter();
};
const onFrame = () => {
  for (const tick of [...ticked]) tick();
};
function listen(source: FrameSource): void {
  if (attached === source) return;
  attached = source;
  source.on('idle', onIdle);
  source.on('frameTick', onFrame);
}
function unlisten(): void {
  if (waiters.size > 0 || attached?.off === undefined) return;
  attached.off('idle', onIdle);
  attached.off('frameTick', onFrame);
  attached = undefined;
}

/** Images on their way, where the backend counts them. */
const imagesPending = (): number => {
  const stats = imageStats();
  return stats.available ? (stats.pending ?? 0) : 0;
};

/**
 * Resolves once the scene has been still for `ms`: no frame for `ms` after
 * the renderer last reported `idle` (or after the call, on a backend that
 * reports neither), and no image still on its way, which would draw when it
 * arrives. With `mounted`, the wait for stillness starts once that settles:
 * a route whose module is still loading draws nothing, and is not there yet.
 * Its listeners and its timers exist only while it waits, where the backend
 * can remove listeners; where it cannot (the contract has no `off` yet), one
 * pair stays and does nothing between waits.
 */
export function waitIdle(
  ms = 200,
  limit = 10_000,
  source: FrameSource | undefined = getRenderer() as FrameSource | undefined,
  mounted?: Promise<void>,
): Promise<CommandResult> {
  return new Promise((resolve) => {
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let begun = false;
    let finished = false;
    const started = Date.now();
    const finish = (result: CommandResult) => {
      finished = true;
      clearTimeout(quiet);
      clearTimeout(cap);
      waiters.delete(restart);
      ticked.delete(cancel);
      unlisten();
      resolve(result);
    };
    const restart = () => {
      clearTimeout(quiet);
      quiet = setTimeout(() => {
        if (imagesPending() > 0) restart();
        else finish({ ok: true, data: { waitedMs: Date.now() - started } });
      }, ms);
    };
    const cancel = () => {
      clearTimeout(quiet);
      quiet = undefined;
    };
    const cap = setTimeout(
      () =>
        finish({
          ok: false,
          reason: !begun
            ? `the route did not mount in ${limit} ms`
            : imagesPending() > 0
              ? `${imagesPending()} image(s) still loading after ${limit} ms`
              : `still drawing after ${limit} ms`,
        }),
      limit,
    );
    const begin = () => {
      if (finished) return;
      begun = true;
      waiters.add(restart);
      ticked.add(cancel);
      if (source !== undefined) listen(source);
      restart();
    };
    if (mounted === undefined) begin();
    else void mounted.then(begin);
  });
}

export interface Commands {
  run(command: Command): Promise<CommandResult>;
}

export function createCommands(
  handle: AppHandle & { back?: BackDispatcher },
  protocol: Protocol,
): Commands {
  const node = (id: string): ElementNode | undefined => findById(id);
  const missing = (id: string): CommandResult => ({
    ok: false,
    reason: 'no node with id ' + id,
  });
  // setFocus and activateNode land in a microtask.
  const settled = () => new Promise<void>((resolve) => queueMicrotask(resolve));

  return {
    async run(command) {
      switch (command.op) {
        case 'go':
          handle.router.go(command.route);
          return { ok: true };
        case 'back':
          handle.router.back();
          return { ok: true };
        case 'press': {
          let handled = false;
          for (let i = 0; i < (command.repeat ?? 1); i++) {
            if (command.key === 'Back' && handle.back !== undefined)
              handled = handle.back.handle() || handled;
            else
              handled =
                pressKey(command.key, keyEvents[command.key]) || handled;
            await settled();
          }
          return { ok: true, data: { handled } };
        }
        case 'tap': {
          const target = node(command.id);
          if (target === undefined) return missing(command.id);
          activateNode(target);
          await settled();
          await settled();
          return { ok: true };
        }
        case 'focus': {
          const target = node(command.id);
          if (target === undefined) return missing(command.id);
          target.setFocus();
          await settled();
          return { ok: true };
        }
        case 'snapshot':
          return { ok: true, data: snapshot() };
        case 'state':
          return { ok: true, data: appState(handle) };
        case 'waitIdle':
          return waitIdle(
            command.ms,
            undefined,
            undefined,
            handle.router.whenMounted(),
          );
        case 'mark':
          protocol.shot(command.name);
          return { ok: true };
        case 'audit': {
          // Loaded on first use: a launch that never audits never
          // evaluates the audit.
          const { auditScene } = await import('./audit');
          const summary = auditScene(handle.router.current().path);
          handle.audit = summary;
          return { ok: true, data: summary };
        }
        case 'probe': {
          const { probeServices } = await import('../labs/services/probe');
          return { ok: true, data: await probeServices() };
        }
      }
    },
  };
}
