/**
 * The Roku host's video bridge as `hosts/roku/components/SolidVideo.brs`
 * runs it, over a simulated SceneGraph `Video` node, for the tests of
 * `packages/video/roku.mjs`. Each `sub` of the BrightScript has a function of
 * the same name below; keep the two in step.
 *
 * Like SceneGraph, the node changes its state a turn after a control, and an
 * observer runs after the handler that caused it, with the value of its own
 * change. The bridge is two string fields: a write reaches the other side a
 * turn later. The clock moves only with `elapse`.
 */

const AUDIO = [
  { Track: 'a1', Name: 'English', Language: 'eng' },
  { Track: 'a2', Description: 'Español', Language: 'spa' },
];
const TEXT = [{ TrackName: 'eia608/1', Description: 'English CC' }];

/**
 * `failures`: a URL's firmware error, `{ code, message, info }`, raised when
 * the source starts. `captionMode`: the device's caption setting.
 */
export function rokuVideoHost({
  duration = 10,
  captionMode = 'Off',
  features,
  failures = {},
} = {}) {
  const listeners = new Set();
  // The arrays of commands as they were written, and of events.
  const writes = [];
  const events = [];
  // Every field the host set on the node, in order: [field, value].
  const sets = [];

  // SceneGraph's queue of observer callbacks.
  const queue = [];
  let draining = false;
  const later = (callback) => {
    queue.push(callback);
    if (draining) return;
    draining = true;
    queueMicrotask(() => {
      while (queue.length) queue.shift()();
      draining = false;
    });
  };

  // ---- the firmware: one Video node -----------------------------------------

  let playing = false;
  // The network is down: a playing node fails as Roku OS does on a timeout,
  // and a source does not open.
  let outage = false;
  const TIMEOUT = {
    code: -2,
    message: 'timeout',
    info: { category: 'http', errcode: 1, dbgmsg: 'connection timed out' },
  };
  const fail = (failure) => {
    playing = false;
    video.errorCode = failure.code;
    video.errorMsg = failure.message ?? '';
    video.errorInfo = failure.info ?? null;
    change('state', 'error');
  };
  const video = {
    state: 'none',
    position: 0,
    duration: 0,
    content: null,
    mute: false,
    visible: false,
    translation: [0, 0],
    width: 1920,
    height: 1080,
    audioTrack: '',
    currentAudioTrack: '',
    subtitleTrack: '',
    currentSubtitleTrack: '',
    availableAudioTracks: [],
    availableSubtitleTracks: [],
    globalCaptionMode: captionMode,
    suppressCaptions: false,
    autoplayAfterSeek: true,
    errorCode: 0,
    errorMsg: '',
    errorInfo: null,
  };
  const observers = {};
  const change = (field, value) => {
    video[field] = value;
    const observer = observers[field];
    if (observer) later(() => observer({ getData: () => value }));
  };
  const firmware = {
    play() {
      const content = video.content;
      if (!content) return;
      const failure = outage ? TIMEOUT : failures[content.url];
      if (failure) return fail(failure);
      change('position', content.playStart ?? 0);
      change('duration', content.live ? 0 : duration);
      change('availableAudioTracks', AUDIO);
      change('availableSubtitleTracks', TEXT);
      change('currentAudioTrack', video.audioTrack || 'a1');
      // With the device's captions on, the firmware picks a track itself.
      if (video.globalCaptionMode === 'On' && !video.subtitleTrack)
        change('currentSubtitleTrack', TEXT[0].TrackName);
      playing = true;
      change('state', 'buffering');
      change('state', 'playing');
    },
    pause() {
      if (video.state !== 'playing' && video.state !== 'buffering') return;
      playing = false;
      change('state', 'paused');
    },
    resume() {
      if (video.state !== 'paused') return;
      playing = true;
      change('state', 'playing');
    },
    stop() {
      playing = false;
      change('state', 'stopped');
    },
  };
  // The node's fields as the host sets them.
  const node = new Proxy(video, {
    set(target, field, value) {
      sets.push([field, value]);
      if (field === 'control') firmware[value]?.();
      else if (field === 'seek') {
        change('position', value);
        // Paused, the node stays paused unless it may play after a seek.
        if (video.state === 'paused' && video.autoplayAfterSeek) {
          playing = true;
          change('state', 'playing');
        }
      } else if (field === 'audioTrack' || field === 'subtitleTrack') {
        // The track playing follows the one selected.
        target[field] = value;
        change(
          field === 'audioTrack' ? 'currentAudioTrack' : 'currentSubtitleTrack',
          value,
        );
      } else target[field] = value;
      return true;
    },
  });

  // ---- SolidVideo.brs ---------------------------------------------------------

  const m = {
    videoSeq: 0,
    videoSource: 0,
    videoContent: null,
    videoOpening: '',
    videoStarted: false,
    videoFinished: false,
    videoRestartAt: 0,
    videoWantsPlay: false,
    videoMute: false,
    videoCaptionMode: 'Off',
    videoCaptions: undefined,
    videoShown: false,
    videoPicture: false,
  };

  function initSolidVideo() {
    observers.state = onVideoState;
    observers.position = onVideoPosition;
    observers.duration = onVideoDuration;
    observers.availableAudioTracks = onVideoTracks;
    observers.availableSubtitleTracks = onVideoTracks;
    observers.currentAudioTrack = onVideoTracks;
    observers.currentSubtitleTrack = onVideoTracks;
  }

  function showPicture(picture) {
    m.videoPicture = picture;
    node.visible = picture && m.videoShown;
  }

  function placeVideo(cmd) {
    node.translation = [cmd.x, cmd.y];
    node.width = cmd.width;
    node.height = cmd.height;
    m.videoShown = cmd.shown === true;
    node.visible = m.videoPicture && m.videoShown;
  }

  function sendVideoEvents(list) {
    for (const event of list) {
      event.seq = ++m.videoSeq;
      event.source = m.videoSource;
    }
    const raw = JSON.stringify(list);
    events.push(JSON.parse(raw));
    // The anchor's input field: the app reads it a turn later.
    queueMicrotask(() => {
      const parsed = JSON.parse(raw);
      for (const listener of Array.from(listeners)) listener(parsed);
    });
  }

  const trackList = (list, idField) =>
    list
      .filter((track) => typeof track[idField] === 'string' && track[idField])
      .map((track) => {
        const id = track[idField];
        const item = {
          id,
          label: track.Description || track.Name || track.Language || id,
        };
        if (typeof track.Language === 'string') item.language = track.Language;
        return item;
      });
  const selected = (chosen, current) => chosen || current || '';

  function videoTracks() {
    let shown = false;
    if (m.videoCaptions !== undefined) shown = m.videoCaptions;
    else if (m.videoCaptionMode === 'On') shown = true;
    else if (m.videoCaptionMode === 'When mute') shown = m.videoMute;
    return {
      type: 'tracks',
      audio: trackList(video.availableAudioTracks, 'Track'),
      text: trackList(video.availableSubtitleTracks, 'TrackName'),
      audiotrack: selected(video.currentAudioTrack, video.audioTrack),
      texttrack: shown
        ? selected(video.subtitleTrack, video.currentSubtitleTrack)
        : '',
      captionmode: m.videoCaptionMode,
    };
  }

  function onVideoState(event) {
    if (m.videoSource === 0) return;
    const state = event.getData();
    if (state === 'error') {
      m.videoOpening = '';
      node.mute = m.videoMute;
      sendVideoEvents([
        {
          type: 'error',
          code: video.errorCode,
          message: video.errorMsg,
          info: video.errorInfo,
        },
      ]);
      return;
    }
    if (state === 'playing') m.videoStarted = true;
    if (m.videoOpening !== '') {
      if (state === 'playing' && m.videoOpening === 'paused')
        node.control = 'pause';
      else if (
        state === 'playing' ||
        (state === 'paused' && m.videoOpening === 'paused')
      )
        videoReady(state);
      return;
    }
    if (state === 'finished') {
      m.videoStarted = false;
      m.videoFinished = true;
      m.videoRestartAt = 0;
      m.videoWantsPlay = false;
    }
    sendVideoEvents([
      {
        type: 'state',
        state,
        position: video.position,
        duration: video.duration,
      },
    ]);
  }

  function videoReady(state) {
    m.videoOpening = '';
    node.mute = m.videoMute;
    showPicture(true);
    sendVideoEvents([
      {
        type: 'ready',
        state,
        position: video.position,
        duration: video.duration,
      },
      videoTracks(),
    ]);
  }

  function onVideoPosition() {
    if (m.videoSource === 0 || m.videoOpening !== '') return;
    sendVideoEvents([{ type: 'position', position: video.position }]);
  }

  function onVideoDuration() {
    if (m.videoSource === 0) return;
    sendVideoEvents([{ type: 'duration', duration: video.duration }]);
  }

  function onVideoTracks() {
    if (m.videoSource === 0) return;
    sendVideoEvents([videoTracks()]);
  }

  function onVideoCommand(event) {
    const raw = event.getData();
    if (typeof raw !== 'string' || raw === '') return;
    const commands = JSON.parse(raw);
    if (!Array.isArray(commands)) return;
    for (const command of commands) runVideoCommand(command);
  }

  function runVideoCommand(cmd) {
    if (cmd.op === 'bounds') return placeVideo(cmd);
    if (cmd.op === 'open') return openVideo(cmd);
    if (cmd.source == null) return;
    if (cmd.source !== m.videoSource || m.videoSource === 0) return;
    switch (cmd.op) {
      case 'play':
        m.videoWantsPlay = true;
        if (m.videoFinished) {
          m.videoFinished = false;
          m.videoContent.playStart = m.videoRestartAt;
          node.control = 'play';
        } else if (m.videoStarted) node.control = 'resume';
        else node.control = 'play';
        return;
      case 'pause':
        m.videoWantsPlay = false;
        node.control = 'pause';
        return;
      case 'seek':
        if (m.videoFinished) m.videoRestartAt = cmd.seconds;
        else {
          node.autoplayAfterSeek = m.videoWantsPlay;
          node.seek = cmd.seconds;
        }
        return;
      case 'mute':
        m.videoMute = cmd.value === true;
        if (m.videoOpening !== 'paused') node.mute = m.videoMute;
        if (m.videoCaptionMode === 'When mute')
          sendVideoEvents([videoTracks()]);
        return;
      case 'audioTrack':
        if (typeof cmd.id === 'string') node.audioTrack = cmd.id;
        sendVideoEvents([videoTracks()]);
        return;
      case 'textTrack':
        selectCaptions(cmd.id);
        sendVideoEvents([videoTracks()]);
        return;
      case 'stop':
        stopVideo();
    }
  }

  function selectCaptions(id) {
    if (typeof id === 'string') {
      m.videoCaptions = true;
      node.subtitleTrack = id;
      node.globalCaptionMode = 'On';
      m.videoCaptionMode = 'On';
      node.suppressCaptions = false;
    } else {
      m.videoCaptions = false;
      node.suppressCaptions = true;
    }
  }

  function openVideo(cmd) {
    if (m.videoSource !== 0) node.control = 'stop';
    const content = {
      url: cmd.url,
      streamFormat: cmd.streamFormat,
      ...(cmd.httpHeaders && { httpHeaders: cmd.httpHeaders }),
      ...(cmd.drmParams && { drmParams: cmd.drmParams }),
      ...(cmd.live === true && { live: true }),
      ...(cmd.startAt > 0 && { playStart: cmd.startAt }),
    };
    m.videoSource = cmd.seq;
    m.videoContent = content;
    m.videoMute = cmd.mute === true;
    m.videoStarted = false;
    m.videoFinished = false;
    m.videoWantsPlay = cmd.paused !== true;
    m.videoCaptions = undefined;
    m.videoCaptionMode = video.globalCaptionMode;
    node.suppressCaptions = false;
    node.autoplayAfterSeek = true;
    if (cmd.paused === true) {
      m.videoOpening = 'paused';
      node.mute = true;
      showPicture(false);
    } else {
      m.videoOpening = 'playing';
      node.mute = m.videoMute;
      showPicture(true);
    }
    node.content = content;
    node.control = 'play';
  }

  function stopVideo() {
    m.videoSource = 0;
    m.videoOpening = '';
    m.videoContent = null;
    node.control = 'stop';
    node.content = null;
    showPicture(false);
    node.mute = m.videoMute;
  }

  initSolidVideo();

  return {
    // The bridge, as hosts/roku/anchor.tsx gives it to the video surface.
    send(json) {
      writes.push(JSON.parse(json));
      // The anchor's output field: the render thread reads it a turn later.
      later(() => onVideoCommand({ getData: () => json }));
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    features: () => features,

    writes,
    events,
    sets,
    video,
    get source() {
      return m.videoSource;
    },
    /** The commands, flattened, in the order the host got them. */
    commands: () => writes.flat(),
    /** Takes the network away (`true`) or gives it back. */
    outage(down) {
      outage = down;
    },
    /** Lets `seconds` of playback pass, and the observers run. */
    async elapse(seconds) {
      if (playing && outage) fail(TIMEOUT);
      else if (playing && video.duration > 0) {
        const position = Math.min(video.duration, video.position + seconds);
        change('position', position);
        if (position === video.duration) {
          playing = false;
          change('state', 'finished');
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}
