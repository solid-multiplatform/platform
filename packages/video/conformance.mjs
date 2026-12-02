/**
 * Behaviour every player must share, checked through the contract alone. An
 * engine's test builds a harness (see `conformance.d.mts`) and runs each
 * returned case with its own test runner:
 *
 *   for (const c of playerConformance(harness)) test(c.name, c.run);
 *
 * The cases use no test-runner API, so the same list runs under node:test,
 * Vitest in jsdom or a browser, and inside an app on a device.
 */

function fail(message) {
  throw new Error('player conformance: ' + message);
}
function equal(actual, expected, what) {
  if (actual !== expected)
    fail(`${what}: expected ${String(expected)}, got ${String(actual)}`);
}

// Which methods each capability gates, called on a loaded player.
const GATED = {
  rate: [(p) => p.setRate(2)],
  volume: [(p) => p.setVolume(0.5)],
  mute: [(p) => p.setMuted(true)],
  audioTracks: [(p) => p.selectAudioTrack('none')],
  textTracks: [(p) => p.selectTextTrack(null)],
  quality: [(p) => p.selectQuality(null)],
  pip: [(p) => p.enterPip(), (p) => p.exitPip()],
  autoPip: [(p) => p.setAutoPip(true)],
  backgroundAudio: [(p) => p.setBackgroundAudio(true)],
};
const DRM_SYSTEMS = ['widevine', 'playready', 'fairplay', 'clearkey'];

