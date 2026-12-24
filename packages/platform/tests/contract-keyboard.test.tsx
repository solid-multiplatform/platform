import * as v from 'vitest';
import * as lng from '@solid-multiplatform/platform';
import {
  KeyboardAvoidingView,
  SafeArea,
} from '@solid-multiplatform/platform/primitives';
import {
  ThemeProvider,
  darkTheme,
  lightTheme,
  setCapabilities,
  setColorScheme,
  supports,
  useKeyboard,
  useTheme,
  createForm,
} from '@solid-multiplatform/platform';
import { updateViewport, viewport, zeroInsets } from '../src/sdk/viewport.js';
import { renderer, waitForUpdate } from './setup.js';

const reset = () =>
  updateViewport({
    width: 800,
    height: 600,
    scale: 1,
    safeArea: zeroInsets,
    keyboardInset: 0,
    reducedMotion: false,
  });

v.beforeEach(() => {
  reset();
  lng.resetCapabilities();
  setColorScheme('light');
});

v.describe('viewport insets', () => {
  v.it(
    'publishes system bars, cutout and IME separately and keeps aliases',
    () => {
      updateViewport({
        width: 800,
        height: 600,
        scale: 1,
        safeArea: { top: 24, right: 0, bottom: 16, left: 0 },
        keyboardInset: 280,
        reducedMotion: false,
        systemBars: { top: 24, right: 0, bottom: 16, left: 0 },
        displayCutout: { top: 6, right: 0, bottom: 0, left: 0 },
        ime: { top: 0, right: 0, bottom: 280, left: 0 },
      });
      const current = viewport();
      v.expect(current.insets.systemBars.top).toBe(24);
      v.expect(current.insets.displayCutout.top).toBe(6);
      v.expect(current.insets.ime.bottom).toBe(280);
      v.expect(current.keyboardInset).toBe(280);
      v.expect(current.safeArea.bottom).toBe(16);
    },
  );

  v.it('derives the IME inset from keyboardInset when a host omits it', () => {
    updateViewport({
      width: 800,
      height: 600,
      scale: 1,
      safeArea: zeroInsets,
      keyboardInset: 120,
      reducedMotion: false,
    });
    v.expect(viewport().insets.ime.bottom).toBe(120);
  });
});

v.describe('KeyboardAvoidingView', () => {
  v.it('shrinks its height for the keyboard', async () => {
    updateViewport({
      width: 800,
      height: 600,
      scale: 1,
      safeArea: zeroInsets,
      keyboardInset: 250,
      reducedMotion: false,
    });
    let node!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <KeyboardAvoidingView
        behavior="height"
        ref={(n) => (node = n as lng.ElementNode)}
      />
    ));
    await waitForUpdate();
    v.expect(node.height).toBe(350);
    dispose();
  });

  v.it('moves its content up for position behaviour, not itself', async () => {
    updateViewport({
      width: 800,
      height: 600,
      scale: 1,
      safeArea: zeroInsets,
      keyboardInset: 250,
      reducedMotion: false,
    });
    let node!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <KeyboardAvoidingView
        behavior="position"
        ref={(n) => (node = n as lng.ElementNode)}
      />
    ));
    await waitForUpdate();
    // The whole view is covered by the keyboard's 250: its content moves by
    // that, inside a frame that keeps its place and size.
    v.expect([node.y, node.height]).toEqual([0, 600]);
    v.expect((node.children[0] as lng.ElementNode).y).toBe(-250);
    dispose();
  });

  v.it(
    'adds keyboardVerticalOffset to the room it makes and can be disabled',
    async () => {
      updateViewport({
        width: 800,
        height: 600,
        scale: 1,
        safeArea: zeroInsets,
        keyboardInset: 250,
        reducedMotion: false,
      });
      let node!: lng.ElementNode;
      const dispose = renderer.render(() => (
        <KeyboardAvoidingView
          behavior="height"
          keyboardVerticalOffset={50}
          ref={(n) => (node = n as lng.ElementNode)}
        />
      ));
      await waitForUpdate();
      // 250 covered, and 50 more between the content and the keyboard.
      v.expect(node.height).toBe(300);
      dispose();

      let disabled!: lng.ElementNode;
      const disposeDisabled = renderer.render(() => (
        <KeyboardAvoidingView
          behavior="height"
          enabled={false}
          ref={(n) => (disabled = n as lng.ElementNode)}
        />
      ));
      await waitForUpdate();
      v.expect(disabled.height).toBe(600);
      disposeDisabled();
    },
  );
});

