// What each Android service needs in the app's manifest. Plain data and pure
// functions with no imports, so the CLI can load this file from an installed
// package as it is, and tests can run it anywhere.

const permission = (name) => 'android.permission.' + name;

/** The FileProvider `share` and `camera` hand files to other apps through. */
export const FILE_PROVIDER = Object.freeze({
  name: 'androidx.core.content.FileProvider',
  authority: '${applicationId}.solid.files',
  resource: 'solid_file_paths',
});

const FILE_PATHS = `<?xml version="1.0" encoding="utf-8"?>
<paths>
  <files-path name="files" path="." />
  <cache-path name="cache" path="." />
</paths>
`;

/**
 * Per service: `phone` for the ones a TV has no use for, then what the
 * manifest must declare. A service with nothing to declare is `{}`. A service
 * that is not here has no Android provider.
 */
const SERVICES = {
  clipboard: {},
  share: {
    queries: [{ action: 'android.intent.action.SEND', mimeType: '*/*' }],
    fileProvider: true,
  },
  haptics: { phone: true, permissions: [permission('VIBRATE')] },
  deviceInfo: {},
  display: {},
  battery: {},
  memory: {},
  keepAwake: {},
  orientation: { phone: true },
  systemBars: { phone: true },
  systemGestures: { phone: true },
  softKeyboard: {},
  appReview: { phone: true },
  openExternal: {
    queries: [
      {
        action: 'android.intent.action.VIEW',
        category: 'android.intent.category.BROWSABLE',
        scheme: 'https',
      },
    ],
  },
  settings: {},
  secureStorage: {},
  lifecycle: {},
  connectivity: { permissions: [permission('ACCESS_NETWORK_STATE')] },
  links: {},
  notifications: {
    phone: true,
    permissions: [permission('POST_NOTIFICATIONS')],
  },
  jobs: {},
  locale: {},
  colorScheme: {},
  preferences: {},
  speech: {},
  keyEvents: {},
  biometrics: {
    phone: true,
    permissions: [permission('USE_BIOMETRIC')],
    features: ['android.hardware.fingerprint'],
  },
  camera: {
    features: ['android.hardware.camera.any'],
    queries: [{ action: 'android.media.action.IMAGE_CAPTURE' }],
    fileProvider: true,
  },
  fileSystem: {},
  filePicker: {
    queries: [
      {
        action: 'android.intent.action.OPEN_DOCUMENT',
        category: 'android.intent.category.OPENABLE',
        mimeType: '*/*',
      },
    ],
  },
  download: { permissions: [permission('INTERNET')] },
  request: { permissions: [permission('INTERNET')] },
  geolocation: {
    permissions: [
      permission('ACCESS_COARSE_LOCATION'),
      permission('ACCESS_FINE_LOCATION'),
    ],
    // The permissions imply these as required; a TV has neither.
    features: [
      'android.hardware.location',
      'android.hardware.location.gps',
      'android.hardware.location.network',
    ],
  },
  sensors: {},
  maps: {
    phone: true,
    queries: [{ action: 'android.intent.action.VIEW', scheme: 'geo' }],
  },
  contacts: { phone: true, permissions: [permission('READ_CONTACTS')] },
  calendar: { phone: true, permissions: [permission('READ_CALENDAR')] },
  audio: { permissions: [permission('INTERNET')] },
  mediaSession: {},
  fullscreen: { phone: true },
  mediaCapabilities: {},
};

/** Every service an Android host can provide, in manifest order. */
export const ANDROID_SERVICES = Object.freeze(Object.keys(SERVICES));

/** Whether the Android host for `form` has a provider for the service. */
export function androidServiceSupported(service, form) {
  const entry = Object.hasOwn(SERVICES, service) ? SERVICES[service] : null;
  return entry !== null && (form === 'phone' || !entry.phone);
}

/**
 * The manifest entries the selected services need on a phone or a TV:
 * permissions, optional features, package-visibility queries, the
 * FileProvider and its paths resource, job services and attributes of the
 * launcher activity. `jobs` lists the app's JobService class names. Services
 * with no Android provider for the form are returned in `unavailable` and
 * contribute nothing.
 */