export function playerConformance(h) {
  const tolerance = h.tolerance ?? 0.5;
  const near = (actual, expected, what) => {
    if (!(Math.abs(actual - expected) <= tolerance))
      fail(`${what}: expected about ${expected}, got ${actual}`);
  };
  // Waits for the engine, in playback time: up to 15 seconds of it.
  const until = async (player, test, what) => {
    for (let step = 0; step < 150 && !test(player.snapshot); step++)
      await h.elapse(0.1);
    if (!test(player.snapshot))
      fail(`${what}: never happened; ${JSON.stringify(player.snapshot)}`);
  };
  const state = (player, expected) =>
    until(player, (s) => s.state === expected, 'state ' + expected);
  // Some engines take a command only while a user's gesture is handled.
  const gesture = (action) => (h.gesture ? h.gesture(action) : action());
  const rejects = async (promise, name, value, what) => {
    let error;
    try {
      await promise;
    } catch (caught) {
      error = caught;
    }
    if (error === undefined) fail(`${what}: resolved`);
    const key = name === 'CapabilityError' ? 'capability' : 'code';
    if (error.name !== name || error[key] !== value)
      fail(`${what}: expected ${name} ${value}, got ${String(error)}`);
    return error;
  };

  const cases = [];
  const add = (name, body) =>
    cases.push({
      name,
      async run() {
        const player = await h.create();
        try {
          await body(player);
        } finally {
          await player.dispose();
        }
      },
    });

  add('a new player is idle and reports every capability', (player) => {
    const s = player.snapshot;
    equal(s.state, 'idle', 'state');
    equal(s.position, 0, 'position');
    equal(s.duration, null, 'duration');
    equal(s.error, null, 'error');
    equal(s.pip, false, 'pip');
    equal(s.audioTracks.length + s.textTracks.length, 0, 'tracks');
    const capabilities = player.capabilities;
    equal(typeof capabilities.engine, 'string', 'capabilities.engine');
    for (const key of Object.keys(GATED).concat('headers'))
      equal(typeof capabilities[key], 'boolean', 'capabilities.' + key);
    equal(Array.isArray(capabilities.drm), true, 'capabilities.drm');
  });

  add('load resolves paused at the start, with a duration', async (player) => {
    await player.load(h.source);
    const s = player.snapshot;
    equal(s.state, 'paused', 'state');
    near(s.position, 0, 'position');
    if (!(s.duration > 0)) fail('duration: got ' + s.duration);
    equal(s.seekable, true, 'seekable');
    equal(s.live, false, 'live');
    equal(s.error, null, 'error');
  });

  add('load starts at startAt', async (player) => {
    await player.load({ ...h.source, startAt: 2 });
    equal(player.snapshot.state, 'paused', 'state');
    near(player.snapshot.position, 2, 'position');
  });

  add(
    'a subscriber gets each change once, and none after it leaves',
    async (player) => {
      const seen = [];
      const leave = player.subscribe((s) => seen.push(s));
      equal(seen.length, 0, 'calls at the time of subscribing');
      await player.load(h.source);
      if (seen.length === 0) fail('no snapshot while loading');
      equal(seen[seen.length - 1], player.snapshot, 'the last one is current');
      let previous;
      for (const s of seen) {
        if (previous && !Object.keys(s).some((key) => s[key] !== previous[key]))
          fail('a subscriber was called with an unchanged snapshot');
        previous = s;
      }
      leave();
      const count = seen.length;
      await player.play();
      await state(player, 'playing');
      equal(seen.length, count, 'calls after unsubscribing');
    },
  );

  add('play advances the position, and pause holds it', async (player) => {
    await player.load(h.source);
    await player.play();
    await state(player, 'playing');
    await until(player, (s) => s.position > 0.3, 'the position advancing');
    await player.pause();
    await state(player, 'paused');
    const held = player.snapshot.position;
    await h.elapse(1);
    equal(player.snapshot.state, 'paused', 'state');
    near(player.snapshot.position, held, 'position while paused');
  });

  add(
    'seek moves the position and leaves the player paused',
    async (player) => {
      await player.load(h.source);
      await player.seek(2);
      await until(
        player,
        (s) => Math.abs(s.position - 2) <= tolerance,
        'position 2',
      );
      equal(player.snapshot.state, 'paused', 'state');
      await player.seek(-5);
      await until(player, (s) => s.position <= tolerance, 'position 0');
      await rejects(
        player.seek(NaN),
        'PlayerError',
        'seek-failed',
        'seek(NaN)',
      );
    },
  );

  add(
    'the end is reported, and play starts again from the beginning',
    async (player) => {
      await player.load(h.source);
      const duration = player.snapshot.duration;
      await player.seek(duration - 1);
      await player.play();
      await state(player, 'ended');
      near(player.snapshot.position, duration, 'position at the end');
      await player.play();
      await until(
        player,
        (s) => s.state === 'playing' && s.position < duration - 1,
        'playing from the beginning',
      );
    },
  );

  add('a later load takes the place of one in flight', async (player) => {
    const first = player.load(h.source);
    const second = player.load({ ...h.source, startAt: 2 });
    await rejects(first, 'PlayerError', 'aborted', 'the first load');
    await second;
    equal(player.snapshot.state, 'paused', 'state');
    near(player.snapshot.position, 2, 'position');
  });

  add(
    'stop releases the source, and the player loads again',
    async (player) => {
      await player.load(h.source);
      await player.play();
      await state(player, 'playing');
      await player.stop();
      await state(player, 'idle');
      equal(player.snapshot.position, 0, 'position');
      equal(player.snapshot.duration, null, 'duration');
      await rejects(player.play(), 'PlayerError', 'invalid-state', 'play');
      const overtaken = player.load(h.source);
      await player.stop();
      await rejects(overtaken, 'PlayerError', 'aborted', 'a stopped load');
      await player.load(h.source);
      equal(player.snapshot.state, 'paused', 'state after loading again');
    },
  );

  add(
    'transport without a source rejects with invalid-state',
    async (player) => {
      for (const [what, call] of [
        ['play', () => player.play()],
        ['pause', () => player.pause()],
        ['seek', () => player.seek(1)],
      ])
        await rejects(call(), 'PlayerError', 'invalid-state', what);
      equal(player.snapshot.state, 'idle', 'state');
    },
  );

  add(
    'a source that cannot be loaded leaves the player in error',
    async (player) => {
      let error;
      try {
        await player.load(h.missing);
      } catch (caught) {
        error = caught;
      }
      if (error?.name !== 'PlayerError' || error.code === 'aborted')
        fail('load: expected a PlayerError, got ' + String(error));
      await state(player, 'error');
      equal(player.snapshot.error?.code, error.code, 'snapshot.error.code');
      await rejects(player.play(), 'PlayerError', 'invalid-state', 'play');
      await player.load(h.source);
      equal(player.snapshot.state, 'paused', 'state after a good load');
      equal(player.snapshot.error, null, 'error after a good load');
    },
  );

  add('dispose is final', async (player) => {
    const seen = [];
    player.subscribe((s) => seen.push(s.state));
    await player.load(h.source);
    await player.dispose();
    equal(player.snapshot.state, 'disposed', 'state');
    equal(seen[seen.length - 1], 'disposed', 'the last state a subscriber saw');
    for (const [what, call] of [
      ['load', () => player.load(h.source)],
      ['play', () => player.play()],
      ['stop', () => player.stop()],
    ])
      await rejects(call(), 'PlayerError', 'invalid-state', what);
    await player.dispose();
  });

  add(
    'what the engine cannot do rejects with a CapabilityError and changes nothing',
    async (player) => {
      const capabilities = player.capabilities;
      const refused = async () => {
        const before = player.snapshot;
        for (const key of Object.keys(GATED)) {
          if (capabilities[key]) continue;
          for (const call of GATED[key])
            await rejects(call(player), 'CapabilityError', key, key);
        }
        if (!capabilities.headers)
          await rejects(
            player.load({ ...h.source, headers: { 'x-conformance': '1' } }),
            'CapabilityError',
            'headers',
            'load with headers',
          );
        const system = DRM_SYSTEMS.find((s) => !capabilities.drm.includes(s));
        if (system)
          await rejects(
            player.load({
              ...h.source,
              drm: { [system]: { licenseUrl: 'https://example.invalid/' } },
            }),
            'CapabilityError',
            'drm',
            'load with ' + system,
          );
        equal(player.snapshot, before, 'the snapshot');
      };
      await refused();
      await player.load(h.source);
      await refused();
    },
  );

  add('volume, mute and rate are kept across sources', async (player) => {
    const { volume, mute, rate } = player.capabilities;
    if (volume) {
      await player.setVolume(0.4);
      equal(player.snapshot.volume, 0.4, 'volume before a source');
    }
    await player.load(h.source);
    if (volume) {
      equal(player.snapshot.volume, 0.4, 'volume after load');
      await player.setVolume(7);
      await until(player, (s) => s.volume === 1, 'volume held at 1');
    }
    if (mute) {
      await player.setMuted(true);
      await until(player, (s) => s.muted, 'muted');
    }
    if (rate) {
      await player.setRate(2);
      await until(player, (s) => s.rate === 2, 'rate 2');
    }
    await player.stop();
    await player.load(h.source);
    if (volume) equal(player.snapshot.volume, 1, 'volume after a second load');
    if (mute) equal(player.snapshot.muted, true, 'muted after a second load');
    if (rate) equal(player.snapshot.rate, 2, 'rate after a second load');
  });

  add(
    'listed tracks and qualities can be selected, others cannot',
    async (player) => {
      await player.load(h.source);
      const { audioTracks, textTracks, quality } = player.capabilities;
      const each = async (list, field, select) => {
        await rejects(
          select('no-such-id'),
          'PlayerError',
          'unsupported',
          field + ' with an unknown id',
        );
        for (const item of player.snapshot[list]) {
          await select(item.id);
          await until(
            player,
            (s) => s[field] === item.id,
            field + ' ' + item.id,
          );
        }
      };
      if (audioTracks)
        await each('audioTracks', 'audioTrack', (id) =>
          player.selectAudioTrack(id),
        );
      if (textTracks) {
        await each('textTracks', 'textTrack', (id) =>
          player.selectTextTrack(id),
        );
        await player.selectTextTrack(null);
        await until(player, (s) => s.textTrack === null, 'captions off');
      }
      if (quality) {
        await each('qualities', 'quality', (id) => player.selectQuality(id));
        await player.selectQuality(null);
        await until(player, (s) => s.quality === null, 'automatic quality');
      }
    },
  );

  add(
    'picture-in-picture and the background settings are reported',
    async (player) => {
      const { pip, autoPip, backgroundAudio } = player.capabilities;
      if (pip)
        await rejects(
          player.enterPip(),
          'PlayerError',
          'invalid-state',
          'enterPip without a source',
        );
      await player.load(h.source);
      await player.play();
      await state(player, 'playing');
      if (pip) {
        await gesture(() => player.enterPip());
        await until(player, (s) => s.pip, 'in picture-in-picture');
        await player.exitPip();
        await until(player, (s) => !s.pip, 'out of picture-in-picture');
      }
      if (autoPip) {
        await player.setAutoPip(true);
        await until(player, (s) => s.autoPip, 'autoPip');
        await player.setAutoPip(false);
      }
      if (backgroundAudio) {
        await player.setBackgroundAudio(true);
        await until(player, (s) => s.backgroundAudio, 'backgroundAudio');
        await player.setBackgroundAudio(false);
      }
    },
  );

  if (h.scheduled)
    add('a player that is not playing schedules nothing', async (player) => {
      const idle = h.scheduled();
      await player.load(h.source);
      equal(h.scheduled(), idle, 'scheduled while loaded and paused');
      await player.play();
      await state(player, 'playing');
      await player.pause();
      await state(player, 'paused');
      equal(h.scheduled(), idle, 'scheduled while paused');
      await player.stop();
      await state(player, 'idle');
      equal(h.scheduled(), idle, 'scheduled while idle');
    });

  return cases;
}
