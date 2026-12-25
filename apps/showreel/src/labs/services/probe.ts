/**
 * The services probe (design 10): every unattended row of the service table,
 * once, as one document. `probe=1` runs it at launch and `tour=probe` and the
 * `probe` command run it on demand; each answers with one APP_RESULT that
 * names every `ServiceName`. The same table on every target replaces the
 * per-target probe apps (test-apps-10).
 *
 * The UI checks the showcase's probe made (keys move focus, a virtual list
 * scrolls, a modal traps focus) are the tours' (`tour=smoke`, `tour=input`).
 * Nothing here schedules anything: each probe runs to its end and the
 * document is returned.
 */
import { useCapabilities } from '@solid-multiplatform/platform';
import { installedServices } from '@solid-multiplatform/platform/services';
import { runAllUnattended } from './run';
import type { ProbeResult } from './result';

export async function probeServices(): Promise<ProbeResult> {
  const services = await runAllUnattended();
  return {
    target: useCapabilities().target,
    capabilities: useCapabilities(),
    installedServices: installedServices(),
    services,
  };
}
