import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { write } from './files.mjs';
import {
  managed,
  updatePlistArray,
  updatePlistStrings,
  withoutManaged,
} from './plist.mjs';

const scope = 'deep-links';
const associatedDomains = 'com.apple.developer.associated-domains';
const urlTypes = 'CFBundleURLTypes';
const unique = (values) => [...new Set(values)];

export function androidNativeLinks(xml, { schemes, hosts }) {
  xml = withoutManaged(xml, scope, 'android');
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
      managed(scope, 'android', filters, lineIndent + '  ') +
      xml.slice(lineStart)
    );
  return (
    xml.slice(0, end) +
    '\n' +
    managed(scope, 'android', filters, '  ') +
    xml.slice(end)
  );
}

export function appleURLTypes(plist, schemes) {
  return updatePlistArray(
    plist,
    scope,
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
  return updatePlistStrings(
    plist,
    scope,
    associatedDomains,
    unique(hosts).map((host) => `applinks:${host}`),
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
