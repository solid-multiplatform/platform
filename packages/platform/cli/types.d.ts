import type { ResolvedConfig, TargetName } from './config.d.ts';

export type { ResolvedConfig, TargetName };

export interface ExecResult {
  /** The exit code, or null when the tool could not be started or a signal ended it. */
  status: number | null;
  stdout: string | Uint8Array;
  /** What the tool wrote, or why it could not be started. */
  stderr: string | Uint8Array;
  /** The signal that ended the tool. */
  signal?: string;
}

export interface ExecOptions {
  cwd?: string;
  /** `inherit` streams the tool's output to the terminal until it exits. */
  stdio?: 'pipe' | 'inherit';
  /** Return stdout as bytes, for screenshots. */
  binary?: boolean;
  /**
   * Set by the context, not by callers: the arguments are one command line
   * already quoted for cmd.exe (a `.cmd` or `.bat` tool on Windows).
   */
  verbatim?: boolean;
}

export interface SpawnOptions {
  cwd?: string;
  /** Called with each line the tool prints, on stdout or stderr. */
  onLine?(line: string): void;
  /** As in `ExecOptions`. */
  verbatim?: boolean;
}

/** A tool that keeps running: a tunnel to a TV. */
export interface RunningTool {
  /** Settles when the tool has ended: its exit code, or null and why (it could not start, or the signal that ended it). */
  exited: Promise<{ status: number | null; reason?: string }>;
  /** Ends the tool. Does nothing once it has ended. */
  stop(): void;
}

/** Everything a target may use to look at or change the machine. Tests replace all of it. */
export interface TargetContext {
  /** The app directory. */
  root: string;
  /** The project settings, loaded and validated on first use. Throws outside an app directory. */
  readonly config: ResolvedConfig;
  env: Record<string, string | undefined>;
  /** `process.platform`: `linux`, `darwin`, `win32`. */
  platform: string;
  arch: string;
  nodeVersion: string;
  /**
   * Runs a tool to its end. On Windows a `.cmd` or `.bat` tool runs through
   * cmd.exe with its arguments quoted, and npm and Corepack through their
   * JavaScript entries. A test's `exec` replaces only the start of the
   * process and receives that command line.
   */
  exec(bin: string, args: string[], options?: ExecOptions): ExecResult;
  /** Starts a tool that keeps running, as `exec` starts one. */
  spawn(bin: string, args: string[], options?: SpawnOptions): RunningTool;
  /** The full path of a tool on PATH, or null. */
  which(bin: string): string | null;
  /** This machine's IPv4 addresses on its networks, loopback excluded: where a TV reaches a server. */
  networkAddresses(): string[];
  exists(file: string): boolean;
  /** Names in a directory; empty when it does not exist. */
  readdir(dir: string): string[];
  readFile(file: string): string;
  /** The size of a file in bytes; undefined when it does not exist. */
  fileSize(file: string): number | undefined;
  /** Writes a file, creating its directory. */
  writeFile(file: string, data: string | Uint8Array): void;
  /** Prints one line. Values of device and credential variables are removed. */
  out(line: string): void;
  err(line: string): void;
  /** Test seam for the build step of `run` and `package`. */
  buildProject?: (
    root: string,
    target: string,
    options: BuildOptions,
  ) => void | Promise<void>;
  /** Test seam for `cli/roku-device.mjs`. */
  rokuDevice?: RokuDeviceModule;
  /** Test seam for `cli/tv-inspector.mjs`. */
  tvInspector?: TVInspectorModule;
}

/** The client of a TV's web inspector (the Chrome DevTools protocol). */
export interface TVInspectorModule {
  /**
   * Prints the console of the app's page at `origin` (`http://host:port`)
   * until `signal` aborts or the page closes. Resolves with why it stopped;
   * an abort while the page is still being reached is `stopped` too.
   */
  logs(
    origin: string,
    options: TVInspectorPage & {
      out(line: string): void;
      signal: AbortSignal;
    },
  ): Promise<'stopped' | 'closed'>;
  /** A PNG of the app's page at `origin`. An abort of `signal` ends every step. */
  screenshot(
    origin: string,
    options: TVInspectorPage & { signal: AbortSignal },
  ): Promise<Uint8Array>;
}

