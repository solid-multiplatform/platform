import type { LinksPort } from '../sdk/services.js';

interface AppControl {
  uri?: string;
  data?: { key: string; value: string[] }[];
}
interface TVWindow extends Window {
  tizen?: {
    application: {
      getCurrentApplication(): {
        getRequestedAppControl(): { appControl: AppControl } | null;
      };
    };
  };
  webOSSystem?: { launchParams?: string };
  PalmSystem?: { launchParams?: string };
}

function decoded(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

// Hosts can pass a URL directly. Preserve arbitrary application parameters
// under the target's deeplink scheme, as the Roku links provider does.
function link(target: string, params: unknown): string | null {
  if (typeof params === 'string') return params || null;
  if (!params || typeof params !== 'object' || Array.isArray(params))
    return null;
  const record = params as Record<string, unknown>;
  if (typeof record.url === 'string' && record.url) return record.url;
  const query = Object.keys(record).map((key) => {
    const value = record[key];
    return (
      encodeURIComponent(key) +
      '=' +
      encodeURIComponent(
        typeof value === 'string' ? value : JSON.stringify(value),
      )
    );
  });
  return query.length ? target + '://deeplink?' + query.join('&') : null;
}

export function tvLaunchLinks(
  target: 'tizen' | 'webos',
  win: TVWindow = window,
) {
  const listeners = new Set<(url: string) => void>();
  const fromTizen = () => {
    try {
      const request = win.tizen?.application
        .getCurrentApplication()
        .getRequestedAppControl()?.appControl;
      if (request?.uri) return request.uri;
      const payload = decoded(
        request?.data?.find((item) => item.key === 'PAYLOAD')?.value[0],
      );
      return link(
        target,
        payload && typeof payload === 'object' && 'values' in payload
          ? decoded(payload.values)
          : payload,
      );
    } catch {
      return null;
    }
  };
  const cold =
    target === 'tizen'
      ? fromTizen()
      : link(
          target,
          decoded((win.webOSSystem ?? win.PalmSystem)?.launchParams),
        );
  let pending = cold;
  const deliver = (url: string | null) => {
    if (!url) return;
    if (listeners.size) listeners.forEach((callback) => callback(url));
    else pending = url;
  };
  const tizen = () => deliver(fromTizen());
  const launch = (event: Event) => {
    const value = link(target, (event as CustomEvent).detail);
    if (value !== cold) deliver(value);
  };
  const relaunch = (event: Event) =>
    deliver(link(target, (event as CustomEvent).detail));
  const locationChange = () => deliver(win.location.href);
  if (target === 'tizen') win.addEventListener('appcontrol', tizen);
  else {
    win.document.addEventListener('webOSLaunch', launch);
    win.document.addEventListener('webOSRelaunch', relaunch);
  }
  win.addEventListener('popstate', locationChange);
  win.addEventListener('hashchange', locationChange);
  const port: LinksPort = {
    initial: () => pending ?? win.location.href,
    subscribe(callback) {
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
      };
    },
  };
  return {
    port,
    dispose() {
      win.removeEventListener('appcontrol', tizen);
      win.document.removeEventListener('webOSLaunch', launch);
      win.document.removeEventListener('webOSRelaunch', relaunch);
      win.removeEventListener('popstate', locationChange);
      win.removeEventListener('hashchange', locationChange);
      listeners.clear();
    },
  };
}
