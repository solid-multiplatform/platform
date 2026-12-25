/**
 * The schema of `solid-platform.config.{mjs,js,json}` at the app root.
 *
 * A `.mjs` or `.js` file default-exports this object and must not use
 * top-level await. `solid-platform init` writes the `.json` form.
 */
export type TargetName =
  | 'web'
  | 'tizen'
  | 'webos'
  | 'vizio'
  | 'ps4'
  | 'roku'
  | 'android'
  | 'android-tv'
  | 'ios'
  | 'apple-tv'
  | 'desktop';

/** Settings a target needs to sign a release. Values are never credentials. */
export interface SigningSettings {
  /** Android: path to the keystore, relative to the app root. */
  keystore?: string;
  /** Android: the key alias inside the keystore. */
  alias?: string;
  /** Android: name of the environment variable holding the keystore password. */
  storePasswordEnv?: string;
  /** Android: name of the environment variable holding the key password. */
  keyPasswordEnv?: string;
  /** Tizen: the security profile `tizen package` signs with. */
  profile?: string;
  /**
   * Roku: name of the environment variable holding the password of the
   * signing key the device was keyed with. Default `ROKU_SIGNING_PASSWORD`.
   */
  passwordEnv?: string;
  [setting: string]: string | undefined;
}

/** A font the app's text is drawn with. */
export interface AppFont {
  /** The family name text refers to; the first font is the default family. */
  family: string;
  /**
   * An MSDF atlas in `assets/fonts`, without its extension: `Lato-Regular.msdf`
   * names `Lato-Regular.msdf.png` and `Lato-Regular.msdf.json`. Used by every
   * target that draws with WebGL.
   */
  atlas?: string;
  /**
   * A font file (TTF, OTF, WOFF or WOFF2). Roku draws text from the file of
   * this name in `targets/roku/fonts`, a Canvas 2D build (`--backend canvas`,
   * `--legacy`) from the one in `assets/fonts`.
   */
  file?: string;
}

/**
 * What the generated entry of each target starts the app with. An `options`
 * export of `src/app.tsx` overrides these in code.
 */
export interface AppConfig {
  /**
   * The fonts to load. When omitted: every atlas in `assets/fonts` (on Roku
   * every font file in `targets/roku/fonts`, in a Canvas 2D build every font
   * file in `assets/fonts`), the family being the file name up to its first
   * hyphen or dot.
   */
  fonts?: AppFont[];
  /**
   * The coordinate space of the app's TV screens, such as 1920 by 1080.
   * `Screen` scales it to the device on TV targets. Phones, desktop windows
   * and the web keep the viewport's own units; pass `designSize` to `Screen`
   * to scale there too.
   */
  designSize?: { width: number; height: number };
  /** `system` (the default) follows the device's light or dark appearance. */
  theme?: 'system' | 'light' | 'dark';
  /**
   * The room kept clear at each edge of a TV picture, which the set may
   * crop. `auto` (the default) is 5% of the screen per edge on every TV but
   * Apple TV, which measures its own; a fraction applies on every TV;
   * `{ top, right, bottom, left }` is exact, in the screen's units; `0` turns
   * it off. Phones, desktop windows and the web ignore it.
   */
  overscan?:
    | 'auto'
    | number
    | { top: number; right: number; bottom: number; left: number };
}

/**
 * The desktop window's size, in layout units (the display's scale makes them
 * pixels, so a window of 1280 x 720 shows a 1280 x 720 layout at 100 % and
 * at 200 %). Fitted to the screen it opens on, keeping its proportions.
 */
export interface DesktopWindowConfig {
  /** As the window opens. 1280 when absent. */
  width?: number;
  /** As the window opens. 720 when absent. */
  height?: number;
  /** The narrowest the user can make it. No minimum when absent. */
  minWidth?: number;
  /** The shortest the user can make it. No minimum when absent. */
  minHeight?: number;
}

/** The desktop window's chrome and size, fixed when the runtime creates the window. */
export interface DesktopConfig {
  /**
   * `native` (the default) keeps the window system's title bar. `custom`
   * makes a borderless window whose scene draws `<TitleBar>`; `hidden` makes
   * a borderless window with no automatic chrome. Startup-only: the runtime
   * creates the window before the app runs. A build's `--title-bar` flag
   * wins over the packaged `resources/app.json` this becomes.
   */
  titleBar?: 'native' | 'custom' | 'hidden';
  /**
   * The window's size as it opens and its minimum size. `run desktop` passes
   * it as `--window-size`/`--min-window-size`; packaging writes it to
   * `resources/app.json`, where those flags still win.
   */
  window?: DesktopWindowConfig;
}

/** What the Tizen package declares besides the app. */
export interface TizenConfig {
  /**
   * The package id: ten letters and digits. By default it is derived from
   * `id`, so renaming the app keeps it. Set it to keep the id of an app that
   * already shipped with one from Tizen Studio or Samsung Seller Office.
   */
  packageId?: string;
  /**
   * The network origins the app may reach (`<access>` in `config.xml`): `*`,
   * the default, for any; or origins such as `https://api.example.com`, where
   * `https://*.example.com` also allows the subdomains. Without an origin a
   * Tizen app loads nothing from the network.
   */
  access?: string[];
  /**
   * More privileges, as URIs such as
   * `http://developer.samsung.com/privilege/productinfo`. The internet and
   * remote-key privileges are always declared.
   */
  privileges?: string[];
  /**
   * The oldest Tizen the default build runs on. The bundle is built for its
   * web engine (3.0: Chromium 47, 4.0: 56, 5.0: 63, 5.5: 69, 6.0: 76, 6.5:
   * 85) and `config.xml` requires it. Default `6.5` (2022 TVs).
   */
  minVersion?: '3.0' | '4.0' | '5.0' | '5.5' | '6.0' | '6.5';
  /**
   * Remote keys the app takes from the TV besides the media keys (play,
   * pause, play/pause, stop, fast-forward, rewind, next and previous track),
   * which every app registers. A registered key reaches the app and the TV
   * no longer acts on it: with the digits registered they stop changing
   * channel.
   */
  remoteKeys?: TizenRemoteKey[];
}

