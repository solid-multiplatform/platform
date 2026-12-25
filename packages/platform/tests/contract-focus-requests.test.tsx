// Contract tests: focus requests, removed nodes and the keyboard's own keys,
// through the wiring a host gives an app (`mountApp`: the focus manager on
// the host's keys, the scene pointer, the host's Back dispatcher).
//
// - One pending focus request: the latest `setFocus()` or `autofocus` wins.
// - Focus never stays on a node taken out of the scene, whatever the ring
//   policy and whether or not the node's `onDestroy` is still running.
// - Tab is one key on the focus path: a FocusGroup takes it before the
//   scene's tree order does, on hosts with and without a pointer.
// - Escape is a key on a keyboard host: a dialog closes on it, nothing
//   navigates. Space releases a button. `l` is a letter.
import * as v from 'vitest';
import { createSignal, For, onMount, Show } from 'solid-js';
import * as lng from '@solid-multiplatform/platform';
import {
  Column,
  FocusGroup,
  Modal,
  Presence,
} from '@solid-multiplatform/platform/primitives';
import { focusVisible } from '@solid-multiplatform/platform/focusManager';
import { Button } from '../src/primitives/Button.jsx';
import { KeepAlive } from '../src/primitives/KeepAlive.jsx';
import { ScreenTransition } from '../src/primitives/ScreenTransition.jsx';
import { Checkbox } from '../src/primitives/Choice.jsx';
import { createBackDispatcher } from '../src/sdk/shortcuts.js';
import { flush, mountTestApp, type TestApp } from './contract-focus-helpers.js';

const animationsEnabled = lng.Config.animationsEnabled;
let app: TestApp | undefined;

v.beforeAll(() => {
  lng.Config.animationsEnabled = false;
});
v.afterAll(() => {
  lng.Config.animationsEnabled = animationsEnabled;
});
v.afterEach(() => {
  app?.dispose();
  app = undefined;
  lng.resetCapabilities();
});

const focused = () => lng.activeElement();
const focusedId = () => focused()?.id;
const press = async (key: string, opts: { shiftKey?: boolean } = {}) => {
  app!.keys.down(key, opts);
  app!.keys.up(key, opts);
  await flush();
};

v.describe('one pending focus request: the latest wins', () => {
  v.it(
    "a child's setFocus() in onMount beats its Column's autofocus",
    async () => {
      let target!: lng.ElementNode;
      app = await mountTestApp(() => (
        <Column id="column" autofocus>
          <view id="first" width={100} height={40} onEnter={() => true} />
          <view
            id="second"
            ref={(node: lng.ElementNode) => {
              target = node;
              onMount(() => node.setFocus());
            }}
            width={100}
            height={40}
            onEnter={() => true}
          />
        </Column>
      ));
      await flush();
      v.expect(focused()).toBe(target);
      v.expect(focusedId()).toBe('second');
    },
  );

  v.it('setFocus(A) and then autofocus on B in the same tick: B', async () => {
    let a!: lng.ElementNode;
    const [showB, setShowB] = createSignal(false);
    app = await mountTestApp(() => (
      <view width={800} height={600}>
        <view id="start" width={100} height={40} autofocus />
        <view id="a" ref={a} y={50} width={100} height={40} />
        <Show when={showB()}>
          <view id="b" y={100} width={100} height={40} autofocus />
        </Show>
      </view>
    ));
    v.expect(focusedId()).toBe('start');
    a.setFocus();
    setShowB(true);
    await flush();
    await flush();
    v.expect(focusedId()).toBe('b');
  });

  v.it('autofocus on B and then setFocus(A) in the same tick: A', async () => {
    let a!: lng.ElementNode;
    const [showB, setShowB] = createSignal(false);
    app = await mountTestApp(() => (
      <view width={800} height={600}>
        <view id="start" width={100} height={40} autofocus />
        <view id="a" ref={a} y={50} width={100} height={40} />
        <Show when={showB()}>
          <view id="b" y={100} width={100} height={40} autofocus />
        </Show>
      </view>
    ));
    setShowB(true);
    a.setFocus();
    await flush();
    await flush();
    v.expect(focusedId()).toBe('a');
  });
});

