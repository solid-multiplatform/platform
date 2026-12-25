/**
 * The Services lab (design 10): one row per service in the registry,
 * generated from the service table, with its live state on this target. A
 * row without a provider reads `unavailable`; activating a row runs its
 * probe attended (a person is there, so a probe may prompt or vibrate), and
 * the button at the top runs every unattended probe, as `probe=1` does.
 *
 * Ids: `services.run`, `services.<name>` (the row, named
 * `<name>: <state>` to assistive technology), `services.<name>.state`.
 */
import { For, type JSX } from 'solid-js';
import { Button, Text, useTheme } from '@solid-multiplatform/platform/app';
import {
  serviceAvailable,
  type ServiceName,
} from '@solid-multiplatform/platform/services';
import { RouteScroller, useGutter } from '../../shell/RouteScroller';
import { describe } from './result';
import { results, runAllUnattended, runRow } from './run';
import { serviceNames, serviceTable } from './table';

/** What the row says now: its last outcome, or whether it can run. */
export function serviceState(name: ServiceName): string {
  const outcome = results()[name];
  if (outcome !== undefined) return describe(outcome);
  return serviceAvailable(name) === 'unavailable' ? 'unavailable' : 'not run';
}

/** The state, then the call (a browser's message has its own full stop). */
const stateLine = (name: ServiceName): string =>
  serviceState(name).replace(/\.$/, '') + '. ' + serviceTable[name].call;

export default function ServicesLab(): JSX.Element {
  const theme = () => useTheme();
  const gutter = useGutter();
  const installed = serviceNames.filter(
    (name) => serviceAvailable(name) !== 'unavailable',
  ).length;
  return (
    <RouteScroller id="screen:lab">
      <Text id="lab:services" size="headline" fontWeight={700}>
        Services
      </Text>
      <Text id="services.summary" muted contain="width" marginRight={gutter()}>
        {installed +
          ' of ' +
          serviceNames.length +
          ' services have a provider on this target. A row runs its probe; ' +
          'one that needs a person runs only then.'}
      </Text>
      <Button id="services.run" onPress={() => void runAllUnattended()}>
        Run every unattended probe
      </Button>
      <For each={serviceNames}>
        {(name) => (
          // The state sits under the row's button, in the column's width
          // (as on the Labs index): beside it, it would have no width to
          // wrap in on a phone.
          <view
            id={'services.row.' + name}
            display="flex"
            flexDirection="column"
            gap={theme().spacing(1)}
            forwardFocus={0}
          >
            <Button
              id={'services.' + name}
              ariaLabel={name + ': ' + serviceState(name)}
              onPress={() => void runRow(name, true)}
            >
              {name}
            </Button>
            <Text
              id={'services.' + name + '.state'}
              muted
              contain="width"
              marginRight={gutter()}
            >
              {stateLine(name)}
            </Text>
          </view>
        )}
      </For>
    </RouteScroller>
  );
}
