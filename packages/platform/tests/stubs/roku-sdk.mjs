// `@roku-sdk/rsg-ts` and `@roku-sdk/components` stand-ins, for the tests that
// mount the Roku host's anchor (tests/host/roku-*-anchor.test.tsx). The
// anchor's definition is its setup function, which the test runs itself.
export const defineAnchorNode = (_config, setup) => setup;
export const FieldType = {
  String: (value) => value,
  Boolean: (value) => value,
};
/** The props the anchor last gave its key handler, for a test that reads them. */
export const keyHandler = { props: undefined };
export const KeyHandler = (props) => {
  keyHandler.props = props;
  return undefined;
};
