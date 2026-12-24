// The tvOS remote probe, launched with SOLID_REMOTE_PROBE set and driven by
// TVRemoteTests.swift with XCUIRemote. A home screen with two buttons, Select
// on the right one opens `detail`, Select there opens `detail/2`, all in a
// screen history registered with the host's Back dispatcher, the way an app
// navigates. Native labels mirror the scene for the UI test, which reads
// them through accessibility: where the scene is (`home:left`, `home:right`,
// `detail`, `detail/2`) and how many play/pause presses reached the app's
// media keys (`plays:N`).
import { createEffect, createSignal, onCleanup, Show } from 'solid-js';
import { activeElement, type ElementNode } from '@solid-multiplatform/platform';
import { createScreenHistory } from '@solid-multiplatform/platform/app';
import { startApp } from '@solid-multiplatform/platform/host';
import { bindMediaKeys } from '@solid-multiplatform/platform/media';
import { nativeHost } from '@solid-multiplatform/platform/nativescript/host';

export type RemoteProbeHost = { root: { ios: UIView } };

const idle = 0x203040ff;
const focused = 0x31ac75ff;

function statusLabel(view: UIView, below: UIView | undefined) {
  const label = UILabel.new();
  label.translatesAutoresizingMaskIntoConstraints = false;
  label.textColor = UIColor.whiteColor;
  label.font = UIFont.systemFontOfSize(36);
  label.isAccessibilityElement = true;
  view.addSubview(label);
  NSLayoutConstraint.activateConstraints([
    label.centerXAnchor.constraintEqualToAnchor(view.centerXAnchor),
    below === undefined
      ? label.topAnchor.constraintEqualToAnchorConstant(view.topAnchor, 120)
      : label.topAnchor.constraintEqualToAnchorConstant(below.bottomAnchor, 16),
  ]);
  return {
    label,
    show(text: string) {
      label.text = text;
      label.accessibilityLabel = text;
    },
  };
}

export function remoteProbe(host: RemoteProbeHost): () => void {
  const view = host.root.ios;
  const where = statusLabel(view, undefined);
  const plays = statusLabel(view, where.label);
  where.show('starting');

  function Probe() {
    let left: ElementNode | undefined;
    let right: ElementNode | undefined;
    const [played, setPlayed] = createSignal(0);
    const screen = createScreenHistory<undefined>({
      capture: () => undefined,
      restore: () => undefined,
      fallbackPath: '',
    });
    // Media keys reach the app through the host's keyEvents service, which
    // listens on the key bridge the remote feeds.
    onCleanup(bindMediaKeys({ playpause: () => setPlayed(played() + 1) }));
    createEffect(() => plays.show('plays:' + played()));
    createEffect(() => {
      const path = screen.current().path;
      const active = activeElement();
      if (path !== '') where.show(path);
      else if (active !== undefined && active === right)
        where.show('home:right');
      else if (active !== undefined && active === left) where.show('home:left');
    });
    const home = () => (
      <>
        <view
          ref={(node: ElementNode) => (left = node)}
          x={560}
          y={480}
          width={360}
          height={160}
          color={activeElement() === left ? focused : idle}
          autofocus
          onRight={() => {
            right?.setFocus();
            return true;
          }}
        />
        <view
          ref={(node: ElementNode) => (right = node)}
          x={1000}
          y={480}
          width={360}
          height={160}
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
      <view width={1920} height={1080} color={0x101820ff}>
        {/* Home is the history's first entry, the empty path. */}
        <Show keyed when={screen.current().path} fallback={home()}>
          {(path: string) => (
            <view
              x={560}
              y={480}
              width={800}
              height={160}
              color={focused}
              autofocus
              onEnter={() => {
                if (path === 'detail') screen.push('detail/2');
                return true;
              }}
            />
          )}
        </Show>
      </view>
    );
  }

  const stop = startApp(nativeHost({ form: 'tvOS', host }), () => <Probe />);
  return () => {
    stop?.();
    where.label.removeFromSuperview();
    plays.label.removeFromSuperview();
  };
}
