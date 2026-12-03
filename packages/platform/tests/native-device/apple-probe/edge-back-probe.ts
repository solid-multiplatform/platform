import { Label, type GridLayout } from '@nativescript/core';
import type { BackDispatcher } from '@solid-multiplatform/platform';
import { createSignal } from 'solid-js';

export function edgeBackProbe({
  root,
  back,
}: {
  root: GridLayout;
  back: BackDispatcher;
}) {
  const status = new Label();
  status.horizontalAlignment = 'center';
  status.verticalAlignment = 'center';
  status.color = 'white';
  status.fontSize = 24;
  status.accessibilityEnabled = true;
  const show = (label: string) => {
    status.text = label;
    status.accessibilityLabel = label;
  };
  show('Overlay open');
  root.addChild(status);

  const [canGoBack, setCanGoBack] = createSignal(true);
  const removeNavigation = back.onBack(() => {
    if (!canGoBack()) return false;
    setCanGoBack(false);
    show('Root screen');
    return true;
  }, canGoBack);
  const removeOverlay = back.push(() => {
    removeOverlay();
    show('Detail screen');
    return true;
  });
  return () => {
    removeOverlay();
    removeNavigation();
    root.removeChild(status);
  };
}
