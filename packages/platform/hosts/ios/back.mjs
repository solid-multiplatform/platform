import { createEffect, createRoot } from 'solid-js';

const UIGestureRecognizerStateEnded = 3;
const UIUserInterfaceLayoutDirectionRightToLeft = 1;
const UIRectEdgeLeft = 2;
const UIRectEdgeRight = 8;
let EdgeBackTarget;

/** Bind the iOS leading edge to the app's existing Back precedence. */
export function bindIOSEdgeBack(view, back) {
  EdgeBackTarget ??= NSObject.extend(
    {
      recognize(gesture) {
        this.onGesture?.(gesture);
      },
    },
    {
      name: 'SolidEdgeBackTarget',
      exposedMethods: {
        recognize: {
          returns: interop.types.void,
          params: [UIGestureRecognizer],
        },
      },
    },
  );
  const target = EdgeBackTarget.new();
  const gesture = UIScreenEdgePanGestureRecognizer.alloc().initWithTargetAction(
    target,
    'recognize',
  );
  const rtl =
    view.effectiveUserInterfaceLayoutDirection ===
    UIUserInterfaceLayoutDirectionRightToLeft;
  const direction = rtl ? -1 : 1;
  gesture.edges = rtl ? UIRectEdgeRight : UIRectEdgeLeft;
  gesture.enabled = back.wants();
  target.onGesture = (pan) => {
    if (pan.state !== UIGestureRecognizerStateEnded || !back.wants()) return;
    const distance = direction * pan.translationInView(view).x;
    const speed = direction * pan.velocityInView(view).x;
    const threshold = Math.min(90, view.bounds.size.width * 0.22);
    if (distance >= threshold || (distance >= 20 && speed >= 450))
      back.handle();
  };
  view.addGestureRecognizer(gesture);
  const stop = createRoot((dispose) => {
    createEffect(() => {
      gesture.enabled = back.wants();
    });
    return dispose;
  });
  return () => {
    stop();
    gesture.enabled = false;
    view.removeGestureRecognizer(gesture);
    target.onGesture = undefined;
  };
}