/** A Tizen key an app can register besides the media keys. */
export type TizenRemoteKey =
  | 'ColorF0Red'
  | 'ColorF1Green'
  | 'ColorF2Yellow'
  | 'ColorF3Blue'
  | 'ChannelUp'
  | 'ChannelDown'
  | '0'
  | '1'
  | '2'
  | '3'
  | '4'
  | '5'
  | '6'
  | '7'
  | '8'
  | '9';

/** What the webOS package declares besides the app. */
export interface WebosConfig {
  /** The app's owner, shown in the launcher and the app info dialog. */
  vendor?: string;
  /**
   * The oldest webOS the default build runs on. The bundle is built for its
   * web engine (3: Chromium 38, 4: 53, 5: 68, 6: 79, 22: 87). Without it
   * the floor is Chromium 85.
   */
  minVersion?: '3' | '4' | '5' | '6' | '22';
}

export interface SolidPlatformConfig {
  /** Fonts, design size and theme of the app. */
  app?: AppConfig;
  /** The desktop window's chrome and size. */
  desktop?: DesktopConfig;
  /**
   * Reverse-DNS application id, such as `com.example.app`. Used for the webOS
   * app id, the Tizen ids and to start the app on Android. Native projects
   * keep the id that `init` wrote into
   * `targets/<target>/nativescript.config.ts`. When `webos` is a target the
   * id has only lowercase letters, digits, `-` and `.`, and is not under
   * LG's com.palm, com.palmdts, com.webos or com.lge.
   */
  id?: string;
  /** Lowercase letters, digits and hyphens; up to 50 characters. */
  name: string;
  /**
   * The name people see: the Tizen and webOS launchers and the web app
   * manifest. Defaults to `name`. No control characters.
   */
  displayName?: string;
  /**
   * `major.minor.patch` without leading zeros, written into Tizen, webOS and
   * Roku package manifests (without a prerelease suffix). When `tizen` is a
   * target it is at most `255.255.65535`.
   */
  version?: string;
  /** The targets this app builds. Each has a directory under `targets/`. */
  targets: TargetName[];
  /**
   * One icon file, or files by size or purpose. Paths are relative to the
   * app root. The phones and the Tizen and webOS launchers take the entry
   * named after the target, else `default`, else the largest `NxN` entry;
   * the TV launcher icon is a PNG. Roku takes exact sizes: `roku-fhd` or
   * `540x405`, `roku-hd` or `290x218`, else the `roku` or `default` file
   * when it is a PNG of that size.
   */
  icons?: string | Record<string, string>;
  /**
   * One splash image, or files by purpose. Paths are relative to the app
   * root. Roku takes exact sizes: `roku-fhd` or `1920x1080`, `roku-hd` or
   * `1280x720`, `roku-sd` or `720x480`, else the `roku` or `default` file
   * when it is a PNG of that size.
   */
  splash?: string | Record<string, string>;
  deepLinks?: {
    /** Custom URL schemes without `://`, such as `myapp`. */
    schemes?: string[];
    /** Hosts whose https links open the app. */
    hosts?: string[];
  };
  /** Names of the platform services the app uses. */
  services?: string[];
  /**
   * What the video package may do beyond playing. The build writes each one
   * into the app's Android manifest or iOS Info.plist.
   */
  video?: VideoConfig;
  /** Signing settings by target. Passwords are named by environment variable, never stored. */
  signing?: Partial<Record<TargetName, SigningSettings>>;
  /** The Tizen package's ids, network origins, privileges and oldest Tizen. */
  tizen?: TizenConfig;
  /** The webOS package's vendor and oldest webOS. */
  webos?: WebosConfig;
}

export interface VideoConfig {
  /** Declare picture-in-picture support. */
  pictureInPicture?: boolean;
  /** Keep playing audio while the app is in the background. */
  backgroundPlayback?: boolean;
}

/** What targets receive as `ctx.config`: validated, with the optional lists filled in. */
export interface ResolvedConfig extends SolidPlatformConfig {
  app: AppConfig;
  desktop: DesktopConfig;
  deepLinks: { schemes: string[]; hosts: string[] };
  services: string[];
  video: Required<VideoConfig>;
  signing: Partial<Record<TargetName, SigningSettings>>;
  tizen: TizenConfig & { privileges: string[]; remoteKeys: TizenRemoteKey[] };
  webos: WebosConfig;
  /** The file the settings came from. */
  source: string;
}

export function validateConfig(
  raw: unknown,
  source?: string,
  allowed?: readonly string[],
): ResolvedConfig;
export function loadConfig(root: string): ResolvedConfig;
export function findConfig(root: string): string | undefined;
export const configFiles: string[];
