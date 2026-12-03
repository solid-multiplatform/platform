// One `CapabilityError` to an app. The platform and the video package each
// have a class of that name (the video package's engines run without the
// platform), and `instanceof` with either is true for the other's errors, so
// a `catch` does not depend on which one was imported.
import * as v from 'vitest';
import {
  CapabilityError as PlayerCapabilityError,
  PlayerError,
} from '../../video/contract.mjs';
import { createFakePlayer } from '../../video/fake.mjs';
import {
  CapabilityError,
  loadService,
  resetServices,
} from '../src/sdk/registry.js';
import { installServices } from '../src/sdk/registry.js';
import { webServices } from '../src/hosts/web-services/index.js';

v.describe('CapabilityError', () => {
  v.it("the platform's class catches a player's capability error", async () => {
    const player = createFakePlayer({ capabilities: { pip: false } });
    const error = await player.enterPip().catch((caught: unknown) => caught);
    v.expect(error).toBeInstanceOf(PlayerCapabilityError);
    v.expect(error).toBeInstanceOf(CapabilityError);
    v.expect((error as CapabilityError).capability).toBe('pip');
  });

  v.it("the video package's class catches a missing service", async () => {
    resetServices();
    try {
      const error = await loadService('videoSurface').catch(
        (caught: unknown) => caught,
      );
      v.expect(error).toBeInstanceOf(CapabilityError);
      v.expect(error).toBeInstanceOf(PlayerCapabilityError);
    } finally {
      installServices(webServices);
    }
  });

  v.it('nothing else is one', () => {
    for (const other of [
      new PlayerError('aborted', 'Overtaken'),
      new Error('CapabilityError'),
      Object.assign(new Error('x'), { name: 'CapabilityError' }),
      { name: 'CapabilityError', capability: 7 },
      null,
      undefined,
      'CapabilityError',
    ]) {
      v.expect(other instanceof CapabilityError).toBe(false);
      v.expect(other instanceof PlayerCapabilityError).toBe(false);
    }
  });

  v.it('subclasses keep their own instance checks', () => {
    class ServiceUnavailable extends CapabilityError {}
    class PlaybackUnavailable extends PlayerCapabilityError {}
    const service = new CapabilityError('videoSurface');
    const playback = new PlayerCapabilityError('pip');
    for (const error of [service, playback]) {
      v.expect(error).not.toBeInstanceOf(ServiceUnavailable);
      v.expect(error).not.toBeInstanceOf(PlaybackUnavailable);
    }
    const customService = new ServiceUnavailable('videoSurface');
    v.expect(customService).toBeInstanceOf(ServiceUnavailable);
    v.expect(customService).toBeInstanceOf(PlayerCapabilityError);
    const customPlayback = new PlaybackUnavailable('pip');
    v.expect(customPlayback).toBeInstanceOf(PlaybackUnavailable);
    v.expect(customPlayback).toBeInstanceOf(CapabilityError);
  });
});
