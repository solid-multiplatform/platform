/**
 * When the app's launch is complete, for a host whose platform measures it.
 *
 * Roku's certification times a launch from the press of the app's tile to
 * the `AppLaunchComplete` beacon, which must come when the home screen is
 * drawn and takes input (or when playback starts, for a deep link into a
 * video). A sign-in or profile dialog shown before home is marked with
 * `AppDialogInitiate` and `AppDialogComplete`, so the time a user spends in
 * it does not count.
 *
 * Shared app code calls {@link launchReady} and {@link launchDialog} on every
 * target. Where no host measures a launch they do nothing.
 */
import { serviceAvailable, withService } from './registry.js';

export interface LaunchReadyOptions {
  /**
   * `playback`: the launch is complete when the video starts playing, not
   * now. For a launch that deep-links straight into playback.
   */
  after?: 'playback';
}

/** A dialog shown before home opens (`start`) or closes (`end`). */
export type LaunchDialogPhase = 'start' | 'end';

export interface LaunchPort {
  /**
   * The home screen (or what the launch opened) is drawn and takes input.
   * A host completes the launch once; a later call does nothing.
   */
  ready(options?: LaunchReadyOptions): void;
  /** A dialog before home opened or closed. A misuse is reported, not thrown. */
  dialog(phase: LaunchDialogPhase): void;
}

declare module './registry.js' {
  interface ServiceProviders {
    launch: LaunchPort;
  }
}

/**
 * Tell the host the launch is complete: the home screen, or the screen a
 * deep link opened, is drawn and takes input. Call it once its content is
 * in, not when a loading screen is up. Does nothing where no host measures
 * a launch, and on Roku unless the host was started with
 * `rokuHost({ launch: 'manual' })`.
 */
export function launchReady(options?: LaunchReadyOptions): void {
  if (serviceAvailable('launch') === 'unavailable') return;
  void withService('launch', (port) => port.ready(options));
}

/**
 * Mark a dialog the user must answer before home (sign-in, profile choice,
 * terms): `start` as it opens, `end` as it closes, before
 * {@link launchReady}. Does nothing where no host measures a launch.
 */
export function launchDialog(phase: LaunchDialogPhase): void {
  if (serviceAvailable('launch') === 'unavailable') return;
  void withService('launch', (port) => port.dialog(phase));
}