export function androidManifestRequirements(services, form, options = {}) {
  if (form !== 'phone' && form !== 'tv')
    throw new TypeError('Unknown Android form: ' + form);
  const permissions = new Set();
  const features = new Set();
  const queries = new Map();
  const activity = {};
  const unavailable = [];
  let fileProvider = false;
  for (const service of new Set(services)) {
    if (!androidServiceSupported(service, form)) {
      unavailable.push(service);
      continue;
    }
    const entry = SERVICES[service];
    for (const name of entry.permissions ?? []) permissions.add(name);
    for (const name of entry.features ?? []) features.add(name);
    for (const query of entry.queries ?? [])
      queries.set(JSON.stringify(query), query);
    Object.assign(activity, entry.activity);
    fileProvider ||= entry.fileProvider === true;
  }
  const jobs =
    services.includes('jobs') && androidServiceSupported('jobs', form)
      ? (options.jobs ?? [])
      : [];
  return {
    permissions: [...permissions].map((name) => ({ name })),
    features: [...features].map((name) => ({ name, required: false })),
    queries: [...queries.values()],
    providers: fileProvider ? [{ ...FILE_PROVIDER }] : [],
    resources: fileProvider
      ? { [`xml/${FILE_PROVIDER.resource}.xml`]: FILE_PATHS }
      : {},
    services: jobs.map((name) => ({
      name,
      permission: permission('BIND_JOB_SERVICE'),
    })),
    activity,
    unavailable,
  };
}

/**
 * What the video package's features need of the manifest, in the shape of
 * {@link androidManifestRequirements}. `pictureInPicture`: the launcher
 * activity may be shown in a small window. A TV has no such window.
 */
const PLAYBACK_SERVICE = {
  name: 'dev.solidmultiplatform.video.PlaybackService',
  foregroundServiceType: 'mediaPlayback',
  action: 'androidx.media3.session.MediaSessionService',
};
const PIP_ATTRIBUTE = 'android:supportsPictureInPicture';
const PIP_MARKER = '<!-- solid-platform:video.pictureInPicture -->';
const BACKGROUND_MARKER = '<!-- solid-platform:video.backgroundPlayback -->';
const activityTag = /([ \t]*)(<activity\b[^>]*>)/;

export function androidVideoRequirements(video, form) {
  const background = video?.backgroundPlayback === true;
  return {
    permissions: background
      ? ['FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_MEDIA_PLAYBACK'].map(
          (name) => ({
            name: permission(name),
          }),
        )
      : [],
    features: [],
    queries: [],
    providers: [],
    resources: {},
    services: background ? [PLAYBACK_SERVICE] : [],
    activity:
      video?.pictureInPicture && form === 'phone'
        ? { [PIP_ATTRIBUTE]: 'true' }
        : {},
    unavailable: [],
  };
}

const escape = (value) =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;');

const regex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const namedElement = (xml, tag, name) =>
  new RegExp(
    `<${tag}\\b[^>]*\\bandroid:name\\s*=\\s*(["'])${regex(name)}\\1`,
  ).test(xml.replace(/<!--[\s\S]*?-->/g, ''));

const hasAttribute = (tag, name) =>
  new RegExp(`\\s${regex(name)}\\s*=`).test(tag);

function renderService(service) {
  const attributes = [
    `android:name="${escape(service.name)}"`,
    service.permission && `android:permission="${escape(service.permission)}"`,
    'android:exported="false"',
    service.foregroundServiceType &&
      `android:foregroundServiceType="${escape(service.foregroundServiceType)}"`,
  ]
    .filter(Boolean)
    .join(' ');
  if (!service.action) return `    <service ${attributes} />`;
  return (
    `    <service ${attributes}>\n` +
    '      <intent-filter>\n' +
    `        <action android:name="${escape(service.action)}" />\n` +
    '      </intent-filter>\n' +
    '    </service>'
  );
}