v.describe('an autofocus that has not rendered yet', () => {
  // A Suspense creates its children and holds them back.
  const Held = (props: { insert: () => boolean }) => {
    const held = (
      <view id="held" y={200} width={100} height={40} autofocus />
    ) as unknown as lng.ElementNode;
    return <Show when={props.insert()}>{held}</Show>;
  };

  v.it('takes no request away, and focuses when it renders', async () => {
    let a!: lng.ElementNode;
    const [create, setCreate] = createSignal(false);
    const [insert, setInsert] = createSignal(false);
    app = await mountTestApp(() => (
      <view width={800} height={600}>
        <view id="start" width={100} height={40} autofocus />
        <view id="a" ref={a} y={50} width={100} height={40} />
        <Show when={create()}>
          <Held insert={insert} />
        </Show>
      </view>
    ));
    a.setFocus();
    setCreate(true);
    await flush();
    await flush();
    v.expect(focusedId()).toBe('a');
    setInsert(true);
    await flush();
    await flush();
    v.expect(focusedId()).toBe('held');
  });

  v.it('does not keep focus on the screen it replaces', async () => {
    lng.setCapabilities('web');
    const entered = v.vi.fn(() => true);
    const [next, setNext] = createSignal(false);
    app = await mountTestApp(() => (
      <view id="outlet" width={800} height={600}>
        <Show
          when={next()}
          fallback={
            <view
              id="old"
              width={100}
              height={40}
              autofocus
              onEnter={entered}
            />
          }
        >
          <Held insert={() => false} />
        </Show>
      </view>
    ));
    v.expect(focusedId()).toBe('old');
    setNext(true);
    await flush();
    await flush();
    v.expect(focusedId()).toBe('outlet');
    await press('Enter');
    v.expect(entered).not.toHaveBeenCalled();
  });
});

