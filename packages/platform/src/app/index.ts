/**
 * `@solid-multiplatform/platform/app`: the one import an app is written
 * with. Re-exports only: importing a name costs that name's module and
 * nothing else. Everything here is also available from its own subpath.
 */

// Reactivity and control flow.
export {
  ErrorBoundary,
  For,
  Index,
  Match,
  Show,
  Switch,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
} from 'solid-js';

// Components that need no coordinates.
export { Screen, type ScreenProps } from '../primitives/Screen.jsx';
export { Text, type TextProps } from '../primitives/Text.jsx';
export {
  AnimatedNumber,
  type AnimatedNumberProps,
} from '../primitives/AnimatedNumber.jsx';
export {
  SelectableText,
  type SelectableTextProps,
} from '../primitives/SelectableText.jsx';
export { Button, type ButtonProps } from '../primitives/Button.jsx';
export { List, type ListProps } from '../primitives/List.jsx';
export {
  TextField,
  SearchField,
  type TextFieldProps,
  type SearchFieldProps,
} from '../primitives/TextField.jsx';
export { Spacer } from '../primitives/Spacer.jsx';

// Layout, lists and images.
export { Row } from '../primitives/Row.jsx';
export { Column } from '../primitives/Column.jsx';
export { Grid } from '../primitives/Grid.jsx';
export {
  LayoutTransition,
  type LayoutTransitionProps,
} from '../primitives/LayoutTransition.jsx';
export { VirtualColumn, VirtualRow } from '../primitives/Virtual.jsx';
export { VirtualGrid } from '../primitives/VirtualGrid.jsx';
export { Image } from '../primitives/Image.jsx';
export { Visible } from '../primitives/Visible.jsx';

// Overlays and feedback.
export { Modal } from '../primitives/Modal.jsx';
export { Presence, type PresenceProps } from '../primitives/Presence.jsx';
export {
  SharedElementFlight,
  type SharedElementBounds,
  type SharedElementFlightProps,
} from '../primitives/SharedElementFlight.jsx';
export { Toast } from '../primitives/Toast.jsx';
export { Alert } from '../primitives/Alert.jsx';
export { Sheet } from '../primitives/Sheet.jsx';
export { AppErrorBoundary } from '../primitives/AppErrorBoundary.jsx';

// Routing. `Route`, `useNavigate` and the rest come from `@solidjs/router`.
export { HashRouter } from '../primitives/router.js';
export { KeepAliveRoute } from '../primitives/KeepAlive.jsx';
export {
  ScreenTransition,
  type ScreenTransitionProps,
} from '../primitives/ScreenTransition.jsx';
// Screen history with keyed focus restore.
export {
  createScreenHistory,
  type ScreenChange,
  type ScreenEntry,
  type ScreenFocusSnapshot,
  type ScreenHistory,
  type ScreenHistoryOptions,
  type ScreenRestoreContext,
  type ScreenRestoreResult,
  type ScreenRestoreStatus,
} from '../primitives/screenHistory.js';
export {
  ScreenStack,
  type ScreenStackProps,
} from '../primitives/ScreenStack.jsx';

// The host, plugins and services, without props.
export {
  available,
  deviceColorScheme,
  useBattery,
  useColorScheme,
  useConnectivity,
  useDesignSize,
  useHost,
  useLifecycle,
  useLocale,
  useMediaBase,
  usePlugin,
  usePlugins,
  useViewport,
  type HostInfo,
} from './hooks.js';
export { useBreakpoint } from '../sdk/responsive.js';
export { loadService } from '../sdk/registry.js';
export {
  deviceInfo,
  impact,
  keepAwake,
  openExternal,
  readClipboard,
  share,
  writeClipboard,
} from '../sdk/device.js';
export { setupI18n, t } from '../sdk/i18n.js';

// Theme.
export { defineTheme, type ThemeOverrides } from './theme.js';
export {
  ThemeProvider,
  useTheme,
  useUiFamily,
  type Theme,
  type UiFamily,
} from '../sdk/theme.jsx';

// The types of the optional `options` export of `src/app.tsx`.
export type { AppSettings } from './entry.js';
export { HostScope } from './context.js';
export type { DesignSize } from './context.js';
