// `@roku-sdk/rsg-ts` and `@roku-sdk/components` stand-ins, for a test that
// mounts the Roku host's anchor (tests/host/roku-launch-anchor.test.tsx). The
// anchor's definition is its setup function, which the test runs itself.
export const defineAnchorNode = (_config, setup) => setup;
export const FieldType = {
  String: (value) => value,
  Boolean: (value) => value,
};
export const KeyHandler = () => undefined;
