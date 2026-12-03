import { loadService } from '@solid-multiplatform/platform/services';

/** The simulator reads this file after each incoming link. */
export function incomingLinks(): () => void {
  const simulate = NSProcessInfo.processInfo.environment.objectForKey(
    'SOLID_UNIVERSAL_LINKS_PROBE',
  );
  const path =
    NSSearchPathForDirectoriesInDomains(9, 1, true).firstObject +
    '/incoming-links.json';
  const report = (value: unknown) =>
    NSString.stringWithString(
      JSON.stringify(value),
    ).writeToFileAtomicallyEncodingError(path, true, NSUTF8StringEncoding);
  let stop = () => {};
  let active = true;
  void loadService('links')
    .then((links) => {
      if (!active) return;
      // The fixture uses a reserved host. Invoke the same delegate method with
      // a real NSUserActivity instead of claiming that its AASA was verified.
      const deliver = (url: string) => {
        const activity = NSUserActivity.alloc().initWithActivityType(
          NSUserActivityTypeBrowsingWeb,
        );
        activity.webpageURL = NSURL.URLWithString(url);
        const app = UIApplication.sharedApplication;
        const delegate = app.delegate;
        if (
          !delegate?.applicationContinueUserActivityRestorationHandler?.(
            app,
            activity,
            () => {},
          )
        )
          throw new Error(
            'running UIKit delegate declined the browsing activity',
          );
      };
      if (simulate) deliver('https://links.example.test/cold');
      const result = { initial: links.initial(), warm: [] as string[] };
      const write = () => report(result);
      stop = links.subscribe((link) => {
        result.warm.push(link);
        write();
      });
      write();
      if (simulate) deliver('https://links.example.test/warm');
    })
    .catch((error: unknown) => report({ error: String(error) }));
  return () => {
    active = false;
    stop();
  };
}
