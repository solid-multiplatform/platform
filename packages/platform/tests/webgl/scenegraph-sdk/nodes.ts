// Device boundary for the SceneGraph tests: the renderer package's Roku SDK
// fake, so the Chromium tests and the renderer's node tests run one fake (writes
// in transaction order, an event-driven render thread, the motion component's
// model). The renderer and Solid are real.
export {
  createElement,
  device,
  insertNode,
  setProp,
  tmTransaction,
} from '../../../../renderer/tests/fakes/roku-sdk.mjs';
export type {
  DeviceView,
  FakeNode,
} from '../../../../renderer/tests/fakes/roku-sdk.mjs';
