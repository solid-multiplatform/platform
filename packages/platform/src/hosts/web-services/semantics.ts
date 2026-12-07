import type {
  Semantics,
  SemanticsHandle,
  SemanticsRole,
  SemanticsSink,
} from '../../sdk/semantics.js';

const DIALOG = '[role="dialog"],[role="alertdialog"]';
const isDialog = (role: SemanticsRole) =>
  role === 'dialog' || role === 'alertdialog';

interface Mirrored {
  node: Semantics;
  el: HTMLElement;
  /** Kept from assistive technology while a dialog is open elsewhere. */
  masked: boolean;
}

/**
 * Browser accessibility nodes for canvas content. Real editors have their own
 * native semantics. The hidden tree mirrors the scene so screen readers can
 * enumerate roles, labels, values and actions without a platform-specific API.
 * Items nest as the scene does, a dialog takes everything outside it out of
 * reach, and the browser's focus follows the scene's.
 */
export function browserSemantics(
  root: HTMLElement,
): SemanticsSink & { dispose(): void } {
  const doc = root.ownerDocument;
  const tree = doc.createElement('div');
  root.appendChild(tree);
  tree.style.cssText =
    'position:absolute;top:0;left:0;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)';
  const registered = new Set<Mirrored>();
  const elements = new WeakMap<SemanticsHandle, Mirrored>();
  let dialogs = 0;
  /** Set while this code moves the browser's focus, which is not the user's doing. */
  let forwarding = false;
  /** The element of the item the scene's focus is on. */
  let current: HTMLElement | undefined;

  // An editor in the surface holds the browser's focus while it is open.
  // When it is removed (a text field closes) the focus falls to the page
  // body, and the scene's has not moved: give it back to the scene's item.
  // This runs when a child of the surface is added or removed, and at no
  // other time.
  const Observer = doc.defaultView?.MutationObserver;
  const editors =
    Observer === undefined
      ? undefined
      : new Observer(() => {
          if (
            current === undefined ||
            !current.isConnected ||
            doc.activeElement !== doc.body
          )
            return;
          forwarding = true;
          try {
            current.focus({ preventScroll: true });
          } finally {
            forwarding = false;
          }
        });
  editors?.observe(root, { childList: true });

  const mask = (entry: Mirrored) => {
    const masked =
      dialogs > 0 &&
      !isDialog(entry.node.role) &&
      entry.el.closest(DIALOG) === null &&
      entry.el.querySelector(DIALOG) === null;
    if (masked === entry.masked) return;
    entry.masked = masked;
    if (masked) {
      entry.el.setAttribute('aria-hidden', 'true');
      entry.el.setAttribute('inert', '');
    } else {
      entry.el.removeAttribute('aria-hidden');
      entry.el.removeAttribute('inert');
    }
  };
  const maskAll = () => registered.forEach(mask);

  return {
    register(initial: Semantics, parent?: SemanticsHandle) {
      const el = doc.createElement(
        initial.role === 'button' ? 'button' : 'div',
      );
      if (el instanceof HTMLButtonElement) el.type = 'button';
      const entry: Mirrored = { node: initial, el, masked: false };
      let text: Text | undefined;
      const attribute = (name: string, value: unknown) => {
        if (value === undefined) el.removeAttribute(name);
        else el.setAttribute(name, String(value));
      };
      function update(node: Semantics) {
        const wasDialog = isDialog(entry.node.role);
        entry.node = node;
        el.setAttribute('role', node.role);
        el.setAttribute('aria-label', node.label);
        el.setAttribute('aria-disabled', String(!!node.disabled));
        el.tabIndex = !node.disabled && node.activate ? 0 : -1;
        attribute('aria-checked', node.checked);
        attribute('aria-selected', node.selected);
        attribute('aria-expanded', node.expanded);
        attribute('aria-valuetext', node.value);
        attribute('aria-description', node.description);
        attribute(
          'aria-level',
          node.role === 'heading' ? (node.level ?? 2) : undefined,
        );
        attribute('aria-modal', isDialog(node.role) ? true : undefined);
        attribute('aria-valuemin', node.min);
        attribute('aria-valuemax', node.max);
        attribute('aria-valuenow', node.now);
        attribute('aria-live', node.live);
        // A live region announces its text, not its label.
        if (node.live !== undefined || node.role === 'status') {
          if (text === undefined) {
            text = doc.createTextNode('');
            el.insertBefore(text, el.firstChild);
          }
          if (text.data !== node.label) text.data = node.label;
        } else if (text !== undefined) {
          text.remove();
          text = undefined;
        }
        if (isDialog(node.role) !== wasDialog) {
          dialogs += wasDialog ? -1 : 1;
          maskAll();
        }
      }
      el.addEventListener('focus', () => {
        if (!forwarding && !entry.node.disabled) entry.node.focus?.();
      });
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!entry.node.disabled) entry.node.activate?.();
      });
      // Keys go on to the scene's focus manager, which has the same node
      // focused. Enter would also click a button: once is enough.
      el.addEventListener('keydown', (e) => {
        if ((e as KeyboardEvent).key === 'Enter' && e.target === el)
          e.preventDefault();
      });

      const inside = parent === undefined ? undefined : elements.get(parent);
      let outer: HTMLElement = el;
      // A list holds list items; whatever else is put in one gets wrapped.
      if (inside?.node.role === 'list' && initial.role !== 'listitem') {
        outer = doc.createElement('div');
        outer.setAttribute('role', 'listitem');
        outer.appendChild(el);
      }
      (inside?.el ?? tree).appendChild(outer);
      registered.add(entry);
      if (isDialog(initial.role)) dialogs++;
      update(initial);
      if (isDialog(initial.role)) maskAll();
      else mask(entry);

      const handle: SemanticsHandle = {
        update(next: Semantics) {
          update(next);
        },
        focus() {
          current = el;
          const holder = doc.activeElement;
          // Focus an editor or another page control holds is left alone.
          if (
            holder === el ||
            (holder !== null && holder !== doc.body && !tree.contains(holder))
          )
            return;
          forwarding = true;
          try {
            el.focus({ preventScroll: true });
          } finally {
            forwarding = false;
          }
        },
        dispose() {
          if (!registered.delete(entry)) return;
          if (current === el) current = undefined;
          outer.remove();
          if (isDialog(entry.node.role)) {
            dialogs--;
            maskAll();
          }
        },
      };
      elements.set(handle, entry);
      return handle;
    },
    dispose: () => {
      editors?.disconnect();
      current = undefined;
      registered.clear();
      dialogs = 0;
      tree.remove();
    },
  };
}
