// Edits the CLI makes to XML property lists (Info.plist, app.entitlements)
// and manifests. Each entry it writes sits between two comments named after
// the part of the CLI that owns it (`scope`) and the key, so a later build
// finds it again to keep, replace or remove it, and never touches what the
// app's author wrote.

const escapePattern = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const unique = (values) => [...new Set(values)];

/** The comment that opens (`start`) or closes (`end`) an entry, or marks an array the CLI made (`array`). */
export const mark = (scope, key, part) =>
  `<!-- solid-platform:${scope}:${key}:${part} -->`;
const marker = (scope, key, part) => escapePattern(mark(scope, key, part));

/** `lines` between the entry's start and end comments, each indented. */
export const managed = (scope, key, lines, indent) =>
  [mark(scope, key, 'start'), ...lines, mark(scope, key, 'end')]
    .map((line) => indent + line)
    .join('\n') + '\n';

const managedEntry = (scope, key) =>
  new RegExp(
    `^[ \\t]*${marker(scope, key, 'start')}[\\s\\S]*?${marker(scope, key, 'end')}[ \\t]*\\r?\\n?`,
    'm',
  );

/** `xml` without the CLI's entry for `key`. */
export const withoutManaged = (xml, scope, key) =>
  xml.replace(managedEntry(scope, key), '');

const plistEnd = /<\/dict>\s*<\/plist>/;

/** `block` as the last entries of the root dictionary. */
function appendToRoot(xml, block) {
  if (!plistEnd.test(xml))
    throw new Error('Expected an XML property list dictionary');
  return xml.replace(plistEnd, (close) => block + close);
}

/**
 * Where the root dictionary has `key`, outside comments: the index of its
 * `<key>` and of the text after `</key>`. Nested dictionaries are skipped.
 */
export function plistKey(xml, key) {
  const tags =
    /<!--[\s\S]*?-->|<\/?(?:array|dict)\b[^>]*>|<key>\s*([^<]+?)\s*<\/key>/g;
  let depth = 0;
  for (const part of xml.matchAll(tags)) {
    if (/^<\/(?:array|dict)/.test(part[0])) depth--;
    else if (/^<(?:array|dict)\b/.test(part[0]) && !part[0].endsWith('/>'))
      depth++;
    if (depth === 1 && part[1] === key)
      return { keyStart: part.index, afterKey: part.index + part[0].length };
  }
  return undefined;
}

// Plist arrays may contain other arrays, for example the schemes inside a
// URL type. Match only the root dictionary key and find its array's real end.
export function plistArray(xml, key) {
  const found = plistKey(xml, key);
  if (!found) return undefined;
  const { keyStart, afterKey } = found;
  const opening = /^(\s*(?:<!--[\s\S]*?-->\s*)*)<array\s*(\/?)>/.exec(
    xml.slice(afterKey),
  );
  if (!opening)
    throw new Error(`${key} must be an array in the XML property list`);
  const start = afterKey + opening[0].length;
  if (opening[2]) return { keyStart, start, end: start, selfClosing: true };
  let arrays = 1;
  const arrayTags = /<!--[\s\S]*?-->|<array\b[^>]*>|<\/array>/g;
  arrayTags.lastIndex = start;
  for (const tag of xml.matchAll(arrayTags)) {
    if (tag[0] === '</array>' && --arrays === 0)
      return { keyStart, start, end: tag.index, selfClosing: false };
    if (/^<array\b/.test(tag[0]) && !tag[0].endsWith('/>')) arrays++;
  }
  throw new Error(`Unclosed ${key} array in the XML property list`);
}

/**
 * Makes `entries` (lines of XML) the CLI's part of the root array `key`,
 * after the author's own items. The array is created, and marked as the
 * CLI's, when the plist has none; it is removed again with the last entry
 * only when it is still the CLI's and holds nothing else.
 */
export function updatePlistArray(xml, scope, key, entries) {
  if (
    !entries.length &&
    !xml.includes(mark(scope, key, 'start')) &&
    !xml.includes(mark(scope, key, 'array'))
  )
    return xml;
  xml = withoutManaged(xml, scope, key);
  const array = plistArray(xml, key);
  if (!array) {
    if (!entries.length) return xml;
    return appendToRoot(
      xml,
      `\t${mark(scope, key, 'array')}\n\t<key>${key}</key>\n\t<array>\n` +
        managed(scope, key, entries, '\t\t') +
        '\t</array>\n',
    );
  }
  if (!entries.length) {
    if (xml.slice(array.start, array.end).trim()) return xml;
    const before = xml.slice(0, array.keyStart);
    const owner = new RegExp(
      `^[ \\t]*${marker(scope, key, 'array')}\\s*$`,
      'm',
    ).exec(before);
    if (!owner || before.slice(owner.index + owner[0].length).trim())
      return xml;
    const end = array.selfClosing ? array.end : array.end + '</array>'.length;
    return (
      before.slice(0, owner.index) + xml.slice(end).replace(/^[ \t]*\r?\n/, '')
    );
  }
  const block = managed(scope, key, entries, '\t\t');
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

/**
 * Makes the root array `key` hold each of the `values` as a `<string>`: the
 * ones the author's part of the array lacks become the CLI's entries.
 */
export function updatePlistStrings(xml, scope, key, values) {
  if (!values.length) return updatePlistArray(xml, scope, key, []);
  const before = withoutManaged(xml, scope, key);
  const array = plistArray(before, key);
  const custom = array ? before.slice(array.start, array.end) : '';
  const entries = unique(values).filter(
    (value) =>
      !new RegExp(`<string>\\s*${escapePattern(value)}\\s*</string>`).test(
        custom,
      ),
  );
  return updatePlistArray(
    xml,
    scope,
    key,
    entries.map((value) => `<string>${value}</string>`),
  );
}

/**
 * Gives the root key `key` the value `lines` (XML, such as `['<true/>']`)
 * as the CLI's entry, or removes the CLI's entry when `lines` is null. A key
 * the author wrote wins: the CLI then has no entry for it. The entry stays
 * where it is when it already has that value.
 */
export function updatePlistValue(xml, scope, key, lines) {
  const authored = plistKey(withoutManaged(xml, scope, key), key);
  const block =
    lines && !authored
      ? managed(scope, key, [`<key>${key}</key>`, ...lines], '\t')
      : '';
  const current = managedEntry(scope, key).exec(xml);
  if (current)
    return (
      xml.slice(0, current.index) +
      block +
      xml.slice(current.index + current[0].length)
    );
  return block ? appendToRoot(xml, block) : xml;
}
