/**
 * The inbound command channel (design 7.1): installed only when the app was
 * launched with `automation=1`, and otherwise nothing at all (no global, no
 * listener, no subscription). With it a driver can
 *
 * - call `globalThis.__showreel.run(command)`, `.state()` or `.snapshot()`
 *   (Playwright's `evaluate` on the web), and
 * - send links whose query carries `op=` (`showreel://cmd?op=press&key=Down`:
 *   an Android intent, a Roku ECP input), each answered with an APP_RESULT
 *   line `cmd:<n>`.
 */
import { loadService } from '@solid-multiplatform/platform/app';
import type { BackDispatcher } from '@solid-multiplatform/platform/shortcuts';
import {
  createCommands,
  parseCommand,
  type Command,
  type CommandResult,
} from './commands';
import type { LaunchParams } from './launch';
import type { Protocol } from './protocol';
import { snapshot, type SnapNode } from './snapshot';
import { appState, type AppHandle, type AppState } from './state';

export interface AutomationApi {
  run(command: Command): Promise<CommandResult>;
  state(): AppState;
  snapshot(): SnapNode[];
}

declare global {
  var __showreel: AutomationApi | undefined;
}

export function installChannel(
  launch: LaunchParams,
  handle: AppHandle & { back?: BackDispatcher },
  protocol: Protocol,
): () => void {
  if (!launch.automation) return () => {};
  const commands = createCommands(handle, protocol);
  const api: AutomationApi = {
    run: (command) => commands.run(command),
    state: () => appState(handle),
    snapshot: () => snapshot(),
  };
  globalThis.__showreel = api;

  let disposed = false;
  let unsubscribe: (() => void) | undefined;
  let count = 0;
  loadService('links').then(
    (links) => {
      if (disposed) return;
      unsubscribe = links.subscribe((link) => {
        const command = parseCommand(link);
        if (command === undefined) return;
        const step = 'cmd:' + ++count;
        void commands
          .run(command)
          .then((result) =>
            protocol.result(step, result.ok, result.data, result.reason),
          );
      });
    },
    () => protocol.event('error', { reason: 'no links service' }),
  );
  return () => {
    disposed = true;
    unsubscribe?.();
    if (globalThis.__showreel === api) delete globalThis.__showreel;
  };
}
