# Deep links

Set `deepLinks` in `solid-platform.config.json` to register the URLs an Android or Apple app can open.

```json
{
  "deepLinks": {
    "schemes": ["myapp"],
    "hosts": ["links.example.com"]
  }
}
```

A custom scheme such as `myapp://album/42` works with the installed app. Web URLs such as `https://links.example.com/album/42` also need the website and signed application to establish their association.

The native build adds the configured filters to Android’s launcher activity and URL types to Apple’s `Info.plist`. For web hosts it adds verified HTTP/HTTPS filters on Android and `applinks:` entries in Apple’s `app.entitlements`. It preserves custom entries and removes the CLI’s entries when the config is removed. Supply DNS names without a protocol, path, or port. A leading `*.` selects subdomains. Include the bare domain separately if it should open the app.

## Android App Links

Serve `/.well-known/assetlinks.json` on each associated host as `application/json` over HTTPS without a redirect. The association needs the app’s Android package name and the SHA-256 fingerprint of its signing certificate. With Play App Signing, use the Play app-signing certificate. The relation is `delegate_permission/common.handle_all_urls`. [Android Digital Asset Links](https://developer.android.com/training/app-links/configure-assetlinks)

## Apple Universal Links

Serve `/.well-known/apple-app-site-association` without a filename extension or redirect on each associated host. Declare the app identifier in `applinks.details`. It consists of the App ID prefix followed by the bundle ID. Use `components` to select paths, and enable Associated Domains in the signing profile used on a device. [Apple Associated Domains](https://developer.apple.com/documentation/xcode/supporting-associated-domains)

## Routing an incoming URL

`loadService('links')` returns a port whose `initial()` reads the launch URL and whose `subscribe()` delivers links while the app is running. Use `bindDeepLinks` with your navigation stack to reset the route on launch and push later routes onto the stack. Match the URL’s host or custom scheme and validate its path and parameters before routing.

The Android emulator check uses cold and warm custom-scheme intents and grants the fixture’s reserved HTTPS domain a local verification state to exercise Android’s resolver. The iOS simulator check uses `simctl openurl` for cold and warm custom-scheme launches. Its universal-link portion constructs `NSUserActivity` values and sends them through the app delegate. These checks exercise routing and the generated bundles. Verify the hosted association separately against the signed app. [Android verification](https://developer.android.com/training/app-links/verify-android-applinks) · [Apple Universal Links](https://developer.apple.com/documentation/xcode/supporting-universal-links-in-your-app)
