// The hardware-keyboard probe, launched with SOLID_KEYS_PROBE set and driven
// by KeyboardTests.swift on an iPad simulator with XCUIElement.typeKey. A
// home screen with two buttons; Return on the right one opens `detail` in a
// screen history, the way an app navigates, `detail`'s own `onEscape` goes
// back (Escape is a key like any other, not the host's Back), and a `Mod+K` shortcut counts its presses. Native labels mirror
// the scene for the UI test, which reads them through accessibility: where
// the scene is (`home:left`, `home:right`, `detail`), how many Cmd-K presses
// the shortcut took (`shortcut:N`), how many key-downs reached the host's key
// bridge (`keys:N`), and whether the scene controller is the first responder
// (`responder:yes`), so a test that sees no key can tell a simulator that
// delivers none from a controller that never took the keys.
import { createEffect, createSignal, onCleanup, Show } from 'solid-js';
import { activeElement, type ElementNode } from '@solid-multiplatform/platform';
import { createScreenHistory } from '@solid-multiplatform/platform/app';
import { startApp } from '@solid-multiplatform/platform/host';
import { createShortcuts } from '@solid-multiplatform/platform/shortcuts';
import { nativeHost } from '@solid-multiplatform/platform/nativescript/host';

export type KeysProbeHost = {
  root: { ios: UIView; viewController: UIViewController };
  keys: {
    addEventListener(type: 'keydown', listener: () => void): void;
    removeEventListener(type: 'keydown', listener: () => void): void;
  };
};

const idle = 0x203040ff;
const focused = 0x31ac75ff;

function statusLabel(view: UIView, below: UIView | undefined) {
  const label = UILabel.new();
  label.translatesAutoresizingMaskIntoConstraints = false;
  label.textColor = UIColor.whiteColor;
  label.font = UIFont.systemFontOfSize(20);
  label.isAccessibilityElement = true;
  view.addSubview(label);
  NSLayoutConstraint.activateConstraints([
    label.centerXAnchor.constraintEqualToAnchor(view.centerXAnchor),
    below === undefined
      ? label.topAnchor.constraintEqualToAnchorConstant(view.topAnchor, 320)
      : label.topAnchor.constraintEqualToAnchorConstant(below.bottomAnchor, 8),
  ]);
  return {
    label,
    show(text: string) {
      label.text = text;
      label.accessibilityLabel = text;
    },
  };
}

export function keysProbe(host: KeysProbeHost): () => void {
  const view = host.root.ios;
  const where = statusLabel(view, undefined);
  const shortcut = statusLabel(view, where.label);
  const keys = statusLabel(view, shortcut.label);
  const responder = statusLabel(view, keys.label);
  where.show('starting');
  let downs = 0;
  const showKeys = () => {
    keys.show('keys:' + downs);
    responder.show(
      host.root.viewController.isFirstResponder
        ? 'responder:yes'
        : 'responder:no',
    );
  };
  const counted = () => {
    downs++;
    showKeys();
  };
  host.keys.addEventListener('keydown', counted);
  showKeys();

  function Probe() {
    let left: ElementNode | undefined;
    let right: ElementNode | undefined;
    const [searched, setSearched] = createSignal(0);
    const screen = createScreenHistory<undefined>({
      capture: () => undefined,
      restore: () => undefined,
      fallbackPath: '',
    });
    // Cmd-K reaches the app through the keyEvents service, which listens on
    // the key bridge the keyboard feeds.
    const shortcuts = createShortcuts([
      {
        combo: 'Mod+K',
        handler: () => {
          setSearched(searched() + 1);
          return true;
        },
      },
    ]);
    onCleanup(() => shortcuts.dispose());
    createEffect(() => shortcut.show('shortcut:' + searched()));
    createEffect(() => {
      const path = screen.current().path;
      const active = activeElement();
      if (path !== '') where.show(path);
      else if (active !== undefined && active === right)
        where.show('home:right');
      else if (active !== undefined && active === left) where.show('home:left');
      showKeys();
    });
    // Both buttons are Tab stops: each has an Enter handler.
    const home = () => (
      <>
        <view
          ref={(node: ElementNode) => (left = node)}
          x={40}
          y={120}
          width={200}
          height={80}
          color={activeElement() === left ? focused : idle}
          autofocus
          onRight={() => {
            right?.setFocus();
            return true;
          }}
          onEnter={() => true}
        />
        <view
          ref={(node: ElementNode) => (right = node)}
          x={280}
          y={120}
          width={200}
          height={80}
          color={activeElement() === right ? focused : idle}
          onLeft={() => {
            left?.setFocus();
            return true;
          }}
          onEnter={() => {
            screen.push('detail');
            return true;
          }}
        />
      </>
    );
    return (
      <view x={0} y={0} width={520} height={240} color={0x101820ff}>
        {/* Home is the history's first entry, the empty path. */}
        <Show keyed when={screen.current().path} fallback={home()}>
          {(_path: string) => (
            <view
              x={40}
              y={120}
              width={440}
              height={80}
              color={focused}
              autofocus
              onEnter={() => true}
              onEscape={() => {
                screen.back();
                return true;
              }}
            />
          )}
        </Show>
      </view>
    );
  }

  const stop = startApp(nativeHost({ form: 'ios', host }), () => <Probe />);
  return () => {
    stop?.();
    host.keys.removeEventListener('keydown', counted);
    for (const each of [where, shortcut, keys, responder])
      each.label.removeFromSuperview();
  };
}
