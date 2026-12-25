import { createMemo, createRoot, type Accessor } from 'solid-js';
import { useCapabilities } from './capabilities.js';
import { isTelevision, windowSize } from './viewport.js';

export type Breakpoint = 'compact' | 'medium' | 'expanded';

export interface Breakpoints {
  compact: number;
  medium: number;
  expanded: number;
}

/** Material 3 window classes: compact phone, medium tablet, expanded desktop. */
export const defaultBreakpoints: Breakpoints = {
  compact: 0,
  medium: 600,
  expanded: 960,
};

/** Resolve the window class for a width. */
export function breakpointFor(
  width: number,
  breakpoints: Breakpoints = defaultBreakpoints,
): Breakpoint {
  if (width >= breakpoints.expanded) return 'expanded';
  if (width >= breakpoints.medium) return 'medium';
  return 'compact';
}

// One memo for the app: a reader runs again when the class changes, not on
// every resize, and never for insets or the keyboard.
const windowClass = createRoot(() =>
  createMemo(() => breakpointFor(windowSize().width)),
);

/**
 * Reactive window class from the window's width. This is the Flutter
 * `LayoutBuilder` / CSS media-query contract without a platform-specific hook.
 */
export const breakpoint: Accessor<Breakpoint> = () => windowClass();

/** Alias for `breakpoint`, mirroring the other `use…` accessors. */
export const useBreakpoint: Accessor<Breakpoint> = breakpoint;

/**
 * The platform's horizontal layout margin, in scene units: the space a
 * screen keeps between the safe area and its content on the left and right.
 * 0 on a TV, where the safe area (the overscan floor) is the margin, as on
 * tvOS and Android TV. iOS: 16 at compact width and 20 wider (UIKit's
 * system minimum layout margins). Android, the web and desktop: 16 at
 * compact width and 24 wider (Material's window margins). Never vertical:
 * neither platform has a top or bottom margin. Reactive; `Screen` pads by it
 * unless given a `padding`.
 */
export function layoutMargin(): number {
  const target = useCapabilities().target;
  if (isTelevision(target)) return 0;
  if (breakpoint() === 'compact') return 16;
  return target === 'ios' ? 20 : 24;
}

export type ResponsiveValue<T> =
  | T
  | {
      compact?: T;
      medium?: T;
      expanded?: T;
    };

const isResponsiveMap = <T>(
  value: ResponsiveValue<T>,
): value is { compact?: T; medium?: T; expanded?: T } =>
  typeof value === 'object' &&
  value !== null &&
  ('compact' in value || 'medium' in value || 'expanded' in value);

/**
 * Pick the value for the current window class, falling back to the nearest
 * smaller class. `resolveResponsive({ compact: 1, expanded: 3 })` returns 1 on
 * tablets and 3 on desktops.
 */
export function resolveResponsive<T>(
  value: ResponsiveValue<T>,
  current: Breakpoint = breakpoint(),
): T {
  if (!isResponsiveMap(value)) return value;
  if (current === 'expanded' && value.expanded !== undefined) {
    return value.expanded;
  }
  if (current !== 'compact' && value.medium !== undefined) {
    return value.medium;
  }
  if (value.compact !== undefined) return value.compact;
  if (value.medium !== undefined) return value.medium;
  return value.expanded as T;
}
