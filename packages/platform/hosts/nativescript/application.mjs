// These are the same target launchers the generated entries call. Import
// only the selected one: its native classes exist on that platform alone.
const loaders = {
  android: () => import('../android/index.mjs').then((m) => m.runAndroid),
  'android-tv': () =>
    import('../android-tv/index.mjs').then((m) => m.runAndroidTV),
  ios: () => import('../ios/index.mjs').then((m) => m.runIOS),
  'apple-tv': () => import('../apple-tv/index.mjs').then((m) => m.runAppleTV),
};

export async function loadNativeLauncher(target) {
  return loaders[target]();
}
