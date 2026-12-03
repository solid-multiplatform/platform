import * as v from 'vitest';
import { adaptPlayer } from '../../video/adapt.mjs';
import { playerConformance } from '../../video/conformance.mjs';
import { createRokuPlayer } from '../../video/roku.mjs';

/**
 * The Roku host bridge with a firmware behind it that plays a ten-second
 * title: it answers the adapter's commands with the events the host sends,
 * and its clock moves only when the test calls `elapse`.
 */
function rokuFirmware(duration = 10) {
  const listeners = new Set();
  const sent = [];
  let position = 0;
  let playing = false;
  const emit = (event) => {
    for (const listener of Array.from(listeners)) listener(event);
  };
  const state = (value) =>
    emit({ type: 'state', state: value, position, duration });
  const answer = (command) => {
    switch (command.op) {
      case 'open':
        playing = false;
        if (command.url.includes('missing'))
          return emit({ type: 'error', code: 404, message: 'Not Found' });
        position = command.startAt ?? 0;
        emit({
          type: 'tracks',
          audio: [
            { id: 'a1', label: 'English', language: 'en', available: true },
            { id: 'a2', label: 'Español', language: 'es', available: true },
          ],
          text: [{ id: 't1', label: 'English CC', available: true }],
          selectedAudioId: 'a1',
          selectedTextId: null,
        });
        state('paused');
        return emit({ type: 'ready' });
      case 'play':
        playing = true;
        return state('playing');
      case 'pause':
        playing = false;
        return state('paused');
      case 'seek':
        position = command.seconds;
        return emit({ type: 'position', position });
    }
  };
  return {
    sent,
    send(json) {
      const command = JSON.parse(json);
      sent.push(command);
      // The bridge is two SceneGraph fields: an answer comes on a later turn.
      queueMicrotask(() => answer(command));
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    features: () => ({}),
    async elapse(seconds) {
      if (playing) {
        position = Math.min(duration, position + seconds);
        emit({ type: 'position', position });
        if (position === duration) {
          playing = false;
          state('finished');
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}

const root = () => ({ type: 'group', children: [], props: {} });

v.describe('Roku player behind the player contract', () => {
  let firmware;
  const harness = {
    create() {
      firmware = rokuFirmware();
      return adaptPlayer(createRokuPlayer(root(), { host: firmware }));
    },
    source: { src: 'https://example.test/movie.mp4' },
    missing: { src: 'https://example.test/missing.mp4' },
    elapse: (seconds) => firmware.elapse(seconds),
    tolerance: 0,
  };
  for (const c of playerConformance(harness)) v.it(c.name, c.run);

  v.it('reports what SceneGraph can do', () => {
    const player = harness.create();
    v.expect(player.capabilities).toEqual({
      engine: 'scenegraph',
      rate: false,
      volume: false,
      mute: true,
      audioTracks: true,
      textTracks: true,
      quality: false,
      headers: true,
      drm: [],
      pip: false,
      autoPip: false,
      backgroundAudio: false,
    });
  });

  v.it('sends a source with headers and a type to the host', async () => {
    const player = harness.create();
    await player.load({
      src: 'https://example.test/stream',
      type: 'application/vnd.apple.mpegurl',
      headers: { Authorization: 'Bearer x' },
      startAt: 3,
    });
    v.expect(firmware.sent[0]).toMatchObject({
      op: 'open',
      url: 'https://example.test/stream',
      streamFormat: 'hls',
      httpHeaders: { Authorization: 'Bearer x' },
      startAt: 3,
      paused: true,
    });
    v.expect(player.snapshot.position).toBe(3);
    await player.dispose();
    v.expect(firmware.sent.at(-1).op).toBe('dispose');
  });
});
