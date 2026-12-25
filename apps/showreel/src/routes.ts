/**
 * The route table (design 6). The route is the state: everything a deep link
 * must reproduce lives in the path and its query. Each screen is a lazy
 * module, so a route costs nothing until it is visited. `sample` is a
 * concrete path the smoke tour opens; `pending` says honestly which unit and
 * milestones the real screen waits for.
 */
import type { Component } from 'solid-js';
import { lazy } from '@solid-multiplatform/platform/primitives';
import { labById } from './labs/catalog';

export type RouteId =
  | 'home'
  | 'browse'
  | 'search'
  | 'library'
  | 'settings'
  | 'title'
  | 'play'
  | 'labs'
  | 'lab';

export type TabId = 'home' | 'browse' | 'search' | 'library' | 'settings';

export interface RouteDef {
  id: RouteId | (string & {});
  /** `/`, `/title/:id`: matched by the framework's `matchRoute`. */
  pattern: string;
  /** The tab the route belongs to, for the navigation chrome. */
  tab?: TabId;
  title: string;
  component: Component;
  /** A concrete path that opens the route. */
  sample: string;
  /**
   * Set while the screen is a placeholder: what it waits for. A function
   * when it depends on the path's parameters (each lab arrives on its own).
   */
  pending?:
    | string
    | ((params: Readonly<Record<string, string>>) => string | undefined);
}

/** What the route at `match` waits for, or undefined when it is built. */
export function pendingOf(match: {
  def: RouteDef;
  params: Readonly<Record<string, string>>;
}): string | undefined {
  const pending = match.def.pending;
  return typeof pending === 'function' ? pending(match.params) : pending;
}

const productScreens =
  'Arrives with app-u05: needs layout:constraints, scroll:viewport and images:contract.';
const accountScreens =
  'Arrives with app-u06: needs layout:constraints and scroll:viewport.';

export const routes: readonly RouteDef[] = [
  {
    id: 'home',
    pattern: '/',
    tab: 'home',
    title: 'Home',
    component: lazy(() => import('./screens/home')),
    sample: '/',
    pending: productScreens,
  },
  {
    id: 'browse',
    pattern: '/browse',
    tab: 'browse',
    title: 'Browse',
    component: lazy(() => import('./screens/browse')),
    sample: '/browse',
    pending: productScreens,
  },
  {
    id: 'search',
    pattern: '/search',
    tab: 'search',
    title: 'Search',
    component: lazy(() => import('./screens/search')),
    sample: '/search',
    pending:
      'Arrives in wave 2: needs the editor session API (input) and insets:signals for the keyboard.',
  },
  {
    id: 'library',
    pattern: '/library',
    tab: 'library',
    title: 'Library',
    component: lazy(() => import('./screens/library')),
    sample: '/library',
    pending: accountScreens,
  },
  {
    id: 'settings',
    pattern: '/settings',
    tab: 'settings',
    title: 'Settings',
    component: lazy(() => import('./screens/settings')),
    sample: '/settings',
    pending: accountScreens,
  },
  {
    id: 'title',
    pattern: '/title/:id',
    title: 'Title',
    component: lazy(() => import('./screens/title')),
    sample: '/title/t0042',
    pending: productScreens,
  },
  {
    id: 'play',
    pattern: '/play/:id',
    title: 'Player',
    component: lazy(() => import('./screens/play')),
    sample: '/play/t0042',
    pending: accountScreens,
  },
  {
    id: 'labs',
    pattern: '/labs',
    tab: 'settings',
    title: 'Labs',
    component: lazy(() => import('./labs/index')),
    sample: '/labs',
  },
  {
    id: 'lab',
    pattern: '/lab/:lab',
    tab: 'settings',
    title: 'Lab',
    component: lazy(() => import('./labs/lab')),
    sample: '/lab/diagnostics',
    pending: (params) => {
      const lab = labById(params['lab'] ?? '');
      return lab === undefined
        ? 'There is no such lab.'
        : lab.arrives === undefined
          ? undefined
          : 'Arrives with ' + lab.arrives + '.';
    },
  },
];

/** The navigation chrome's destinations, in order. */
export interface TabDef {
  id: TabId;
  label: string;
  /** An icon the app ships in `assets/icons/png`. */
  icon: string;
  /** The tab's root path. */
  path: string;
}

export const tabs: readonly TabDef[] = [
  { id: 'home', label: 'Home', icon: 'nav-home', path: '/' },
  { id: 'browse', label: 'Browse', icon: 'nav-browse', path: '/browse' },
  { id: 'search', label: 'Search', icon: 'nav-search', path: '/search' },
  { id: 'library', label: 'Library', icon: 'nav-library', path: '/library' },
  {
    id: 'settings',
    label: 'Settings',
    icon: 'nav-settings',
    path: '/settings',
  },
];
