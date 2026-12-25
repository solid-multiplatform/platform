import type { Rect } from '../../../../src/sdk/input.js';
import type { SystemGesturesPort } from '../../../../src/sdk/systemGestures.js';
import { activityOf, sdk, type AndroidApp } from './runtime.js';

/**
 * Where an edge swipe is the app's rather than Back:
 * `View.setSystemGestureExclusionRects` on the window's decor view, from
 * Android 10 (API 29); nothing before it, where there is no gesture
 * navigation. The scene is drawn edge to edge from the window's origin, so
 * a scene rect times the display density is the decor view's pixels.
 * Android honours at most 200 dp along each side edge. Synchronous: the SDK
 * calls it when the scene settles after a change.
 */
export function systemGestures(app: AndroidApp): SystemGesturesPort {
  return {
    exclude(rects: readonly Rect[]) {
      if (sdk() < 29) return;
      const decor = activityOf(app).getWindow().getDecorView();
      const density = decor.getResources().getDisplayMetrics().density;
      const list = new java.util.ArrayList<android.graphics.Rect>();
      for (const rect of rects)
        list.add(
          new android.graphics.Rect(
            Math.floor(rect.x * density),
            Math.floor(rect.y * density),
            Math.ceil((rect.x + rect.width) * density),
            Math.ceil((rect.y + rect.height) * density),
          ),
        );
      decor.setSystemGestureExclusionRects(list);
    },
  };
}
