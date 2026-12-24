/**
 * Back on a remote (design 4.4): from a tab's content it goes to the
 * navigation chrome; on the TV rail it goes Home, and at Home it asks
 * before leaving; on tvOS's tab bar it leaves, as Menu does there. Driven
 * through the host's Back dispatcher, the path a remote's Back key takes.
 */
import * as v from 'vitest';
import { createBackDispatcher } from '@solid-multiplatform/platform/shortcuts';
import * as tv from '../../src/shell/Chrome.tv';
import * as appleTv from '../../src/shell/Chrome.apple-tv';
import { mountShell, profile, settle, until } from './harness';

function remote() {
  const exit = v.vi.fn();
  return { back: createBackDispatcher({ onExit: exit }), exit };
}

v.test(
  'TV rail: content, then the rail, then Home, then a question',
  async () => {
    const { back, exit } = remote();
    const mounted = mountShell(tv, {
      profile: profile('tv-1080'),
      initial: '/browse',
      host: { back },
    });
    const focused = () => mounted.snap().find((n) => n.focused)?.id;
    try {
      await until(() => focused() === 'browse.labs');
      v.expect(mounted.node('nav.labels')!.visible).toBe(false);

      v.expect(back.handle()).toBe(true);
      await until(() => focused() === 'nav.browse');
      // The rail holds focus: its labels are shown, over the content.
      await until(() => mounted.node('nav.labels')!.visible);

      v.expect(back.handle()).toBe(true);
      await until(() => mounted.node('screen:home') !== undefined);
      await settle(20);
      v.expect(focused()).toBe('nav.home');

      // At Home, on the rail: the screen history asks before leaving.
      v.expect(back.handle()).toBe(true);
      v.expect(exit).not.toHaveBeenCalled();
    } finally {
      mounted.dispose();
    }
  },
);

v.test('tvOS: content, then the tab bar, then out', async () => {
  const { back, exit } = remote();
  const mounted = mountShell(appleTv, {
    profile: profile('tv-1080-apple'),
    initial: '/library',
    host: { back },
  });
  const focused = () => mounted.snap().find((n) => n.focused)?.id;
  try {
    await until(() => focused() === 'library.labs');
    v.expect(back.handle()).toBe(true);
    await until(() => focused() === 'nav.library');
    back.handle();
    v.expect(exit).toHaveBeenCalledTimes(1);
  } finally {
    mounted.dispose();
  }
});
