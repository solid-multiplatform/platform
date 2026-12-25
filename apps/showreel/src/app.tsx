/**
 * Showreel: a streaming app over a generated catalogue, and the framework's
 * Labs. The generated entry of every target mounts this component with the
 * fonts, design size and theme of solid-platform.config.json.
 *
 * The launch parameters are read once (automation/launch.ts); the route they
 * name is where the shell opens. The automation channel exists only when the
 * app was launched with `automation=1`.
 */
import {
  Show,
  createEffect,
  createSignal,
  onCleanup,
  useContext,
  type JSX,
} from 'solid-js';
import {
  HostScope,
  ThemeProvider,
  useColorScheme,
  useMediaBase,
} from '@solid-multiplatform/platform/app';
import { readLaunch, type LaunchParams } from './automation/launch';
import { installChannel } from './automation/channel';
import { createCommands, waitIdle } from './automation/commands';
import { createProtocol, type Protocol } from './automation/protocol';
import { runTour, tours } from './automation/tour';
import type { AppHandle } from './automation/state';
import type { BackDispatcher } from '@solid-multiplatform/platform/shortcuts';
import { pendingOf } from './routes';
import { Shell } from './shell/Shell';
import { useRouter } from './shell/router';
import { themeFor } from './theme';

export default function App(): JSX.Element {
  const [launch, setLaunch] = createSignal<LaunchParams>();
  void readLaunch().then(setLaunch);
  return (
    <Show when={launch()}>{(params) => <Showreel launch={params()} />}</Show>
  );
}

/** The app for one launch. */
export function Showreel(props: { launch: LaunchParams }): JSX.Element {
  const system = useColorScheme();
  const scheme = () => props.launch.theme ?? system();
  return (
    <ThemeProvider theme={() => themeFor(scheme())}>
      <Shell initial={props.launch.route}>
        <Automation launch={props.launch} scheme={scheme} />
      </Shell>
    </ThemeProvider>
  );
}

/**
 * Wires the automation to the mounted shell. Nothing here runs unless the
 * launch asked for it: without `automation`, `tour` or `probe` the app
 * prints nothing and listens to nothing.
 */
function Automation(props: {
  launch: LaunchParams;
  scheme: () => 'dark' | 'light';
}): JSX.Element {
  const launch = props.launch;
  if (!launch.automation && launch.tour === undefined && !launch.probe)
    return null;
  const router = useRouter();
  const back = useContext(HostScope)?.back;
  const protocol = createProtocol({ run: launch.run });
  const handle = {
    router,
    scheme: props.scheme,
    run: launch.run,
    back,
    media: useMediaBase(),
  };
  onCleanup(installChannel(launch, handle, protocol));
  protocol.event('ready', { automation: launch.automation });
  // One line per navigation, for a driver that follows along.
  createEffect(() => {
    const route = router.current();
    protocol.event('route', {
      path: route.path,
      id: route.def.id,
      pending: pendingOf(route) !== undefined,
    });
  });
  let stopped = false;
  onCleanup(() => (stopped = true));
  if (launch.probe) void startProbe(protocol, () => stopped);
  if (launch.tour !== undefined)
    void startTour(launch, handle, protocol, () => stopped);
  return null;
}

/**
 * `probe=1`: once the scene has first gone still, every unattended service
 * probe, answered by one APP_RESULT `probe` that names every service.
 */
async function startProbe(
  protocol: Protocol,
  stopped: () => boolean,
): Promise<void> {
  try {
    await waitIdle();
    if (stopped()) return;
    const { probeServices } = await import('./labs/services/probe');
    const result = await probeServices();
    if (!stopped()) protocol.result('probe', true, result);
  } catch (error) {
    if (!stopped())
      protocol.result(
        'probe',
        false,
        undefined,
        'probe threw: ' + String(error),
      );
  }
}

/**
 * Runs the tour the launch names once the scene has first gone still, and
 * reports its end. An unknown name, a tour module that does not load and a
 * tour that throws all end at once, failed: a driver waiting for APP_DONE
 * always gets one.
 */
async function startTour(
  launch: LaunchParams,
  handle: AppHandle & { back?: BackDispatcher },
  protocol: Protocol,
  stopped: () => boolean,
): Promise<void> {
  const name = launch.tour!;
  const fail = (reason: string) => {
    protocol.event('error', { reason });
    protocol.done(name, false, [name]);
  };
  const load = tours[name];
  if (load === undefined) return fail('no tour called ' + name);
  try {
    const tour = await load();
    await waitIdle();
    if (stopped()) return;
    const result = await runTour(tour, launch, {
      commands: createCommands(handle, protocol),
      protocol,
      router: handle.router,
      stopped,
    });
    if (!stopped())
      protocol.done(name, result.ok, result.failed, result.pending);
  } catch (error) {
    if (!stopped()) fail('tour ' + name + ' threw: ' + String(error));
  }
}