/** Which page of an inspector is the app's. */
export interface TVInspectorPage {
  /** The page whose address contains this id is the app's. */
  appId: string;
  /**
   * The inspector serves this app only (Tizen's debug mode): its one page
   * is the app's whatever its address. Otherwise (webOS) another app's page
   * is never read.
   */
  appOnly: boolean;
}

export interface RokuDeviceModule {
  rokuDevice(env?: Record<string, string | undefined>): unknown;
  deviceInfo(device: unknown): Promise<{
    model?: string;
    softwareVersion?: string;
    developerEnabled?: boolean;
  }>;
  sideload(device: unknown, zipFile: string): Promise<unknown>;
  /** Signs the app in the developer slot; resolves with the .pkg bytes. */
  signPackage(
    device: unknown,
    options: { appName: string; password: string },
  ): Promise<Uint8Array>;
  launch(device: unknown, appId?: string): Promise<unknown>;
  screenshot(device: unknown): Promise<Uint8Array>;
  readConsole(
    device: unknown,
    onLine: (line: string) => boolean | void,
    timeoutMs?: number,
  ): { done: Promise<string[]>; stop(): void };
}

export interface Check {
  name: string;
  status: 'ok' | 'missing' | 'skipped';
  /** What was found, or how to fix it. Never a credential or a device address. */
  detail: string;
  /** A missing or skipped check that stops this target from building. */
  blocksBuild?: boolean;
}

export interface BuildOptions {
  /** Phone device or simulator chosen for a development session. */
  device?: string;
  /** `true` serves or launches after building; `plugins` runs desktop plugins only. */
  dev?: boolean | 'plugins';
  /**
   * A browser TV's or the PS4's Canvas 2D build for Chromium 38, in
   * `dist-legacy`: `backend: 'canvas'` at the oldest floor.
   */
  legacy?: boolean;
  /** What draws a browser TV or PS4 build. Default `webgl`. */
  backend?: 'webgl' | 'canvas';
  /** `dev web`: the address the dev server listens on. */
  host?: string;
}

export interface RunOptions {
  /** A device id from `solid-platform devices`. */
  device?: string;
  /** Use what the last build produced. */
  build?: boolean;
  /** web, vizio and ps4: the port to serve on; 0 picks a free one. */
  port?: number;
  /** web, vizio and ps4: the address to serve on. Default 127.0.0.1; `0.0.0.0` is every network. */
  host?: string;
  /** A browser TV's or the PS4's build, as `build` takes them. */
  legacy?: boolean;
  backend?: 'webgl' | 'canvas';
}

export interface LogOptions {
  device?: string;
  /** Stop after this many milliseconds. Default: until interrupted. */
  timeoutMs?: number;
}

export interface ScreenshotOptions {
  device?: string;
  /** Where the PNG is written. */
  file: string;
}

export interface TargetDefinition {
  name: TargetName;
  /** Targets in one family share a toolchain. */
  family: 'web' | 'browser-tv' | 'roku' | 'android' | 'apple' | 'desktop';
  /** Targets that list the same devices (Android and Android TV); default `family`. */
  deviceGroup?: string;
  /** One line for `solid-platform --help`. */
  summary: string;
  doctor(ctx: TargetContext): Check[] | Promise<Check[]>;
  build(ctx: TargetContext, options: BuildOptions): void | Promise<void>;
  run?(ctx: TargetContext, options: RunOptions): unknown;
  package?(ctx: TargetContext, options: BuildOptions): void | Promise<void>;
  /** Prints the devices this target can run on. */
  devices?(ctx: TargetContext): void | Promise<void>;
  logs?(ctx: TargetContext, options: LogOptions): void | Promise<void>;
  screenshot?(
    ctx: TargetContext,
    options: ScreenshotOptions,
  ): void | Promise<void>;
}
