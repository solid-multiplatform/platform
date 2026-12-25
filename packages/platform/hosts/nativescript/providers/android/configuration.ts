import type { AndroidApp } from './runtime.js';

type Listener = (configuration: android.content.res.Configuration) => void;

interface Registration {
  listeners: Set<Listener>;
  callbacks: android.content.ComponentCallbacks;
}

const registrations = new WeakMap<AndroidApp, Registration>();

/**
 * Calls `listener` with the application's new `Configuration` on every
 * change the activity handles itself (its manifest's `configChanges`: night
 * mode, locale, layout direction, font scale, ...), until the returned
 * function is called. Every listener shares one `ComponentCallbacks`
 * registration on the application, made while one listens; it runs on a
 * change only.
 */
export function onConfigurationChanged(
  app: AndroidApp,
  listener: Listener,
): () => void {
  let registration = registrations.get(app);
  if (!registration) {
    const listeners = new Set<Listener>();
    const callbacks = new android.content.ComponentCallbacks({
      onConfigurationChanged(configuration) {
        for (const each of Array.from(listeners)) each(configuration);
      },
      onLowMemory() {},
    });
    app.context.registerComponentCallbacks(callbacks);
    registration = { listeners, callbacks };
    registrations.set(app, registration);
  }
  const { listeners, callbacks } = registration;
  // A function given twice is two listeners.
  const own: Listener = (configuration) => listener(configuration);
  listeners.add(own);
  return () => {
    if (!listeners.delete(own) || listeners.size) return;
    app.context.unregisterComponentCallbacks(callbacks);
    registrations.delete(app);
  };
}

/** The application's configuration now. */
export const configurationOf = (
  app: AndroidApp,
): android.content.res.Configuration =>
  app.context.getResources().getConfiguration();
