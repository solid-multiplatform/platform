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
} from '@solid-multiplatform/platform/app';
import { readLaunch, type LaunchParams } from './automation/launch';
import { installChannel } from './automation/channel';
import { createProtocol } from './automation/protocol';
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
  const handle = { router, scheme: props.scheme, run: launch.run, back };
  onCleanup(installChannel(launch, handle, protocol));
  protocol.event('ready', { automation: launch.automation });
  // One line per navigation, for a driver that follows along.
  createEffect(() => {
    const route = router.current();
    protocol.event('route', {
      path: route.path,
      id: route.def.id,
      pending: route.def.pending !== undefined,
    });
  });
  return null;
}
