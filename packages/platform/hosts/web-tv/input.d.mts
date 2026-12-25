import type { InputScope, Point } from '@solid-multiplatform/platform/input';
import type { HostDefinition } from '@solid-multiplatform/platform/host';
import type { WebHostOptions } from '@solid-multiplatform/platform/host/web';

export function bindTVViewport(
  root: HTMLElement,
  width?: number,
  height?: number,
): {
  attach(): void;
  /** The stage's scale and its centring offset in the root, in CSS pixels. */
  sceneToPage(): { scale: number; x: number; y: number };
  /**
   * A client point in stage coordinates. Every call returns the same object
   * with new values: read it, do not keep it.
   */
  point(event: MouseEvent): Point;
  dispose(): void;
};
/** A Tizen key an app can take from the system besides the media keys. */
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
export interface BrowserTVInputOptions {
  /**
   * The pointer remote's mouse events. On unless `false`; a remote-only
   * build listens for no mouse.
   */
  pointer?: boolean;
  /**
   * Tizen: keys to register besides the media keys (play, pause, play/pause,
   * stop, fast-forward, rewind, next and previous track), which every app
   * registers. A registered key is the app's: the TV no longer acts on it.
   */
  remoteKeys?: readonly TizenRemoteKey[];
}
/**
 * The remote of a browser TV: W3C key names for keyCode-only and vendor key
 * events, the Tizen keys the app registers, and the pointer remote (on webOS
 * the Magic Remote: the pointer focuses what it is over). `toScene` maps a
 * client point into scene coordinates; without it the stage is 1920×1080.
 */
export function bindBrowserTV(
  target: string,
  root: HTMLElement,
  toScene?: (event: MouseEvent) => Point,
  options?: BrowserTVInputOptions & { pointer?: true },
): { input: InputScope; dispose(): void };
export function bindBrowserTV(
  target: string,
  root: HTMLElement,
  toScene: ((event: MouseEvent) => Point) | undefined,
  options: BrowserTVInputOptions,
): { input: InputScope | undefined; dispose(): void };
/**
 * The PS4 browser's pointer-only input: focus follows the pointer, a left
 * click is Select, a click on empty space presses Enter on the focused node,
 * and a browser Back key is delivered as Escape. `toScene` maps a client
 * point into scene coordinates; without it the stage is 1920×1080.
 */
export function bindPS4(
  root: HTMLElement,
  toScene?: (event: MouseEvent) => Point,
): { input: InputScope; dispose(): void };
/**
 * The browser TV host's options; `remoteKeys` are the Tizen keys the app
 * registers besides the media keys, and `ps4` binds the pointer-only PS4
 * input.
 */
export interface TVHostOptions extends Omit<WebHostOptions, 'viewport'> {
  remoteKeys?: readonly TizenRemoteKey[];
  ps4?: boolean;
}
/**
 * A browser TV's host around the web host for its engine (`webHost` or
 * `canvasHost`): the fixed TV stage fitted in the window, and the remote.
 */
export function tvHost(
  create: (options: WebHostOptions) => HostDefinition<HTMLElement>,
  options?: TVHostOptions,
): HostDefinition<HTMLElement>;
/**
 * The PlayStation 4 host: `tvHost` with `bindPS4`. `create` is `webHost`, or
 * `canvasHost` for the `--legacy` Canvas 2D build.
 */
export function ps4Host(
  create: (options: WebHostOptions) => HostDefinition<HTMLElement>,
  options?: Omit<WebHostOptions, 'viewport'>,
): HostDefinition<HTMLElement>;