v.describe('SafeArea', () => {
  v.it(
    'insets every edge by default: padding keeps the box, its children sit clear of the insets',
    async () => {
      updateViewport({
        width: 800,
        height: 600,
        scale: 1,
        safeArea: { top: 30, right: 5, bottom: 20, left: 10 },
        keyboardInset: 0,
        reducedMotion: false,
      });
      let node!: lng.ElementNode;
      let child!: lng.ElementNode;
      const dispose = renderer.render(() => (
        <SafeArea ref={(n) => (node = n as lng.ElementNode)}>
          <view ref={child} width={1} height={1} />
        </SafeArea>
      ));
      await waitForUpdate();
      // The box itself keeps its frame, so its colour fills behind the bars.
      v.expect(node.x).toBe(0);
      v.expect(node.y).toBe(0);
      v.expect(node.width).toBe(800);
      v.expect(node.height).toBe(600);
      // A child at 0,0 lands inside the insets, in a box the size of the safe area.
      v.expect(child.lng.absX).toBe(10);
      v.expect(child.lng.absY).toBe(30);
      v.expect(child.parent!.width).toBe(785);
      v.expect(child.parent!.height).toBe(550);
      dispose();
    },
  );

  v.it('supports a subset of edges and margin mode', async () => {
    updateViewport({
      width: 800,
      height: 600,
      scale: 1,
      safeArea: { top: 30, right: 5, bottom: 20, left: 10 },
      keyboardInset: 0,
      reducedMotion: false,
    });
    let node!: lng.ElementNode;
    let child!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <SafeArea
        edges={['top']}
        mode="margin"
        ref={(n) => (node = n as lng.ElementNode)}
      >
        <view ref={child} width={1} height={1} />
      </SafeArea>
    ));
    await waitForUpdate();
    v.expect(node.x).toBe(0);
    v.expect(node.y).toBe(30);
    v.expect(node.width).toBe(800);
    v.expect(node.height).toBe(570);
    v.expect(child.parent).toBe(node);
    v.expect(child.lng.absY).toBe(30);
    dispose();
  });
});

v.describe('keyboard and theme helpers', () => {
  v.it('reports the keyboard, its height and its animation', () => {
    updateViewport({
      width: 800,
      height: 600,
      scale: 1,
      safeArea: zeroInsets,
      keyboard: { height: 200, animation: { duration: 250, easing: 'linear' } },
      reducedMotion: false,
    });
    const keyboard = useKeyboard();
    v.expect([keyboard.visible(), keyboard.height()]).toEqual([true, 200]);
    v.expect(keyboard.animation()?.easing).toBe('linear');
    reset();
    v.expect([keyboard.visible(), keyboard.height()]).toEqual([false, 0]);
    v.expect(keyboard.animation()).toBeUndefined();
  });

  v.it(
    'follows the system colour scheme and allows a provider override',
    async () => {
      setColorScheme('dark');
      v.expect(useTheme().colorScheme).toBe('dark');
      v.expect(useTheme().colors.background).toBe(darkTheme.colors.background);

      let theme!: lng.Theme;
      const custom = { ...lightTheme, colorScheme: 'dark' as const };
      const dispose = renderer.render(() => (
        <ThemeProvider theme={custom}>
          <CustomThemeProbe onTheme={(value) => (theme = value)} />
        </ThemeProvider>
      ));
      await waitForUpdate();
      v.expect(theme).toBe(custom);
      dispose();
    },
  );

  v.it('reports target capabilities', () => {
    setCapabilities('android-tv');
    v.expect(supports('remote')).toBe(true);
    v.expect(supports('mouse')).toBe(false);
    setCapabilities('desktop');
    v.expect(supports('mouse')).toBe(true);
    v.expect(lng.hasKeyboard()).toBe(true);
    lng.resetCapabilities();
  });
});

function CustomThemeProbe(props: { onTheme(theme: lng.Theme): void }) {
  props.onTheme(useTheme());
  return null;
}

v.describe('forms', () => {
  v.it('validates touched fields and blocks invalid submission', async () => {
    const form = createForm({
      initial: { email: '', password: '' },
      validate: (values) => ({
        email: values.email.includes('@') ? undefined : 'Enter a valid email',
        password: values.password.length >= 8 ? undefined : 'Use 8 characters',
      }),
    });
    const email = form.field('email');
    v.expect(email.error()).toBeUndefined();
    email.set('nope');
    email.blur();
    v.expect(email.error()).toBe('Enter a valid email');
    v.expect(await form.submit(() => v.expect.fail('must not submit'))).toBe(
      false,
    );
    email.set('a@b.co');
    form.field('password').set('12345678');
    let submitted: lng.FormValues | undefined;
    v.expect(
      await form.submit((values) => {
        submitted = values;
      }),
    ).toBe(true);
    v.expect(submitted).toEqual({ email: 'a@b.co', password: '12345678' });
    v.expect(form.errors()).toEqual({});
  });

  v.it(
    'keeps the last error message after a failed submit until corrected',
    async () => {
      const form = createForm({
        initial: { name: '' },
        validate: (values) => ({
          name: values.name ? undefined : 'Name is required',
        }),
      });
      v.expect(await form.submit(() => {})).toBe(false);
      v.expect(form.field('name').error()).toBe('Name is required');
      form.setValue('name', 'Ada');
      v.expect(form.field('name').error()).toBeUndefined();
    },
  );
});
