import { createSignal } from 'solid-js';

export type EdgeBackHost = {
  root: { ios: UIView };
  back: {
    push(handler: () => boolean): () => void;
    onBack(handler: () => boolean, wants: () => boolean): () => void;
  };
};

export function edgeBackProbe({ root, back }: EdgeBackHost) {
  const view = root.ios;
  const status = UILabel.new();
  status.translatesAutoresizingMaskIntoConstraints = false;
  status.textColor = UIColor.whiteColor;
  status.font = UIFont.systemFontOfSize(24);
  status.isAccessibilityElement = true;
  const show = (label: string) => {
    status.text = label;
    status.accessibilityLabel = label;
  };
  show('Overlay open');
  view.addSubview(status);
  NSLayoutConstraint.activateConstraints([
    status.centerXAnchor.constraintEqualToAnchor(view.centerXAnchor),
    status.centerYAnchor.constraintEqualToAnchor(view.centerYAnchor),
  ]);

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
    status.removeFromSuperview();
  };
}
