import { rootNode, type ElementNode, insert } from '@solid-multiplatform/platform';
import {
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  getOwner,
  JSX,
  onCleanup,
  runWithOwner,
} from 'solid-js';
import { WindowInsets } from '../sdk/insets.js';
import { WindowUnits } from '../sdk/themeScope.js';

export function Portal(props: { mount?: string; children: JSX.Element }) {
  let content: undefined | (() => JSX.Element);
  const mount = () => getMount(props.mount);
  const owner = getOwner();

  function getMount(mount?: string): ElementNode {
    if (!mount) return rootNode;
    return rootNode.searchChildrenById(mount) || rootNode;
  }

  createEffect(() => {
    const [clean, setClean] = createSignal(false);
    const cleanup = () => setClean(true);
    // The content runs with the declaring owner, so it inherits its context;
    // drawn at the root, it starts again from the window's insets, and the
    // theme it reads is in window units.
    content =
      content ||
      runWithOwner(owner, () =>
        createMemo(() => (
          <WindowInsets>
            <WindowUnits>{props.children}</WindowUnits>
          </WindowInsets>
        )),
      );
    createRoot((dispose) =>
      insert(mount(), () => (!clean() ? content!() : dispose()), null),
    );
    onCleanup(cleanup);
  });

  return null;
}