v.describe('focus leaves a node taken out of the scene', () => {
  v.it(
    'web: a clicked row removed -> a live ancestor, no ring, and Enter misses the removed row',
    async () => {
      lng.setCapabilities('web');
      const [rows, setRows] = createSignal([0, 1, 2]);
      const entered: number[] = [];
      let list!: lng.ElementNode;
      app = await mountTestApp(() => (
        <view id="list" ref={list} width={800} height={600}>
          <For each={rows()}>
            {(i) => (
              <view
                id={`row${i}`}
                y={i * 50}
                width={400}
                height={40}
                onEnter={() => {
                  entered.push(i);
                  return true;
                }}
              />
            )}
          </For>
        </view>
      ));
      const row1 = list.children[1] as lng.ElementNode;
      app.pointer.clickOn(row1);
      await flush();
      v.expect(focusedId()).toBe('row1');
      // A click activates what it focuses; a pointer focus draws no ring.
      v.expect(entered).toEqual([1]);
      entered.length = 0;
      v.expect(focusVisible()).toBe(false);

      setRows([0, 2]);
      await flush();
      await flush();
      v.expect(focused()).toBe(list);
      v.expect(list.states.has(lng.Config.focusStateKey)).toBe(false);
      v.expect(row1.states.has(lng.Config.focusStateKey)).toBe(false);

      await press('Enter');
      v.expect(entered).toEqual([]);
    },
  );

  v.it(
    'web: a row removed after a key focused it -> the live ancestor, and the ring goes',
    async () => {
      lng.setCapabilities('web');
      const [rows, setRows] = createSignal([0, 1]);
      const entered: number[] = [];
      app = await mountTestApp(() => (
        <Column id="list" width={400}>
          <For each={rows()}>
            {(i) => (
              <view
                id={`row${i}`}
                width={400}
                height={40}
                onEnter={() => {
                  entered.push(i);
                  return true;
                }}
              />
            )}
          </For>
        </Column>
      ));
      await press('Tab');
      await press('ArrowDown');
      v.expect(focusedId()).toBe('row1');
      v.expect(focusVisible()).toBe(true);

      setRows([0]);
      await flush();
      await flush();
      v.expect(focusedId()).toBe('list');
      v.expect(focusVisible()).toBe(false);
      await press('Enter');
      v.expect(entered).toEqual([]);
    },
  );

  // A screen's exit runs on its renderer node after the element left the
  // tree (`onDestroy` returns a promise); a Presence keeps its view in the
  // tree until the exit has run. Focus must not wait for either.
  const FADE = {
    from: { alpha: 0 },
    enter: { duration: 0 },
    exit: { duration: 2000 },
  } as const;
  const entered: string[] = [];
  const enter = (id: string) => () => {
    entered.push(id);
    return true;
  };
  const ringed = (node: lng.ElementNode | undefined) =>
    node?.states.has(lng.Config.focusStateKey) === true;

  for (const [name, Leaving] of [
    [
      'a Presence',
      (props: { shown: () => boolean; children: any }) => (
        <Presence
          when={props.shown()}
          motion={FADE}
          forwardFocus={0}
          width={300}
          height={100}
        >
          {props.children}
        </Presence>
      ),
    ],
    [
      'a view whose onDestroy is running (ScreenTransition)',
      (props: { shown: () => boolean; children: any }) => (
        <Show when={props.shown()}>
          <ScreenTransition
            motion={FADE}
            forwardFocus={0}
            width={300}
            height={100}
          >
            {props.children}
          </ScreenTransition>
        </Show>
      ),
    ],
  ] as const) {
    for (const target of ['roku', 'web'] as const) {
      v.it(
        `${target}: ${name}: focus leaves its poster as the fade out starts`,
        async () => {
          lng.setCapabilities(target);
          lng.Config.animationsEnabled = true;
          entered.length = 0;
          const [shown, setShown] = createSignal(true);
          let column!: lng.ElementNode;
          let poster!: lng.ElementNode;
          try {
            app = await mountTestApp(
              () => (
                <view width={1920} height={1080}>
                  <Column id="column" ref={column} autofocus>
                    <view
                      id="neighbour"
                      width={300}
                      height={100}
                      onEnter={enter('neighbour')}
                    />
                    <Leaving shown={shown}>
                      <view
                        id="poster"
                        ref={poster}
                        width={300}
                        height={100}
                        onEnter={enter('poster')}
                      />
                    </Leaving>
                  </Column>
                </view>
              ),
              { hostPointer: target === 'web' },
            );
            await press('ArrowDown');
            v.expect(focusedId()).toBe('poster');

            setShown(false);
            await flush();
            await flush();
            // Still fading: its backend node is alive.
            v.expect(poster.parent!.destroyed).not.toBe(true);
            v.expect(ringed(poster)).toBe(false);
            if (target === 'roku') {
              // The ring is always drawn: it goes to the neighbour.
              v.expect(focusedId()).toBe('neighbour');
              v.expect(ringed(focused())).toBe(true);
            } else {
              v.expect(focused()).toBe(column);
              v.expect(ringed(column)).toBe(false);
            }
            await press('Enter');
            v.expect(entered).toEqual(target === 'roku' ? ['neighbour'] : []);

            // Nor does anything bring it back while it fades.
            await press('ArrowDown');
            v.expect(focusedId()).not.toBe('poster');
            await press('Tab');
            v.expect(focusedId()).toBe('neighbour');
            poster.setFocus();
            await flush();
            v.expect(focusedId()).toBe('neighbour');
            if (target === 'web') {
              entered.length = 0;
              app.pointer.click(150, 150);
              await flush();
              v.expect(entered).toEqual([]);
            }
          } finally {
            lng.Config.animationsEnabled = false;
          }
        },
      );
    }
  }

  v.it('a Presence that turns round can be focused again', async () => {
    lng.setCapabilities('roku');
    lng.Config.animationsEnabled = true;
    const [shown, setShown] = createSignal(true);
    try {
      app = await mountTestApp(() => (
        <Column id="column" autofocus>
          <view id="neighbour" width={300} height={100} />
          <Presence when={shown()} motion={FADE} width={300} height={100}>
            <view id="poster" width={300} height={100} />
          </Presence>
          <view id="last" width={300} height={100} />
        </Column>
      ));
      setShown(false);
      await flush();
      await press('ArrowDown');
      v.expect(focusedId()).toBe('last');
      setShown(true);
      await flush();
      await press('ArrowUp');
      v.expect(focused()!.children[0]!.id).toBe('poster');
    } finally {
      lng.Config.animationsEnabled = false;
    }
  });

  v.it('a kept-alive view taken out of the tree gives focus up', async () => {
    lng.setCapabilities('roku');
    entered.length = 0;
    const [shown, setShown] = createSignal(true);
    app = await mountTestApp(() => (
      <view width={1920} height={1080}>
        <Column id="column" autofocus>
          <view
            id="neighbour"
            width={300}
            height={100}
            onEnter={enter('neighbour')}
          />
          <Show when={shown()}>
            <KeepAlive id="contract-focus-requests">
              <view
                id="kept"
                width={300}
                height={100}
                onEnter={enter('kept')}
              />
            </KeepAlive>
          </Show>
        </Column>
      </view>
    ));
    await press('ArrowDown');
    v.expect(focusedId()).toBe('kept');
    setShown(false);
    await flush();
    await flush();
    v.expect(focusedId()).toBe('neighbour');
    await press('Enter');
    v.expect(entered).toEqual(['neighbour']);
  });

  v.it(
    'a request for a node removed before it applied leaves focus where it is',
    async () => {
      lng.setCapabilities('roku');
      let a!: lng.ElementNode;
      let b!: lng.ElementNode;
      const [showB, setShowB] = createSignal(true);
      app = await mountTestApp(() => (
        <view width={800} height={600}>
          <view id="a" ref={a} width={100} height={40} autofocus />
          <Show when={showB()}>
            <view id="b" ref={b} y={50} width={100} height={40} />
          </Show>
        </view>
      ));
      // Asked for and removed before it applied, as focus() on an element
      // that has left the document.
      b.setFocus();
      setShowB(false);
      await flush();
      await flush();
      v.expect(focused()).toBe(a);
    },
  );
});

