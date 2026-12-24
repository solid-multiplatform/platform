#!/usr/bin/env node
// Checks a Tizen config.xml or a webOS appinfo.json against the vendors'
// rules, without their SDKs: the id grammars, the privileges and network
// access a Tizen app needs to reach the network, the declared minimum
// version, and the keys webOS requires. Given an app directory, it also
// checks that the files the manifest names are there.
//
//   node tests/cli/tv-manifest-check.mjs <config.xml | appinfo.json | app dir>...
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
/** @param {string} text */
const decode = (text) =>
  text.replace(/&(amp|lt|gt|quot|apos);/g, (_, name) => entities[name]);

/**
 * The elements of a small XML document, in order, after checking that it is
 * well formed: every tag closes, attribute values are quoted and hold no
 * `<`, and every `&` starts an entity. Enough for config.xml; not a general
 * XML parser (no comments, CDATA or processing instructions past the
 * declaration).
 * @param {string} xml
 * @param {string[]} problems
 */
function parseXml(xml, problems) {
  /** @type {{ name: string, attributes: Record<string, string>, text: string }[]} */
  const elements = [];
  for (const match of xml.matchAll(
    /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);)/gi,
  ))
    problems.push(`an unescaped "&" at offset ${match.index}`);
  // XML 1.0's Char production.
  for (const match of xml.matchAll(
    /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu,
  ))
    problems.push(
      `U+${match[0].codePointAt(0)?.toString(16).toUpperCase().padStart(4, '0')}, which XML forbids, at offset ${match.index}`,
    );
  const body = xml.replace(/^\uFEFF?<\?xml[^?]*\?>\s*/, '');
  const token =
    /<\/([\w:.-]+)\s*>|<([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*"[^"<]*")*)\s*(\/?)>|([^<]+)/y;
  /** @type {{ name: string, text: string }[]} */
  const open = [];
  let at = 0;
  while (at < body.length) {
    token.lastIndex = at;
    const match = token.exec(body);
    if (!match) {
      problems.push(`not well formed at offset ${at}`);
      return elements;
    }
    at = token.lastIndex;
    const [, close, name, attributes, empty, text] = match;
    if (close) {
      const top = open.pop();
      if (top?.name !== close)
        problems.push(
          `</${close}> closes ${top ? '<' + top.name + '>' : 'nothing'}`,
        );
    } else if (name) {
      /** @type {Record<string, string>} */
      const parsed = {};
      for (const [, key, value] of (attributes ?? '').matchAll(
        /([\w:.-]+)\s*=\s*"([^"]*)"/g,
      )) {
        if (Object.hasOwn(parsed, key))
          problems.push(`<${name}> repeats ${key}`);
        parsed[key] = decode(value);
      }
      const element = { name, attributes: parsed, text: '' };
      elements.push(element);
      if (!empty) open.push(element);
    } else if (text && open.length) open[open.length - 1].text += decode(text);
    else if (text?.trim()) problems.push('text outside the root element');
  }
  if (open.length) problems.push(`<${open[0].name}> is not closed`);
  return elements;
}

const origin =
  /^[a-z][a-z0-9+.-]*:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?$/i;

/**
 * Problems in a Tizen TV config.xml; empty when it is valid.
 * @param {string} xml
 * @returns {string[]}
 */
export function checkTizenConfig(xml) {
  const problems = [];
  const elements = parseXml(xml, problems);
  const all = (name) => elements.filter((e) => e.name === name);
  const one = (name) => {
    const found = all(name);
    if (found.length !== 1)
      problems.push(`expected one <${name}>, found ${found.length}`);
    return found[0];
  };
  const widget = elements[0];
  if (
    widget?.name !== 'widget' ||
    widget.attributes.xmlns !== 'http://www.w3.org/ns/widgets'
  )
    problems.push('the root is not a W3C <widget>');
  else {
    if (!/^[a-z][a-z0-9+.-]*:\S+$/i.test(widget.attributes.id ?? ''))
      problems.push(
        `widget id ${JSON.stringify(widget.attributes.id)} is not an IRI`,
      );
    const version = /^(\d+)\.(\d+)\.(\d+)$/.exec(
      widget.attributes.version ?? '',
    );
    if (
      !version ||
      +version[1] > 255 ||
      +version[2] > 255 ||
      +version[3] > 65535
    )
      problems.push(
        `widget version ${JSON.stringify(widget.attributes.version)} is not x.y.z within 255.255.65535`,
      );
  }
  const application = one('tizen:application');
  if (application) {
    const {
      id = '',
      package: packageId = '',
      required_version: required = '',
    } = application.attributes;
    if (!/^[0-9a-zA-Z]{10}$/.test(packageId))
      problems.push(
        `package ${JSON.stringify(packageId)} is not 10 letters and digits`,
      );
    if (!/^[0-9a-zA-Z]{10}\.[0-9a-zA-Z]{1,52}$/.test(id))
      problems.push(
        `application id ${JSON.stringify(id)} is not <package>.<1-52 letters and digits>`,
      );
    else if (!id.startsWith(packageId + '.'))
      problems.push(
        `application id ${id} does not start with its package ${packageId}`,
      );
    // 2.3 and 2.4 are the WebKit TVs, which the builds do not support.
    const version = /^(\d+)\.(\d+)$/.exec(required);
    if (!version)
      problems.push(`required_version ${JSON.stringify(required)} is not x.y`);
    else if (+version[1] < 3)
      problems.push(
        `required_version ${required} admits the WebKit TVs before Tizen 3.0`,
      );
  }
  const privileges = all('tizen:privilege').map((e) => e.attributes.name);
  for (const needed of ['internet', 'tv.inputdevice'])
    if (!privileges.includes('http://tizen.org/privilege/' + needed))
      problems.push(`no http://tizen.org/privilege/${needed} privilege`);
  if (new Set(privileges).size !== privileges.length)
    problems.push('a privilege is declared twice');
  const access = all('access');
  if (!access.length)
    problems.push('no <access> origin, so the app reaches no network');
  for (const { attributes } of access) {
    if (attributes.origin !== '*' && !origin.test(attributes.origin ?? ''))
      problems.push(
        `access origin ${JSON.stringify(attributes.origin)} is not "*" or scheme://host[:port]`,
      );
    if (
      attributes.subdomains !== undefined &&
      !/^(true|false)$/.test(attributes.subdomains)
    )
      problems.push(
        `access subdomains ${JSON.stringify(attributes.subdomains)} is not true or false`,
      );
  }
  if (!one('name')?.text.trim()) problems.push('<name> is empty');
  if (!one('content')?.attributes.src) problems.push('<content> names no src');
  if (!one('icon')?.attributes.src) problems.push('<icon> names no src');
  if (one('tizen:profile')?.attributes.name !== 'tv-samsung')
    problems.push('the profile is not tv-samsung');
  return problems;
}

