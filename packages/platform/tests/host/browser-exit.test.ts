// Leaving a browser TV: the host's `exit` is the TV's own call where the
// framework can confirm one (Tizen's application exit, webOS's
// platformBack), and absent elsewhere, so that the root Back reports exit
// unavailable instead of pretending to leave.
import { afterEach, expect, test, vi } from 'vitest';
import { createWebHost, type WebHostOptions } from '../../src/hosts/web.js';

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

/** The `exit` a host of this target hands the app. */
function exitOf(target: NonNullable<WebHostOptions['target']>) {
  const root = document.body.appendChild(document.createElement('div'));
  let exit: (() => void) | undefined;
  const stop = createWebHost(
    // The TV's stage binding needs a real window size: not under test here.
    { target, root, viewport: () => ({ dispose() {} }) },
    () => {
      throw new Error('no renderer is created in this test');
    },
  ).launch((context) => {
    exit = context.exit;
    return () => {};
  });
  stop?.();
  return exit;
}

test('tizen: exit closes the current application', () => {
  const close = vi.fn();
  vi.stubGlobal('tizen', {
    application: { getCurrentApplication: () => ({ exit: close }) },
  });
  const exit = exitOf('tizen');
  expect(exit).toBeTypeOf('function');
  exit!();
  expect(close).toHaveBeenCalledTimes(1);
});

test('webos: exit hands Back to the launcher', () => {
  const platformBack = vi.fn();
  vi.stubGlobal('webOS', { platformBack });
  const exit = exitOf('webos');
  expect(exit).toBeTypeOf('function');
  exit!();
  expect(platformBack).toHaveBeenCalledTimes(1);
});

// Vizio's exit lives in the SmartCast companion library, whose reference is
// partner-only: the call the porting guides name is not confirmed, so it is
// not made even when a global of that name exists.
test.each(['web', 'vizio', 'ps4'] as const)('%s: no exit', (target) => {
  vi.stubGlobal('VIZIO', { exitApplication: vi.fn() });
  vi.stubGlobal('webOS', { platformBack: vi.fn() });
  expect(exitOf(target)).toBeUndefined();
});
