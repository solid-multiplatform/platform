// The app tests/cli/apple-smoke.sh builds: the Swift plugin and playback
// check by default, the services probe when launched with
// SOLID_SERVICES_PROBE set, the tvOS remote probe (TVRemoteTests.swift) with
// SOLID_REMOTE_PROBE, the iPad keyboard probe (KeyboardTests.swift) with
// SOLID_KEYS_PROBE, the idle CPU probe with SOLID_IDLE_PROBE.
import { mountMobileScene } from './mobile-scene';
import { mount as mountMedia } from './media-fixture';
import { runServicesProbe, type ServicesProbeHost } from './services-probe';
import { edgeBackProbe, type EdgeBackHost } from './edge-back-probe';
import { remoteProbe } from './remote-probe';
import { keysProbe, type KeysProbeHost } from './keys-probe';
import { incomingLinks } from './incoming-links';
import { idleProbe, type IdleProbeHost } from './idle-probe';

export function mount(
  plugins: unknown,
  fonts: unknown,
  input: unknown,
  host: { target: string } & EdgeBackHost &
    ServicesProbeHost &
    IdleProbeHost &
    KeysProbeHost,
): () => void {
  const env = NSProcessInfo.processInfo.environment;
  if (env.objectForKey('SOLID_IDLE_PROBE')) return idleProbe(fonts, host);
  if (env.objectForKey('SOLID_LAYOUT_PROBE'))
    return mountMobileScene(fonts, host);
  if (env.objectForKey('SOLID_EDGE_BACK_PROBE')) return edgeBackProbe(host);
  if (env.objectForKey('SOLID_REMOTE_PROBE')) return remoteProbe(host);
  if (env.objectForKey('SOLID_KEYS_PROBE')) return keysProbe(host);
  if (
    env.objectForKey('SOLID_CUSTOM_LINKS_PROBE') ||
    env.objectForKey('SOLID_UNIVERSAL_LINKS_PROBE')
  )
    return incomingLinks();
  if (env.objectForKey('SOLID_SERVICES_PROBE')) {
    void runServicesProbe(host.target === 'apple-tv' ? 'tv' : 'phone', host);
    return () => {};
  }
  return mountMedia(plugins, fonts, input, host);
}
