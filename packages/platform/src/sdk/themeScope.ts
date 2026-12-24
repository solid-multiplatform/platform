/**
 * The theme's plumbing, kept out of the public `theme` module: the context
 * `ThemeProvider` fills, the marker a portal puts on the subtree it draws at
 * the window's origin, and the record of which type sizes a theme sets
 * itself.
 */
import {
  createComponent,
  createContext,
  useContext,
  type Accessor,
  type JSX,
} from 'solid-js';
import type { Theme, ThemeTypography } from './theme.jsx';

export interface ThemeScope {
  /** The provider's theme, in the app's units. None outside every provider. */
  theme?: Accessor<Theme>;
  /**
   * True in a subtree drawn at the window's origin (a portal): sizes read
   * there are in window units, not a `Screen`'s design units.
   */
  window: boolean;
}

export const ThemeContext = createContext<ThemeScope>({ window: false });

/**
 * Marks a subtree drawn at the window's origin wherever it is declared: the
 * theme read inside it is in window units. Context follows the owner, not
 * the drawing, so a portal says so itself.
 */
export function WindowUnits(props: { children?: JSX.Element }): JSX.Element {
  return units(true, props);
}

/**
 * Marks a subtree drawn in the app's design units again: a `Screen` scales
 * its content by the design size wherever it is, inside a portal too.
 */
export function DesignUnits(props: { children?: JSX.Element }): JSX.Element {
  return units(false, props);
}

function units(inWindow: boolean, props: { children?: JSX.Element }) {
  const parent = useContext(ThemeContext);
  return createComponent(ThemeContext.Provider, {
    value: { theme: parent.theme, window: inWindow },
    get children() {
      return props.children;
    },
  });
}

/**
 * Type sizes a theme sets itself, by the `typography` object that carries
 * them. A typography the framework made (a built-in theme's, one
 * `defineTheme` or a provider made) is listed with only the sizes the app
 * chose; the others follow the UI family. A typography an app wrote by hand
 * is not listed: every size in it is the app's.
 */
export const ownSizes = new WeakMap<
  ThemeTypography,
  Partial<ThemeTypography>
>();
