// VoiceOver asks for each frame in screen coordinates when it explores the
// canvas. Native editors are siblings of the canvas and keep their own tree.
let Element;
function elementClass() {
  Element ??= UIAccessibilityElement.extend(
    {
      get accessibilityFrame() {
        const rect = this.sceneNode?.bounds?.();
        if (!rect) return CGRectZero;
        return UIAccessibilityConvertFrameToScreenCoordinates(
          CGRectMake(rect.x, rect.y, rect.width, rect.height),
          this.accessibilityContainer,
        );
      },
      accessibilityActivate() {
        const node = this.sceneNode;
        if (!node?.activate || node.disabled) return false;
        node.activate();
        return true;
      },
    },
    { name: 'SolidSceneAccessibilityElement' },
  );
  return Element;
}

export function iosSemantics(canvas) {
  const elements = new Set();
  const roles = {
    button: UIAccessibilityTraitButton,
    checkbox: UIAccessibilityTraitButton,
    radio: UIAccessibilityTraitButton,
    switch: UIAccessibilityTraitButton,
    menuitem: UIAccessibilityTraitButton,
    tab: UIAccessibilityTraitButton,
    link: UIAccessibilityTraitLink,
    img: UIAccessibilityTraitImage,
    heading: UIAccessibilityTraitHeader,
    searchbox: UIAccessibilityTraitSearchField,
  };
  let queued = false;
  const refresh = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      canvas.accessibilityElements = elements.size
        ? Array.from(elements)
        : null;
      if (UIAccessibilityIsVoiceOverRunning())
        UIAccessibilityPostNotification(
          UIAccessibilityLayoutChangedNotification,
          null,
        );
    });
  };
  return {
    register(node) {
      const entry = elementClass()
        .alloc()
        .initWithAccessibilityContainer(canvas);
      entry.isAccessibilityElement = true;
      const update = (next) => {
        const previous = entry.sceneNode;
        entry.sceneNode = next;
        entry.accessibilityLabel = next.label;
        entry.accessibilityHint = next.description ?? null;
        entry.accessibilityValue =
          next.value ?? (next.now === undefined ? null : String(next.now));
        entry.accessibilityTraits =
          (roles[next.role] ?? UIAccessibilityTraitNone) |
          (next.disabled ? UIAccessibilityTraitNotEnabled : 0) |
          (next.selected || next.checked ? UIAccessibilityTraitSelected : 0);
        if (
          next.live &&
          previous &&
          previous.label !== next.label &&
          UIAccessibilityIsVoiceOverRunning()
        )
          UIAccessibilityPostNotification(
            UIAccessibilityAnnouncementNotification,
            next.label,
          );
      };
      update(node);
      elements.add(entry);
      refresh();
      return {
        update,
        dispose() {
          entry.sceneNode = undefined;
          elements.delete(entry);
          refresh();
        },
      };
    },
  };
}
