/**
 * The app's frame (design 4.4): the framework `Screen` (its background fills
 * the viewport; it keeps the safe area and, on TV, the design scale) holding
 * the platform family's navigation chrome and the route outlet. This is the
 * one place a container is told not to scroll: its only growable child is a
 * route scroller. The first focus is the route's (RouteOutlet), never the
 * chrome's.
 */
import type { JSX } from 'solid-js';
import { Screen } from '@solid-multiplatform/platform/app';
import * as variant from './Chrome';
import type { ChromeVariant } from './nav';
import { RouterProvider } from './router';
import type { RouteDef } from '../routes';

export interface ShellProps {
  /** The path to open; the host's location when omitted. */
  initial?: string;
  /** The route table; the app's own when omitted (tests pass theirs). */
  routes?: readonly RouteDef[];
  /** Mounted inside the router, beside the screen (draws nothing). */
  children?: JSX.Element;
}

/** The shell with this build's Chrome variant. */
export function Shell(props: ShellProps): JSX.Element {
  return <ShellFrame {...props} variant={variant} />;
}

/** The shell with a given Chrome variant: what `Shell` renders. */
export function ShellFrame(
  props: ShellProps & { variant: ChromeVariant },
): JSX.Element {
  const Chrome = props.variant.Chrome;
  return (
    <RouterProvider
      initial={props.initial}
      routes={props.routes}
      onBackEmpty={props.variant.backAtRoot}
    >
      <Screen
        id="shell"
        padding={0}
        gap={0}
        scroll="none"
        autofocus={false}
        safeAreaEdges={props.variant.safeAreaEdges?.()}
      >
        <Chrome />
      </Screen>
      {props.children}
    </RouterProvider>
  );
}
