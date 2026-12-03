import { Application, File, knownFolders } from '@nativescript/core';
import { loadService } from '@solid-multiplatform/platform/services';

/** The simulator reads this file after each incoming link. */
export function incomingLinks(): () => void {
  const simulate = NSProcessInfo.processInfo.environment.objectForKey(
    'SOLID_UNIVERSAL_LINKS_PROBE',
  );
  const report = File.fromPath(
    knownFolders.documents().path + '/incoming-links.json',
  );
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
        const delegate = Application.ios.delegate.prototype;
        delegate.applicationContinueUserActivityRestorationHandler.call(
          app.delegate,
          app,
          activity,
          () => {},
        );
      };
      if (simulate) deliver('https://links.example.test/cold');
      const result = { initial: links.initial(), warm: [] as string[] };
      const write = () => report.writeTextSync(JSON.stringify(result));
      stop = links.subscribe((link) => {
        result.warm.push(link);
        write();
      });
      write();
      if (simulate) deliver('https://links.example.test/warm');
    })
    .catch((error: unknown) =>
      report.writeTextSync(JSON.stringify({ error: String(error) })),
    );
  return () => {
    active = false;
    stop();
  };
}
