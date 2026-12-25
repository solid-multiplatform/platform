/** Runs one row of the service table and keeps what each row last reported. */
import { createSignal } from 'solid-js';
import {
  CapabilityError,
  serviceAvailable,
  type ServiceName,
} from '@solid-multiplatform/platform/services';
import { failed, unverified, type Outcome } from './result';
import { serviceNames, serviceTable } from './table';

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** A refusal by the platform, as opposed to a broken service. */
function refused(error: unknown): boolean {
  const name = error instanceof Error ? error.name : '';
  return (
    name === 'NotAllowedError' ||
    name === 'SecurityError' ||
    /permission|denied|not allowed/i.test(message(error))
  );
}

/**
 * How long an unattended probe may take. A platform can hold a call until a
 * person answers it (a browser asks before the clipboard is read), and the
 * probe document must still arrive. The timer exists only while one runs.
 */
export const PROBE_LIMIT_MS = 10_000;

function within(
  limit: number,
  outcome: Outcome | Promise<Outcome>,
): Outcome | Promise<Outcome> {
  if (!(outcome instanceof Promise)) return outcome;
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    outcome,
    new Promise<Outcome>((resolve) => {
      timer = setTimeout(
        () => resolve(failed(`no answer in ${limit} ms`)),
        limit,
      );
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * `attended` is true when a person activated the row: only then may a probe
 * prompt, vibrate or show something, and take as long as the person does.
 */
export async function runProbe(
  name: ServiceName,
  attended: boolean,
  limit = PROBE_LIMIT_MS,
): Promise<Outcome> {
  if (serviceAvailable(name) === 'unavailable')
    return { status: 'unavailable', detail: 'no provider installed' };
  const spec = serviceTable[name];
  const run = spec.probe ?? (attended ? spec.activate : undefined);
  if (run === undefined)
    return unverified(spec.manual ?? 'no harmless exercise exists');
  try {
    return await (attended ? run() : within(limit, run()));
  } catch (error) {
    // One operation of an installed service that this device lacks.
    if (error instanceof CapabilityError)
      return { status: 'unavailable', detail: message(error) };
    return refused(error)
      ? { status: 'denied', detail: message(error) }
      : failed(message(error));
  }
}

const [results, setResults] = createSignal<
  Partial<Record<ServiceName, Outcome>>
>({});

/** What each row last reported; empty until a row has run. */
export { results };

// The probes that are running. A second press while one runs shares it: two
// round trips through one marker would each find the other's.
const running = new Map<ServiceName, Promise<Outcome>>();

export function runRow(name: ServiceName, attended: boolean): Promise<Outcome> {
  const current = running.get(name);
  if (current !== undefined) return current;
  const run = runProbe(name, attended).then((outcome) => {
    running.delete(name);
    setResults((previous) => ({ ...previous, [name]: outcome }));
    return outcome;
  });
  // An attended exercise waits for a person; an unattended run must not.
  if (serviceTable[name].probe !== undefined) running.set(name, run);
  return run;
}

/** Every row, unattended, one after the other. */
export async function runAllUnattended(): Promise<Record<string, Outcome>> {
  const all: Record<string, Outcome> = {};
  for (const name of serviceNames) all[name] = await runRow(name, false);
  return all;
}