/** @param {string} id */
export const webosIdProblem = (id) =>
  !/^[a-z0-9][a-z0-9.-]+$/.test(id)
    ? 'has characters other than lowercase letters, digits, "-" and "." (or is shorter than two)'
    : /^com\.(?:palm|palmdts|webos|lge)(?:\.|$)/.test(id)
      ? "is under one of LG's reserved domains"
      : undefined;

/**
 * Problems in a webOS appinfo.json; empty when it is valid.
 * @param {string | Record<string, unknown>} info
 * @returns {string[]}
 */
export function checkWebosAppInfo(info) {
  const problems = [];
  let app = info;
  if (typeof info === 'string')
    try {
      app = JSON.parse(info);
    } catch (error) {
      return [`${error.message}`];
    }
  if (typeof app !== 'object' || app === null || Array.isArray(app))
    return ['not an object'];
  for (const key of ['id', 'title', 'type', 'main', 'icon', 'version'])
    if (typeof app[key] !== 'string' || !app[key].trim())
      problems.push(`${key} is required`);
  if (typeof app.id === 'string' && webosIdProblem(app.id))
    problems.push(`id ${app.id} ${webosIdProblem(app.id)}`);
  // ares-package's rule: three numbers of up to nine digits, no leading zeros.
  if (
    typeof app.version === 'string' &&
    !/^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/.test(app.version)
  )
    problems.push(`version ${app.version} is not x.y.z without leading zeros`);
  if (app.type !== undefined && app.type !== 'web')
    problems.push(`type ${JSON.stringify(app.type)} is not web`);
  // The framework handles Back (keyCode 461) itself.
  if (app.disableBackHistoryAPI !== true)
    problems.push('disableBackHistoryAPI is not true');
  if (
    app.resolution !== undefined &&
    !['1920x1080', '1280x720'].includes(app.resolution)
  )
    problems.push(
      `resolution ${JSON.stringify(app.resolution)} is not 1920x1080 or 1280x720`,
    );
  return problems;
}

/**
 * Checks a manifest file, or the manifest in an app directory together with
 * the files it names.
 * @param {string} target
 * @returns {string[]}
 */
export function checkPath(target) {
  const directory = statSync(target).isDirectory();
  const dir = directory ? target : path.dirname(target);
  const file = directory
    ? ['config.xml', 'appinfo.json']
        .map((name) => path.join(dir, name))
        .find(existsSync)
    : target;
  if (!file) return [`${target}: no config.xml or appinfo.json`];
  const text = readFileSync(file, 'utf8');
  const tizen = path.basename(file) === 'config.xml';
  const problems = tizen ? checkTizenConfig(text) : checkWebosAppInfo(text);
  if (directory && !problems.length) {
    const named = tizen
      ? [...text.matchAll(/<(?:content|icon) src="([^"]+)"/g)].map((m) => m[1])
      : [JSON.parse(text).main, JSON.parse(text).icon];
    for (const name of named)
      if (!existsSync(path.join(dir, name)))
        problems.push(
          `${path.basename(file)}: names ${name}, which is not in ${dir}`,
        );
  }
  return problems.map((problem) => `${file}: ${problem}`);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  const targets = process.argv.slice(2);
  if (!targets.length) {
    console.error(
      'Usage: node tests/cli/tv-manifest-check.mjs <config.xml | appinfo.json | app dir>...',
    );
    process.exit(1);
  }
  let failed = false;
  for (const target of targets) {
    const problems = checkPath(target);
    for (const problem of problems) console.error(problem);
    if (problems.length) failed = true;
    else console.log(`tv-manifest-check: ${target} ok`);
  }
  process.exit(failed ? 1 : 0);
}
