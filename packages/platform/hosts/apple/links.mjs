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
 * instead, so read those before the scene mounts. NativeScript may hand
 * those same URL and activity objects to the delegate hooks as well (core
 * 9.1.4's deliverLaunchPayloads, right after sceneWillConnect): each is
 * received once.
 */
export function captureAppleLinks(application) {
  if (typeof application?.addDelegateHandler !== 'function') return undefined;
  let initial = null;
  let delivered = false;
  const queued = [];
  const listeners = new Set();
  // The connection options' objects already received, until a hook gets
  // the same object. A later delivery of the same address is a new object.
  const launch = new Set();
  const receive = (link) => {
    if (typeof link !== 'string' || !link) return false;
    if (listeners.size) {
      for (const listener of Array.from(listeners)) listener(link);
    } else if (!delivered && initial === null) initial = link;
    else queued.push(link);
    return true;
  };
  application.addDelegateHandler(
    'applicationOpenURLOptions',
    (_app, url) => launch.delete(url) || receive(url?.absoluteString),
  );
  application.addDelegateHandler(
    'applicationContinueUserActivityRestorationHandler',
    (_app, activity) => launch.delete(activity) || receive(webURL(activity)),
  );
  application.on('sceneWillConnect', ({ connectionOptions }) => {
    items(connectionOptions?.URLContexts, (context) => {
      if (receive(context?.URL?.absoluteString)) launch.add(context.URL);
    });
    items(connectionOptions?.userActivities, (activity) => {
      if (receive(webURL(activity))) launch.add(activity);
    });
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
