// `@roku-sdk/rsg-ts/runtime` for the SceneGraph tests: the renderer package's
// Roku SDK fake (a Roku that draws the Effect node: Roku OS 16 on OpenGL).
export {
  getAppMemoryMonitor,
  getDeviceInfo,
  getFontMeasure,
  whenFontReady,
} from '../../../../renderer/tests/fakes/roku-sdk.mjs';
