const webURL = (activity) =>
  activity?.activityType === 'NSUserActivityTypeBrowsingWeb'
    ? activity.webpageURL?.absoluteString
    : undefined;

function items(set, receive) {
  const list = set?.allObjects;
  for (let i = 0; list && i < list.count; i++) receive(list.objectAtIndex(i));
}

/**
 * Capture the launch URL and route later deliveries through the links port.
 * The NativeScript scene delegate forwards warm scene deliveries to the app
 * delegate hooks. On a cold scene start UIKit supplies the connection options
 * instead, so read those before the scene mounts.
 */
export function captureAppleLinks(application) {
  if (typeof application?.addDelegateHandler !== 'function') return undefined;
  let initial = null;
  let delivered = false;
  const queued = [];
  const listeners = new Set();
  const receive = (link) => {
    if (typeof link !== 'string' || !link) return false;
    if (listeners.size) {
      for (const listener of Array.from(listeners)) listener(link);
    } else if (!delivered && initial === null) initial = link;
    else queued.push(link);
    return true;
  };
  application.addDelegateHandler('applicationOpenURLOptions', (_app, url) =>
    receive(url?.absoluteString),
  );
  application.addDelegateHandler(
    'applicationContinueUserActivityRestorationHandler',
    (_app, activity) => receive(webURL(activity)),
  );
  application.on('sceneWillConnect', ({ connectionOptions }) => {
    items(connectionOptions?.URLContexts, (context) =>
      receive(context?.URL?.absoluteString),
    );
    items(connectionOptions?.userActivities, (activity) =>
      receive(webURL(activity)),
    );
  });
  return {
    initial: () => initial,
    subscribe(listener) {
      delivered = true;
      listeners.add(listener);
      for (const link of queued.splice(0)) listener(link);
      return () => listeners.delete(listener);
    },
  };
}
