import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { write } from './files.mjs';

const associatedDomains = 'com.apple.developer.associated-domains';
const urlTypes = 'CFBundleURLTypes';
const unique = (values) => [...new Set(values)];
const mark = (key, part) => `<!-- solid-platform:deep-links:${key}:${part} -->`;
const escapePattern = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const marker = (key, part) => escapePattern(mark(key, part));
const managed = (key, lines, indent) =>
  [mark(key, 'start'), ...lines, mark(key, 'end')]
    .map((line) => indent + line)
    .join('\n') + '\n';
const withoutManaged = (xml, key) =>
  xml.replace(
    new RegExp(
      `^[ \\t]*${marker(key, 'start')}[\\s\\S]*?${marker(key, 'end')}[ \\t]*\\r?\\n?`,
      'm',
    ),
    '',
  );

export function androidNativeLinks(xml, { schemes, hosts }) {
  xml = withoutManaged(xml, 'android');
  if (!schemes.length && !hosts.length) return xml;
  const activity =
    /<activity\b[^>]*\bandroid:name\s*=\s*(['"])com\.tns\.NativeScriptActivity\1[^>]*>/;
  const opening = activity.exec(xml);
  const end =
    opening && xml.indexOf('</activity>', opening.index + opening[0].length);
  if (!opening || opening[0].endsWith('/>') || end < 0)
    throw new Error(
      'AndroidManifest.xml has no NativeScriptActivity for deep links',
    );
  const filter = (data, verify) => [
    `<intent-filter${verify ? ' android:autoVerify="true"' : ''}>`,
    '  <action android:name="android.intent.action.VIEW" />',
    '  <category android:name="android.intent.category.DEFAULT" />',
    '  <category android:name="android.intent.category.BROWSABLE" />',
    ...data.map((entry) => `  <data ${entry} />`),
    '</intent-filter>',
  ];
  const filters = [
    ...unique(schemes).flatMap((scheme) =>
      filter([`android:scheme="${scheme}"`], false),
    ),
    ...unique(hosts).flatMap((host) =>
      filter(
        [
          'android:scheme="http"',
          'android:scheme="https"',
          `android:host="${host}"`,
        ],
        true,
      ),
    ),
  ];
  const lineStart = xml.lastIndexOf('\n', end) + 1;
  const lineIndent = xml.slice(lineStart, end);
  if (/^[ \t]*$/.test(lineIndent))
    return (
      xml.slice(0, lineStart) +
      managed('android', filters, lineIndent + '  ') +
      xml.slice(lineStart)
    );
  return (
    xml.slice(0, end) +
    '\n' +
    managed('android', filters, '  ') +
    xml.slice(end)
  );
}

// Plist arrays may contain other arrays, for example the schemes inside a
// URL type. Match only the root dictionary key and find its array's real end.
function plistArray(xml, key) {
  const tags =
    /<!--[\s\S]*?-->|<\/?(?:array|dict)\b[^>]*>|<key>\s*([^<]+?)\s*<\/key>/g;
  let depth = 0;
  for (const part of xml.matchAll(tags)) {
    if (/^<\/(?:array|dict)/.test(part[0])) depth--;
    else if (/^<(?:array|dict)\b/.test(part[0]) && !part[0].endsWith('/>'))
      depth++;
    if (depth !== 1 || part[1] !== key) continue;
    const afterKey = part.index + part[0].length;
    const opening = /^(\s*(?:<!--[\s\S]*?-->\s*)*)<array\s*(\/?)>/.exec(
      xml.slice(afterKey),
    );
    if (!opening)
      throw new Error(`${key} must be an array in the XML property list`);
    const start = afterKey + opening[0].length;
    if (opening[2])
      return { keyStart: part.index, start, end: start, selfClosing: true };
    let arrays = 1;
    const arrayTags = /<!--[\s\S]*?-->|<array\b[^>]*>|<\/array>/g;
    arrayTags.lastIndex = start;
    for (const tag of xml.matchAll(arrayTags)) {
      if (tag[0] === '</array>' && --arrays === 0)
        return {
          keyStart: part.index,
          start,
          end: tag.index,
          selfClosing: false,
        };
      if (/^<array\b/.test(tag[0]) && !tag[0].endsWith('/>')) arrays++;
    }
    throw new Error(`Unclosed ${key} array in the XML property list`);
  }
}

function updatePlistArray(xml, key, entries) {
  if (
    !entries.length &&
    !xml.includes(mark(key, 'start')) &&
    !xml.includes(mark(key, 'array'))
  )
    return xml;
  xml = withoutManaged(xml, key);
  const array = plistArray(xml, key);
  if (!array) {
    if (!entries.length) return xml;
    const end = /<\/dict>\s*<\/plist>/;
    if (!end.test(xml))
      throw new Error('Expected an XML property list dictionary');
    return xml.replace(
      end,
      (close) =>
        `\t${mark(key, 'array')}\n\t<key>${key}</key>\n\t<array>\n` +
        managed(key, entries, '\t\t') +
        '\t</array>\n' +
        close,
    );
  }
  if (!entries.length) {
    if (xml.slice(array.start, array.end).trim()) return xml;
    const before = xml.slice(0, array.keyStart);
    const owner = new RegExp(`^[ \\t]*${marker(key, 'array')}\\s*$`, 'm').exec(
      before,
    );
    if (!owner || before.slice(owner.index + owner[0].length).trim())
      return xml;
    const end = array.selfClosing ? array.end : array.end + '</array>'.length;
    return (
      before.slice(0, owner.index) + xml.slice(end).replace(/^[ \t]*\r?\n/, '')
    );
  }
  const block = managed(key, entries, '\t\t');
  if (array.selfClosing)
    return (
      xml.slice(0, array.start - 2) +
      '>\n' +
      block +
      '\t</array>' +
      xml.slice(array.end)
    );
  const lineStart = xml.lastIndexOf('\n', array.end) + 1;
  if (
    lineStart >= array.start &&
    /^[ \t]*$/.test(xml.slice(lineStart, array.end))
  )
    return xml.slice(0, lineStart) + block + xml.slice(lineStart);
  return xml.slice(0, array.end) + '\n' + block + '\t' + xml.slice(array.end);
}

export function appleURLTypes(plist, schemes) {
  return updatePlistArray(
    plist,
    urlTypes,
    schemes.length
      ? [
          '<dict>',
          '\t<key>CFBundleTypeRole</key>',
          '\t<string>Viewer</string>',
          '\t<key>CFBundleURLName</key>',
          '\t<string>$(PRODUCT_BUNDLE_IDENTIFIER).solid-links</string>',
          '\t<key>CFBundleURLSchemes</key>',
          '\t<array>',
          ...unique(schemes).map((scheme) => `\t\t<string>${scheme}</string>`),
          '\t</array>',
          '</dict>',
        ]
      : [],
  );
}

export function appleAssociatedDomains(plist, hosts) {
  if (!hosts.length) return updatePlistArray(plist, associatedDomains, []);
  const before = withoutManaged(plist, associatedDomains);
  const array = plistArray(before, associatedDomains);
  const custom = array ? before.slice(array.start, array.end) : '';
  const entries = unique(hosts)
    .map((host) => `applinks:${host}`)
    .filter(
      (value) =>
        !new RegExp(`<string>\\s*${escapePattern(value)}\\s*</string>`).test(
          custom,
        ),
    );
  return updatePlistArray(
    plist,
    associatedDomains,
    entries.map((value) => `<string>${value}</string>`),
  );
}

const emptyPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
</dict>
</plist>
`;

function update(file, transform, defaultContent) {
  const before = existsSync(file) ? readFileSync(file, 'utf8') : defaultContent;
  if (before === undefined) return;
  const after = transform(before);
  if (after !== before) write(file, after);
}

export function syncNativeAppLinks(directory, target, links) {
  const resources = path.join(directory, 'App_Resources');
  if (target === 'android' || target === 'android-tv')
    update(
      path.join(resources, 'Android/src/main/AndroidManifest.xml'),
      (xml) => androidNativeLinks(xml, links),
    );
  if (target === 'ios' || target === 'apple-tv') {
    const folder = target === 'apple-tv' ? 'tvOS' : 'iOS';
    update(path.join(resources, `${folder}/Info.plist`), (plist) =>
      appleURLTypes(plist, links.schemes),
    );
    // An empty source entitlements file still overrides the previous build's
    // generated entitlements. NativeScript skips the merge when it is absent.
    update(
      path.join(resources, `${folder}/app.entitlements`),
      (plist) => appleAssociatedDomains(plist, links.hosts),
      emptyPlist,
    );
  }
}
