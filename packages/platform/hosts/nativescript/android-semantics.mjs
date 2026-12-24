// TalkBack explores virtual children of a single native view. The canvas
// keeps receiving ordinary touches and a native editor remains a real view.
const classes = {
  button: 'android.widget.Button',
  checkbox: 'android.widget.CheckBox',
  radio: 'android.widget.RadioButton',
  switch: 'android.widget.Switch',
  textbox: 'android.widget.EditText',
  searchbox: 'android.widget.EditText',
  img: 'android.widget.ImageView',
  slider: 'android.widget.SeekBar',
  progressbar: 'android.widget.ProgressBar',
  list: 'android.widget.ListView',
  heading: 'android.widget.TextView',
};

let Delegate;
function createDelegate(view, items) {
  const Helper = androidx.customview.widget.ExploreByTouchHelper;
  const Node = androidx.core.view.accessibility.AccessibilityNodeInfoCompat;
  Delegate ??= Helper.extend({
    getVirtualViewAt(x, y) {
      // A nested control is registered after the group which contains it.
      let hit = Helper.INVALID_ID;
      for (const [id, entry] of this.items) {
        if (entry.rect().contains(Math.floor(x), Math.floor(y))) hit = id;
      }
      return hit;
    },
    getVisibleVirtualViews(ids) {
      for (const [id, entry] of this.items) {
        if (!entry.rect().isEmpty()) ids.add(java.lang.Integer.valueOf(id));
      }
    },
    onPopulateNodeForVirtualView(id, info) {
      const entry = this.items.get(id);
      const node = entry?.node;
      info.setBoundsInParent(
        entry ? entry.rect() : new android.graphics.Rect(),
      );
      info.setContentDescription(node?.label ?? '');
      if (!node) return;
      // Virtual views are flat children of one view: the id names the
      // semantic parent for tools that read the tree (uiautomator, the lab).
      info.setViewIdResourceName(
        `smp:id/semantics-${id}` +
          (entry.parent === undefined ? '' : `-in-${entry.parent}`),
      );
      info.setClassName(classes[node.role] ?? 'android.view.View');
      info.setEnabled(!node.disabled);
      info.setHeading(node.role === 'heading');
      info.setSelected(node.selected === true);
      if (node.checked !== undefined) {
        info.setCheckable(true);
        info.setChecked(node.checked);
      }
      const state = [
        node.value,
        node.description,
        node.expanded === undefined
          ? undefined
          : node.expanded
            ? 'Expanded'
            : 'Collapsed',
      ]
        .filter(Boolean)
        .join(', ');
      if (state) info.setStateDescription(state);
      if (
        node.now !== undefined &&
        node.min !== undefined &&
        node.max !== undefined
      )
        info.setRangeInfo(
          Node.RangeInfoCompat.obtain(1, node.min, node.max, node.now),
        );
      if (node.activate && !node.disabled) {
        info.setClickable(true);
        info.addAction(Node.ACTION_CLICK);
      }
    },
    onPerformActionForVirtualView(id, action) {
      const node = this.items.get(id)?.node;
      if (action !== Node.ACTION_CLICK || !node?.activate || node.disabled)
        return false;
      node.activate();
      this.sendEventForVirtualView(
        id,
        android.view.accessibility.AccessibilityEvent.TYPE_VIEW_CLICKED,
      );
      return true;
    },
    onVirtualViewKeyboardFocusChanged(id, focused) {
      if (focused) this.items.get(id)?.node.focus?.();
    },
  });
  const delegate = new Delegate(view);
  delegate.items = items;
  return delegate;
}

export function androidSemantics(canvas) {
  const items = new Map();
  let next = 0;
  let view;
  let delegate;
  return {
    register(node, parent) {
      if (!view) {
        view = new android.view.View(canvas.getContext());
        canvas.addView(
          view,
          new android.widget.FrameLayout.LayoutParams(-1, -1),
        );
        delegate = createDelegate(view, items);
        androidx.core.view.ViewCompat.setAccessibilityDelegate(view, delegate);
        view.setOnHoverListener(
          new android.view.View.OnHoverListener({
            onHover: (_view, event) => delegate.dispatchHoverEvent(event),
          }),
        );
      }
      const id = ++next;
      const entry = {
        node,
        parent: parent?.id,
        rect() {
          const box = entry.node.bounds?.();
          const rect = new android.graphics.Rect();
          if (!box) return rect;
          const density = view.getResources().getDisplayMetrics().density;
          rect.set(
            Math.floor(box.x * density),
            Math.floor(box.y * density),
            Math.ceil((box.x + box.width) * density),
            Math.ceil((box.y + box.height) * density),
          );
          return rect;
        },
      };
      items.set(id, entry);
      delegate.invalidateRoot();
      return {
        id,
        update(nextNode) {
          const old = entry.node;
          entry.node = nextNode;
          delegate.invalidateVirtualView(id);
          if (nextNode.live && nextNode.label && old.label !== nextNode.label)
            view.announceForAccessibility(nextNode.label);
        },
        dispose() {
          items.delete(id);
          delegate.invalidateRoot();
          if (items.size === 0) {
            view.setOnHoverListener(null);
            androidx.core.view.ViewCompat.setAccessibilityDelegate(view, null);
            canvas.removeView(view);
            // Android may still hold a provider for the removed view. Its
            // map is empty, so a late action is harmless.
            delegate = undefined;
            view = undefined;
          }
        },
      };
    },
  };
}