v.describe('Tab: one key on the focus path', () => {
  const Form = (props: {
    wrap?: boolean;
    refs: Record<string, lng.ElementNode>;
  }) => (
    <view width={800} height={600}>
      <FocusGroup
        wrap={props.wrap}
        items={() => [props.refs.a, props.refs.c, props.refs.b]}
      >
        {['a', 'b', 'c'].map((id, i) => (
          <view
            id={id}
            ref={(node: lng.ElementNode) => (props.refs[id] = node)}
            y={i * 50}
            width={200}
            height={40}
            autofocus={id === 'a'}
            onEnter={() => true}
          />
        ))}
      </FocusGroup>
      <view id="after" y={200} width={200} height={40} onEnter={() => true} />
    </view>
  );

  v.it("a FocusGroup's order wins over the tree order", async () => {
    const refs: Record<string, lng.ElementNode> = {};
    app = await mountTestApp(() => <Form refs={refs} />);
    v.expect(focusedId()).toBe('a');
    await press('Tab');
    v.expect(focusedId()).toBe('c');
    await press('Tab');
    v.expect(focusedId()).toBe('b');
    // Wraps by default.
    await press('Tab');
    v.expect(focusedId()).toBe('a');
    await press('Tab', { shiftKey: true });
    v.expect(focusedId()).toBe('b');
  });

  v.it('wrap=false: Tab on the last item keeps focus there', async () => {
    const refs: Record<string, lng.ElementNode> = {};
    app = await mountTestApp(() => <Form wrap={false} refs={refs} />);
    await press('Tab');
    await press('Tab');
    v.expect(focusedId()).toBe('b');
    const tab = app.keys.down('Tab');
    app.keys.up('Tab');
    await flush();
    v.expect(focusedId()).toBe('b');
    // Taken: the browser does not move its own focus either.
    v.expect(tab.preventDefault).toHaveBeenCalled();
    await press('Tab', { shiftKey: true });
    v.expect(focusedId()).toBe('c');
  });

  v.it('focus inside an item of a FocusGroup counts as on it', async () => {
    const refs: Record<string, lng.ElementNode> = {};
    app = await mountTestApp(() => (
      <FocusGroup
        width={800}
        height={600}
        items={() => [refs.first, refs.composite, refs.last]}
      >
        <view ref={(node) => (refs.last = node)} id="last" onEnter={() => {}} />
        <view ref={(node) => (refs.composite = node)}>
          <view id="part" autofocus />
        </view>
        <view
          ref={(node) => (refs.first = node)}
          id="first"
          onEnter={() => {}}
        />
      </FocusGroup>
    ));
    v.expect(focusedId()).toBe('part');
    await press('Tab');
    v.expect(focusedId()).toBe('last');
  });

  v.it(
    'outside a FocusGroup Tab follows the tree order and Shift+Tab goes back',
    async () => {
      const enter = () => true;
      app = await mountTestApp(() => (
        <view width={800} height={600}>
          {['one', 'two', 'three'].map((id, i) => (
            <view
              id={id}
              x={i * 120}
              width={100}
              height={40}
              autofocus={i === 0}
              onEnter={() => true}
            />
          ))}
          <view x={400} width={100} height={40} ariaDisabled onEnter={enter} />
        </view>
      ));
      const tab = app.keys.down('Tab');
      app.keys.up('Tab');
      await flush();
      v.expect(focusedId()).toBe('two');
      v.expect(tab.preventDefault).toHaveBeenCalled();
      await press('Tab');
      v.expect(focusedId()).toBe('three');
      await press('Tab');
      v.expect(focusedId()).toBe('one');
      await press('Tab', { shiftKey: true });
      v.expect(focusedId()).toBe('three');
      await press('Tab', { shiftKey: true });
      v.expect(focusedId()).toBe('two');
    },
  );

  v.it('a host without a pointer still tabs', async () => {
    app = await mountTestApp(
      () => (
        <view width={800} height={600}>
          {['one', 'two'].map((id, i) => (
            <view
              id={id}
              x={i * 120}
              width={100}
              height={40}
              autofocus={i === 0}
              onEnter={() => true}
            />
          ))}
        </view>
      ),
      { hostPointer: false },
    );
    await press('Tab');
    v.expect(focusedId()).toBe('two');
  });

  v.it('an onTab handler on the path takes Tab first', async () => {
    const tabbed = v.vi.fn(() => true);
    app = await mountTestApp(() => (
      <view width={800} height={600} onTab={tabbed}>
        <view id="one" width={100} height={40} autofocus onEnter={() => true} />
        <view id="two" x={120} width={100} height={40} onEnter={() => true} />
      </view>
    ));
    await press('Tab');
    v.expect(tabbed).toHaveBeenCalledTimes(1);
    v.expect(focusedId()).toBe('one');
  });
});

