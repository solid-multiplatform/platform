import { Application } from '@nativescript/core';
import { createInputScope } from '@solid-multiplatform/platform/input';
import { bindAndroidPointer } from './android-pointer.mjs';
/** The OS owns pointer identity. Cancellation also clears long-press deadlines. */
export function bindSceneTouch(canvas, target) {
  const scope = createInputScope();
  // Android: the host owns the canvas view's touch and pointer listeners.
  const unbind =
    target === 'android'
      ? bindAndroidPointer(canvas.android, scope)
      : bindIOSTouch(canvas, scope);
  Application.on('suspend', scope.cancelAll);
  return {
    input: scope,
    dispose() {
      unbind();
      Application.off('suspend', scope.cancelAll);
      scope.dispose();
    },
  };
}

function bindIOSTouch(canvas, scope) {
  const touch = (e) => {
    if (e.action === 'cancel') {
      scope.cancelAll();
      return;
    }
    // NativeScript reports the changed UIKit touches in ios.touches.
    const touches = e.ios?.touches;
    if (!touches) return;
    for (let i = 0, list = touches.allObjects; i < list.count; i++) {
      const t = list.objectAtIndex(i);
      const id = t.hash,
        loc = t.locationInView(canvas.ios),
        point = { x: loc.x, y: loc.y };
      if (e.action === 'down') scope.down(id, point);
      else if (e.action === 'move') scope.move(id, point, false);
      else scope.up(id, point);
    }
  };
  canvas.on('touch', touch);
  return () => canvas.off('touch', touch);
}
