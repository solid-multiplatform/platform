/**
 * The machine-readable state dump (design 7.4): what is on screen, where
 * focus is and whether its ring is drawn, how far each scroller has moved,
 * and what the last overflow audit found, read on request. Fields arrive
 * with the unit that brings them (frames app-u04, images app-u05); there are
 * no placeholders.
 */
import {
  isElementNode,
  rootNode,
  useCapabilities,
  type ElementNode,
} from '@solid-multiplatform/platform';
import { useBreakpoint, useViewport } from '@solid-multiplatform/platform/app';
import type { PlatformTarget } from '@solid-multiplatform/platform/capabilities';
import type { Breakpoint } from '@solid-multiplatform/platform/responsive';
import type { Router } from '../shell/router';
import { pendingOf } from '../routes';
import { focusIds } from './snapshot';
import {
  focusPath,
  isFocusVisible,
} from '@solid-multiplatform/platform/focusManager';

/** The app's version: solid-platform.config.json's (a test keeps them equal). */
export const APP_VERSION = '0.1.0';

export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface AppState {
  v: 1;
  run?: string;
  app: {
    version: string;
    target: PlatformTarget;
    breakpoint: Breakpoint;
    viewport: {
      width: number;
      height: number;
      scale: number;
      framebufferWidth: number;
      framebufferHeight: number;
    };
    safeArea: Insets;
    theme: 'dark' | 'light';
    reducedMotion: boolean;
    /** Where the build staged the app's media. */
    media: string;
  };
  route: {
    path: string;
    id: string;
    params: Record<string, string>;
    depth: number;
    status: 'ready' | 'pending' | 'error';
  };
  /** `visible`: the focus ring is drawn (the focus-visibility policy). */
  focus: { id?: string; path: string[]; visible: boolean };
  scroll: { id: string; x: number; y: number }[];
  renderer: { nodes: number };
  /** The last `audit` command's result; absent until one ran. */
  audit?: AuditSummary;
}

/** What the overflow audit found on one route (automation/audit.ts). */
export interface AuditSummary {
  /** The path the scene showed when it was audited. */
  route: string;
  /** How many findings; `findings` has one line for each. */
  count: number;
  findings: string[];
  /** Bounded texts the backend gave no line geometry for: text not drawn. */
  textUnmeasured: number;
  /** Nodes the audit walked. */
  visited: number;
}

/** What the dump reads from the running app. */
export interface AppHandle {
  router: Router;
  /** The colour scheme of the theme the app draws with. */
  scheme: () => 'dark' | 'light';
  run?: string;
  /** The media base (`useMediaBase()`, read where the app is mounted). */
  media: string;
  /** The last `audit` command's result (automation/commands.ts sets it). */
  audit?: AuditSummary;
}

/**
 * Every id'd scroller and how far its content has moved: a clipping node
 * whose first child is the content it scrolls, at rest at the top (the
 * route scroller, the only scroller until scroll:viewport).
 */
function scrollers(root: ElementNode): AppState['scroll'] {
  const out: AppState['scroll'] = [];
  const walk = (node: ElementNode) => {
    const content = node.children[0];
    if (
      node.clipping === true &&
      typeof node.id === 'string' &&
      node.id !== '' &&
      content !== undefined &&
      isElementNode(content)
    ) {
      out.push({ id: node.id, x: 0, y: -(content.y ?? 0) });
    }
    for (const child of node.children) if (isElementNode(child)) walk(child);
  };
  walk(root);
  return out;
}

function countNodes(node: ElementNode): number {
  let count = 1;
  for (const child of node.children)
    if (isElementNode(child)) count += countNodes(child);
  return count;
}

export function appState(handle: AppHandle): AppState {
  const view = useViewport();
  const route = handle.router.current();
  const status = handle.router.status();
  const focused = focusPath()[0];
  return {
    v: 1,
    ...(handle.run !== undefined && { run: handle.run }),
    app: {
      version: APP_VERSION,
      target: useCapabilities().target,
      breakpoint: useBreakpoint(),
      viewport: {
        width: view.width,
        height: view.height,
        scale: view.scale,
        framebufferWidth: view.framebufferWidth,
        framebufferHeight: view.framebufferHeight,
      },
      safeArea: { ...view.safeArea },
      theme: handle.scheme(),
      reducedMotion: view.reducedMotion,
      media: handle.media,
    },
    route: {
      path: route.path,
      id: route.def.id,
      params: { ...route.params },
      depth: handle.router.depth(),
      status:
        status === 'error'
          ? 'error'
          : pendingOf(route) !== undefined
            ? 'pending'
            : 'ready',
    },
    focus: {
      ...(typeof focused?.id === 'string' &&
        focused.id !== '' && { id: focused.id }),
      path: focusIds(),
      visible: isFocusVisible(),
    },
    scroll: scrollers(rootNode),
    renderer: { nodes: countNodes(rootNode) - 1 },
    ...(handle.audit !== undefined && { audit: handle.audit }),
  };
}