v.describe('keyboard semantics on a keyboard host', () => {
  v.it(
    'Escape closes an open Modal and does not navigate; GoBack navigates',
    async () => {
      lng.setCapabilities('web');
      const back = createBackDispatcher();
      const navigation = v.vi.fn(() => true);
      back.onBack(navigation);
      const [open, setOpen] = createSignal(false);
      const close = v.vi.fn(() => setOpen(false));
      const escaped = v.vi.fn(() => false);
      app = await mountTestApp(
        () => (
          <view width={800} height={600} onEscape={escaped}>
            <view id="trigger" width={100} height={40} autofocus />
            <Modal visible={open} label="Confirm" onRequestClose={close}>
              <view id="panel" width={320} height={200} />
            </Modal>
          </view>
        ),
        { back },
      );
      v.expect(focusedId()).toBe('trigger');
      setOpen(true);
      await flush();
      await flush();
      v.expect(focusedId()).toBe('panel');

      const escape = app.keys.down('Escape', { keyCode: 27 });
      app.keys.up('Escape', { keyCode: 27 });
      v.expect(close).toHaveBeenCalledTimes(1);
      v.expect(navigation).not.toHaveBeenCalled();
      // The dialog took it on the focus path; the root's handler did not run.
      v.expect(escaped).not.toHaveBeenCalled();
      v.expect(escape.preventDefault).not.toHaveBeenCalled();
      await flush();
      await flush();
      v.expect(open()).toBe(false);
      v.expect(focusedId()).toBe('trigger');

      // Nothing open: Escape reaches the app's own handler and nothing else.
      await press('Escape');
      v.expect(escaped).toHaveBeenCalledTimes(1);
      v.expect(navigation).not.toHaveBeenCalled();

      // A Back key is Back.
      await press('GoBack');
      v.expect(navigation).toHaveBeenCalledTimes(1);
      await press('BrowserBack');
      v.expect(navigation).toHaveBeenCalledTimes(2);
    },
  );

  v.it(
    "a remote host keeps Escape as Back: the dispatcher's Back closes the Modal",
    async () => {
      lng.setCapabilities('tizen');
      const back = createBackDispatcher();
      const navigation = v.vi.fn(() => true);
      back.onBack(navigation);
      const [open, setOpen] = createSignal(false);
      const close = v.vi.fn(() => setOpen(false));
      app = await mountTestApp(
        () => (
          <view width={800} height={600}>
            <view id="trigger" width={100} height={40} autofocus />
            <Modal visible={open} label="Confirm" onRequestClose={close}>
              <view id="panel" width={320} height={200} />
            </Modal>
          </view>
        ),
        { back, hostPointer: false },
      );
      setOpen(true);
      await flush();
      await flush();
      v.expect(focusedId()).toBe('panel');
      await press('Escape');
      v.expect(close).toHaveBeenCalledTimes(1);
      v.expect(navigation).not.toHaveBeenCalled();
      await flush();
      await press('GoBack');
      v.expect(navigation).toHaveBeenCalledTimes(1);
    },
  );

  v.it('Space released on a Button presses it once', async () => {
    const pressed = v.vi.fn();
    app = await mountTestApp(() => (
      <view width={800} height={600}>
        <Button id="ok" autofocus onPress={pressed}>
          OK
        </Button>
      </view>
    ));
    v.expect(focusedId()).toBe('ok');
    app.keys.down(' ', { keyCode: 32 });
    v.expect(pressed).not.toHaveBeenCalled();
    // A held Space repeats; one press is one action.
    app.keys.down(' ', { keyCode: 32, repeat: true });
    app.keys.down(' ', { keyCode: 32, repeat: true });
    app.keys.up(' ', { keyCode: 32 });
    await flush();
    v.expect(pressed).toHaveBeenCalledTimes(1);
  });

  v.it(
    "a click on a Button's label focuses the button: Tab and Space go on from it",
    async () => {
      const pressed = v.vi.fn();
      const refs: Record<string, lng.ElementNode> = {};
      app = await mountTestApp(() => (
        <FocusGroup
          width={800}
          height={600}
          items={() => [refs.a, refs.c, refs.b]}
        >
          {['a', 'b', 'c'].map((id, i) => (
            <Button
              id={id}
              ref={(node: lng.ElementNode) => (refs[id] = node)}
              y={i * 100}
              width={200}
              height={60}
              onPress={() => pressed(id)}
            >
              {id}
            </Button>
          ))}
        </FocusGroup>
      ));
      const label = refs.a!.children[0] as lng.ElementNode;
      label.width = 20;
      label.height = 20;
      app.pointer.clickOn(label);
      await flush();
      v.expect(focused()).toBe(refs.a);
      v.expect(pressed.mock.calls).toEqual([['a']]);
      await press(' ');
      v.expect(pressed.mock.calls).toEqual([['a'], ['a']]);
      await press('Tab');
      v.expect(focused()).toBe(refs.c);
    },
  );

  v.it(
    'Space toggles a Checkbox; a handled Space presses nothing',
    async () => {
      const changed = v.vi.fn();
      const spaced = v.vi.fn(() => true);
      app = await mountTestApp(() => (
        <view width={800} height={600}>
          <Checkbox label="Wi-Fi" checked={false} onChange={changed} />
          <view y={100} width={800} height={100} onSpace={spaced}>
            <Button id="inner" onPress={changed}>
              Inner
            </Button>
          </view>
        </view>
      ));
      await press('Tab');
      v.expect(focused()?.role).toBe('checkbox');
      await press(' ');
      v.expect(changed).toHaveBeenCalledTimes(1);
      v.expect(changed).toHaveBeenLastCalledWith(true);

      await press('Tab');
      v.expect(focusedId()).toBe('inner');
      await press(' ');
      v.expect(spaced).toHaveBeenCalledTimes(1);
      v.expect(changed).toHaveBeenCalledTimes(1);
    },
  );

  v.it(
    "Space does nothing on a node that is no button; 'l' is a letter",
    async () => {
      const entered = v.vi.fn(() => true);
      const last = v.vi.fn(() => true);
      const keys: string[] = [];
      app = await mountTestApp(() => (
        <view
          width={800}
          height={600}
          onLast={last}
          onKeyPress={(event: KeyboardEvent, mapped: string | undefined) => {
            keys.push(`${event.key}:${mapped}`);
          }}
        >
          <view
            id="field"
            role="textbox"
            width={100}
            height={40}
            autofocus
            onEnter={entered}
          />
        </view>
      ));
      await press(' ');
      v.expect(entered).not.toHaveBeenCalled();
      await press('l');
      v.expect(last).not.toHaveBeenCalled();
      v.expect(keys).toEqual([' :Space', 'l:undefined']);
    },
  );
});
