import { nativeHost } from '@solid-multiplatform/platform/nativescript/host';

// Read the real UIKit container and invoke the same selector VoiceOver uses.
export async function checkPhoneSemantics(host) {
  let sink;
  const stop = nativeHost({ form: 'ios', host }).launch((context) => {
    sink = context.semantics;
  });
  let activated = 0;
  let registered;
  try {
    const button = {
      label: 'Play episode',
      role: 'button',
      bounds: () => ({ x: 20, y: 40, width: 180, height: 48 }),
      activate: () => {
        activated++;
      },
    };
    registered = sink.register(button);
    await Promise.resolve();
    const view = host.canvas.ios;
    const elements = view.accessibilityElements;
    const element = elements.objectAtIndex
      ? elements.objectAtIndex(0)
      : elements[0];
    if (
      element.accessibilityLabel !== button.label ||
      !(element.accessibilityTraits & UIAccessibilityTraitButton) ||
      element.accessibilityFrame.size.width !== 180 ||
      !element.accessibilityActivate() ||
      activated !== 1
    )
      throw new Error(
        'UIKit button geometry, role, name or activation differs',
      );
    registered.update({ ...button, label: 'Pause episode', disabled: true });
    if (
      element.accessibilityLabel !== 'Pause episode' ||
      !(element.accessibilityTraits & UIAccessibilityTraitNotEnabled) ||
      element.accessibilityActivate() ||
      activated !== 1
    )
      throw new Error('UIKit ignored updated label or disabled state');
    registered.dispose();
    registered = undefined;
    await Promise.resolve();
    if (view.accessibilityElements?.count || view.accessibilityElements?.length)
      throw new Error('disposed accessibility element still on the canvas');
    return 'UIKit button frame, traits, activation, update and removal';
  } finally {
    registered?.dispose();
    stop();
  }
}
