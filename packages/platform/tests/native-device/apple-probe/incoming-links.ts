import { loadService } from '@solid-multiplatform/platform/services';

/** The simulator reads this file after each incoming link. */
export function incomingLinks(): () => void {
  const env = NSProcessInfo.processInfo.environment;
  const simulateUniversal = env.objectForKey('SOLID_UNIVERSAL_LINKS_PROBE');
  const simulateCustom = env.objectForKey('SOLID_CUSTOM_LINKS_PROBE');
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
      // The fixture uses a reserved host (no AASA server) and iOS 26 prompts
      // before `simctl openurl` launches a custom scheme. Invoke the running
      // UIKit delegate methods with real NSURL / NSUserActivity objects so the
      // host's delegate hooks and links port are exercised end-to-end.
      const deliverActivity = (url: string) => {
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
      const deliverCustom = (url: string) => {
        const app = UIApplication.sharedApplication;
        const delegate = app.delegate;
        if (
          !delegate?.applicationOpenURLOptions?.(
            app,
            NSURL.URLWithString(url),
            NSDictionary.dictionary(),
          )
        )
          throw new Error('running UIKit delegate declined the custom URL');
      };
      if (simulateUniversal) deliverActivity('https://links.example.test/cold');
      if (simulateCustom) deliverCustom('solidprobe://links/cold');
      const result = { initial: links.initial(), warm: [] as string[] };
      const write = () => report(result);
      stop = links.subscribe((link) => {
        result.warm.push(link);
        write();
      });
      write();
      if (simulateUniversal) deliverActivity('https://links.example.test/warm');
      if (simulateCustom) deliverCustom('solidprobe://links/warm');
    })
    .catch((error: unknown) => report({ error: String(error) }));
  return () => {
    active = false;
    stop();
  };
}
