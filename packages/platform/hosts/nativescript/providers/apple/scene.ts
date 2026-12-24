/** The app's window scene, for the UIKit calls that are made on a scene. */
export function windowScene(): UIWindowScene | undefined {
  const scenes = UIApplication.sharedApplication.connectedScenes.allObjects;
  for (let i = 0; i < scenes.count; i++) {
    const scene = scenes.objectAtIndex(i);
    if (scene instanceof UIWindowScene) return scene;
  }
  return undefined;
}

/**
 * The app's window: its scene's key window, else the scene's first, else the
 * application delegate's (an app without a scene).
 */
export function appWindow(): UIWindow | undefined {
  const scene = windowScene();
  return (
    scene?.keyWindow ??
    scene?.windows.firstObject ??
    UIApplication.sharedApplication.delegate?.window ??
    undefined
  );
}