/** Reconcile video declarations owned by the CLI. Keep shared permissions. */
export function applyAndroidVideoRequirements(xml, video, form) {
  const requirements = androidVideoRequirements(video, form);
  const service = renderService(PLAYBACK_SERVICE);
  if (!requirements.services.length) {
    const normalized = (entry) => entry.trim().replace(/\s+/g, ' ');
    const markedService = new RegExp(
      `^[ \\t]*${regex(BACKGROUND_MARKER)}\\r?\\n([ \\t]*<service\\b[\\s\\S]*?<\\/service>)[ \\t]*\\r?\\n`,
      'm',
    );
    xml = xml.replace(markedService, (block, entry) =>
      normalized(entry) === normalized(service) ? '' : block,
    );
  }
  if (!requirements.activity[PIP_ATTRIBUTE]) {
    const markedActivity = new RegExp(
      `[ \\t]*${regex(PIP_MARKER)}\\r?\\n([ \\t]*<activity\\b[^>]*>)`,
    );
    const ownedAttribute = new RegExp(
      `\\s+${PIP_ATTRIBUTE}\\s*=\\s*(["'])true\\1`,
    );
    xml = xml.replace(markedActivity, (_block, activity) =>
      activity.replace(ownedAttribute, ''),
    );
  }
  const addServiceMarker =
    requirements.services.length > 0 &&
    !namedElement(xml, 'service', PLAYBACK_SERVICE.name);
  const addPipMarker =
    requirements.activity[PIP_ATTRIBUTE] &&
    !hasAttribute(activityTag.exec(xml)?.[2] ?? '', PIP_ATTRIBUTE);
  let next = applyAndroidManifestRequirements(xml, requirements);
  if (addServiceMarker)
    next = next.replace(service, `    ${BACKGROUND_MARKER}\n${service}`);
  if (addPipMarker)
    next = next.replace(
      activityTag,
      (_match, indent, activity) =>
        `${indent}${PIP_MARKER}\n${indent}${activity}`,
    );
  return next;
}

/**
 * Adds the requirements to an AndroidManifest.xml and returns the new text.
 * Permissions and features the manifest already names are left as they are;
 * activity attributes go on the first `<activity>`, where it does not set
 * them already. Applying the same requirements twice changes nothing more.
 */
export function applyAndroidManifestRequirements(xml, requirements) {
  const named = (tag, name) => namedElement(xml, tag, name);
  const top = [];
  for (const { name } of requirements.permissions)
    if (!named('uses-permission', name))
      top.push(`  <uses-permission android:name="${escape(name)}" />`);
  for (const { name } of requirements.features)
    if (!named('uses-feature', name))
      top.push(
        `  <uses-feature android:name="${escape(name)}" android:required="false" />`,
      );
  const intents = requirements.queries
    .map((query) => {
      const data = [
        query.scheme ? `android:scheme="${escape(query.scheme)}"` : '',
        query.mimeType ? `android:mimeType="${escape(query.mimeType)}"` : '',
      ].filter(Boolean);
      return (
        `    <intent>\n      <action android:name="${escape(query.action)}" />\n` +
        (query.category
          ? `      <category android:name="${escape(query.category)}" />\n`
          : '') +
        (data.length ? `      <data ${data.join(' ')} />\n` : '') +
        '    </intent>'
      );
    })
    .filter((intent) => !xml.includes(intent));
  if (intents.length) top.push('  <queries>', ...intents, '  </queries>');
  const inside = [];
  for (const provider of requirements.providers)
    if (!named('provider', provider.name))
      inside.push(
        `    <provider android:name="${escape(provider.name)}" android:authorities="${escape(provider.authority)}"\n` +
          '        android:exported="false" android:grantUriPermissions="true">\n' +
          `      <meta-data android:name="android.support.FILE_PROVIDER_PATHS" android:resource="@xml/${escape(provider.resource)}" />\n` +
          '    </provider>',
      );
  for (const service of requirements.services)
    if (!named('service', service.name)) inside.push(renderService(service));
  const insert = (text, marker, lines) => {
    if (!lines.length) return text;
    const at = text.indexOf(marker);
    if (at < 0) throw new Error('AndroidManifest.xml has no ' + marker);
    const start = text.lastIndexOf('\n', at) + 1;
    return text.slice(0, start) + lines.join('\n') + '\n' + text.slice(start);
  };
  let next = insert(xml, '<application', top);
  next = insert(next, '</application>', inside);
  const attributes = Object.entries(requirements.activity).filter(
    ([name]) => !hasAttribute(activityTag.exec(next)?.[2] ?? '', name),
  );
  if (attributes.length) {
    if (!activityTag.test(next))
      throw new Error('AndroidManifest.xml has no <activity>');
    const additions = attributes
      .map(([name, value]) => `${name}="${escape(value)}"`)
      .join(' ');
    next = next.replace(
      activityTag,
      (_match, indent, tag) =>
        `${indent}<activity ${additions}${tag.slice('<activity'.length)}`,
    );
  }
  return next;
}
