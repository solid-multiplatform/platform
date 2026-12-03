#!/usr/bin/env node
// Which repository files a blocking pull-request job runs.
//
//   node scripts/ci-runs.mjs [file...]   print the jobs that run each file, and
//                                        why a run proves nothing (if it does not)
//
// A file counts as run only when a green run of every pull request proves
// that it ran and passed: the workflow triggers on `pull_request` with no
// path, branch or event filter that leaves some pull requests out; the job
// and step are not `continue-on-error` and carry no condition that cannot be
// shown true (a job gated on another job's output, such as which files
// changed, is such a condition, and so is needing a job that has one); and
// the step reaches the file through commands whose failure fails the step.
// Steps are followed through shell scripts, an action's script input (the
// emulator runner's `script:`), npm and pnpm scripts, `node`, `node --test`,
// `python`, `swift` and Vitest (asked with `vitest list --filesOnly`). Code inside a branch counts only when every branch that can
// pass runs it. A path mentioned anywhere else (a comment, an argument, a
// copied fixture) does not count. What the analysis cannot resolve, it does
// not count. It proves that a file runs, not that every line in it does.
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  globSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse as parseYaml } from 'yaml';

export const root = fileURLToPath(new URL('../', import.meta.url));
// The checkout being analysed; pullRequestRuns sets it for the duration of a run.
let checkout = root;

const UNKNOWN = '\u0000';
const known = (value) => typeof value === 'string' && !value.includes(UNKNOWN);

// ---------------------------------------------------------------- tokenizer

const operators = ['&&', '||', ';;', '|', '&', ';', '(', ')'];
const redirection = /^(\d*)(<<<|<<-|<<|>>|>&|<&|&>>|&>|>\||<>|>|<)/;

/** Splits shell source into words and operators. Heredoc bodies are dropped. */
export function tokenize(src) {
  const tokens = [];
  const heredocs = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === ' ' || c === '\t' || c === '\r') i++;
    else if (c === '\\' && src[i + 1] === '\n') i += 2;
    else if (c === '\n') {
      tokens.push({ op: '\n' });
      i++;
      while (heredocs.length) {
        const { tag, strip } = heredocs.shift();
        for (;;) {
          const end = src.indexOf('\n', i);
          const line = src.slice(i, end < 0 ? src.length : end);
          i = end < 0 ? src.length : end + 1;
          if ((strip ? line.replace(/^\t+/, '') : line) === tag || end < 0)
            break;
        }
      }
    } else if (c === '#') while (i < src.length && src[i] !== '\n') i++;
    else if (redirection.test(src.slice(i, i + 8))) {
      const [whole, , op] = src.slice(i).match(redirection);
      let j = i + whole.length;
      if ((op === '>&' || op === '<&') && /[0-9-]/.test(src[j])) {
        i = j + 1;
        continue;
      }
      while (src[j] === ' ' || src[j] === '\t') j++;
      const [raw, end] = readWord(src, j);
      if (op === '<<' || op === '<<-')
        heredocs.push({ tag: raw.replace(/['"\\]/g, ''), strip: op === '<<-' });
      i = end;
    } else {
      const op = operators.find((o) => src.startsWith(o, i));
      if (op) {
        tokens.push({ op });
        i += op.length;
      } else {
        const [raw, end] = readWord(src, i);
        tokens.push({ word: raw });
        i = end;
      }
    }
  }
  return tokens;
}

/** Reads one word starting at `i`; returns [raw, end]. */
function readWord(src, i) {
  let j = i;
  while (j < src.length) {
    const c = src[j];
    if (/[\s;&|()<>]/.test(c)) break;
    if (c === '\\') j += 2;
    else if (c === "'") j = src.indexOf("'", j + 1) + 1 || src.length;
    else if (c === '"') j = skipDouble(src, j + 1);
    else if (c === '$' && src[j + 1] === '(') j = skipParens(src, j + 2);
    else if (c === '$' && src[j + 1] === '{')
      j = src.indexOf('}', j + 2) + 1 || src.length;
    else if (c === '`') j = src.indexOf('`', j + 1) + 1 || src.length;
    else j++;
  }
  return [src.slice(i, j), j];
}

function skipDouble(src, j) {
  while (j < src.length && src[j] !== '"') {
    if (src[j] === '\\') j += 2;
    else if (src[j] === '$' && src[j + 1] === '(') j = skipParens(src, j + 2);
    else j++;
  }
  return j + 1;
}

function skipParens(src, j) {
  let depth = 1;
  while (j < src.length && depth) {
    const c = src[j];
    if (c === '\\') j += 2;
    else if (c === "'") j = src.indexOf("'", j + 1) + 1 || src.length;
    else if (c === '"') j = skipDouble(src, j + 1);
    else {
      if (c === '(') depth++;
      else if (c === ')') depth--;
      j++;
    }
  }
  return j;
}

// ------------------------------------------------------------------- parser

const reserved = new Set([
  'then',
  'elif',
  'else',
  'fi',
  'do',
  'done',
  'esac',
  '}',
]);

/** Parses tokens into a list of and-or lists of pipelines of commands. */
export function parse(tokens) {
  let i = 0;
  const peek = () => tokens[i];
  const isWord = (w) => peek()?.word === w;
  const isOp = (o) => peek()?.op === o;
  const skipNewlines = () => {
    while (isOp('\n')) i++;
  };
  const expectWord = (w) => {
    if (!isWord(w)) throw new Error(`expected "${w}" at token ${i}`);
    i++;
  };

  function list(stop) {
    const items = [];
    for (;;) {
      while (isOp('\n') || isOp(';')) i++;
      const t = peek();
      if (!t || (t.word !== undefined && stop.has(t.word))) break;
      if (t.op === ')' || t.op === ';;') break;
      const node = andOr();
      let background = false;
      if (isOp('&')) {
        background = true;
        i++;
      }
      items.push({ ...node, background });
    }
    return { type: 'list', items };
  }

  function andOr() {
    const parts = [pipeline()];
    const ops = [];
    while (isOp('&&') || isOp('||')) {
      ops.push(peek().op);
      i++;
      skipNewlines();
      parts.push(pipeline());
    }
    return { type: 'andor', parts, ops };
  }

  function pipeline() {
    let negated = false;
    if (isWord('!')) {
      negated = true;
      i++;
    }
    const commands = [command()];
    while (isOp('|')) {
      i++;
      skipNewlines();
      commands.push(command());
    }
    return { type: 'pipeline', commands, negated };
  }

  function command() {
    const t = peek();
    if (t?.op === '(') {
      i++;
      const body = list(new Set());
      if (!isOp(')')) throw new Error('unclosed subshell');
      i++;
      return { type: 'subshell', body };
    }
    if (t?.word === '{') {
      i++;
      const body = list(new Set(['}']));
      expectWord('}');
      return { type: 'group', body };
    }
    if (t?.word === 'if') return ifClause();
    if (t?.word === 'for') return forClause();
    if (t?.word === 'while' || t?.word === 'until') {
      i++;
      const condition = list(new Set(['do']));
      expectWord('do');
      const body = list(new Set(['done']));
      expectWord('done');
      return { type: 'loop', condition, body };
    }
    if (t?.word === 'case') return caseClause();
    if (t?.word === 'function') {
      i++;
      const name = peek().word;
      i++;
      if (isOp('(')) i += 2;
      skipNewlines();
      return { type: 'function', name, body: command() };
    }
    if (
      t?.word !== undefined &&
      tokens[i + 1]?.op === '(' &&
      tokens[i + 2]?.op === ')'
    ) {
      const name = t.word;
      i += 3;
      skipNewlines();
      return { type: 'function', name, body: command() };
    }
    return simple();
  }

  function simple() {
    const words = [];
    if (isWord('[[')) {
      // Inside [[ ]] operators are words of the test.
      while (peek() && !isWord(']]')) {
        const t = tokens[i++];
        words.push(t.word ?? t.op);
      }
      i++;
      return { type: 'simple', words: ['[[', ...words.slice(1), ']]'] };
    }
    while (peek()?.word !== undefined) {
      if (words.length === 0 && reserved.has(peek().word)) break;
      words.push(tokens[i++].word);
    }
    if (!words.length)
      throw new Error(`unexpected token ${JSON.stringify(peek())}`);
    return { type: 'simple', words };
  }

  function ifClause() {
    const branches = [];
    let otherwise;
    i++;
    for (;;) {
      const condition = list(new Set(['then']));
      expectWord('then');
      const body = list(new Set(['elif', 'else', 'fi']));
      branches.push({ condition, body });
      if (isWord('elif')) {
        i++;
        continue;
      }
      if (isWord('else')) {
        i++;
        otherwise = list(new Set(['fi']));
      }
      expectWord('fi');
      return { type: 'if', branches, otherwise };
    }
  }

  function forClause() {
    i++;
    const name = peek().word;
    i++;
    let items;
    skipNewlines();
    if (isWord('in')) {
      i++;
      items = [];
      while (peek()?.word !== undefined) items.push(tokens[i++].word);
    }
    while (isOp(';') || isOp('\n')) i++;
    expectWord('do');
    const body = list(new Set(['done']));
    expectWord('done');
    return { type: 'for', name, items, body };
  }

  function caseClause() {
    i++;
    const subject = peek().word;
    i++;
    skipNewlines();
    expectWord('in');
    const arms = [];
    for (;;) {
      skipNewlines();
      if (isWord('esac')) {
        i++;
        return { type: 'case', subject, arms };
      }
      if (isOp('(')) i++;
      const patterns = [];
      while (!isOp(')')) {
        if (peek()?.word !== undefined) patterns.push(peek().word);
        i++;
      }
      i++;
      const body = list(new Set(['esac']));
      arms.push({ patterns, body });
      if (isOp(';;')) i++;
    }
  }

  const result = list(new Set());
  if (i < tokens.length) throw new Error(`unexpected token at ${i}`);
  return result;
}

// ---------------------------------------------------------------- evaluator

/**
 * The state of one shell. `vars` maps a name to a string, or to UNKNOWN when
 * its value cannot be known before the run; a name not in `vars` is unknown.
 */
function shell(options) {
  return {
    cwd: options.cwd,
    vars: { ...options.env },
    exported: new Set(Object.keys(options.env ?? {})),
    positional: options.args ?? [],
    zero: options.zero ?? UNKNOWN,
    functions: {},
    errexit: options.errexit ?? false,
    pipefail: options.pipefail ?? false,
    depth: options.depth ?? 0,
  };
}

const clone = (s) => ({
  ...s,
  vars: { ...s.vars },
  exported: new Set(s.exported),
  functions: { ...s.functions },
});

/** Merges branch states: what differs between them becomes unknown. */
function merge(target, states) {
  if (!states.length) return;
  const names = new Set(states.flatMap((s) => Object.keys(s.vars)));
  for (const name of names) {
    const values = new Set(states.map((s) => s.vars[name] ?? UNKNOWN));
    target.vars[name] = values.size === 1 ? [...values][0] : UNKNOWN;
  }
  const cwds = new Set(states.map((s) => s.cwd));
  target.cwd = cwds.size === 1 ? states[0].cwd : UNKNOWN;
  for (const s of states) {
    for (const name of s.exported) target.exported.add(name);
    Object.assign(target.functions, s.functions);
  }
  target.errexit = states.every((s) => s.errexit);
  target.pipefail = states.every((s) => s.pipefail);
}

const union = (a, b) => new Set([...a, ...b]);
const intersect = (a, b) => new Set([...a].filter((x) => b.has(x)));

/**
 * A result: `proven` is the set of files a passing run of the node proves
 * ran; `exit` is 'no', 'maybe', 'yes' (a successful `exit`) or 'return';
 * `impossible` marks a path that cannot pass (it exits non-zero).
 */
const result = (proven = new Set(), exit = 'no', impossible = false) => ({
  proven,
  exit,
  impossible,
});

/** Runs a list. `must`: the list's own status decides the caller's. */
function runList(node, s, must) {
  let proven = new Set();
  let reached = true;
  let exit = 'no';
  const items = node.items;
  for (let k = 0; k < items.length; k++) {
    const item = items[k];
    const last = k === items.length - 1;
    const mode = item.background
      ? 'none'
      : last && must
        ? 'must'
        : s.errexit
          ? 'errexit'
          : 'none';
    const r = runAndOr(item, s, mode);
    // A statement that cannot pass after an uncertain exit: only the paths
    // that exited earlier pass.
    if (r.impossible && mode !== 'none')
      return reached ? result(proven, exit, true) : result(proven, 'maybe');
    if (reached) proven = union(proven, r.proven);
    if (r.exit === 'yes' || r.exit === 'return')
      return result(proven, reached ? r.exit : 'maybe');
    if (r.exit === 'maybe') {
      reached = false;
      exit = 'maybe';
    }
  }
  return result(proven, exit);
}

/**
 * An and-or list. In 'must' mode it has to succeed; in 'errexit' mode only
 * its last pipeline's failure stops the shell (bash's `set -e` rule); in
 * 'none' mode its status is ignored.
 */
function runAndOr(node, s, mode) {
  const { parts, ops } = node;
  if (parts.length === 1) return runPipeline(parts[0], s, mode !== 'none');
  const results = [runPipeline(parts[0], s, true)];
  for (let k = 1; k < parts.length; k++) {
    if (ops[k - 1] === '||') {
      const branch = clone(s);
      results.push(runPipeline(parts[k], branch, true));
      merge(s, [s, branch]);
    } else results.push(runPipeline(parts[k], s, true));
  }
  const exit = results.some((r) => r.exit !== 'no') ? 'maybe' : 'no';
  if (mode === 'none') return result(new Set(), exit);
  if (mode === 'errexit' && ops.at(-1) === '&&') return result(new Set(), exit);
  // Success of a && b proves both; success of a || b proves only what both
  // alternatives prove. Bash groups && and || left to right.
  let acc = results[0];
  for (let k = 1; k < results.length; k++) {
    const r = results[k];
    if (ops[k - 1] === '&&')
      acc =
        acc.impossible || r.impossible
          ? result(new Set(), 'no', true)
          : result(union(acc.proven, r.proven));
    else if (acc.impossible) acc = result(r.proven, 'no', r.impossible);
    else if (!r.impossible) acc = result(intersect(acc.proven, r.proven));
  }
  return result(acc.proven, exit, acc.impossible);
}

function runPipeline(node, s, must) {
  if (node.commands.length === 1 && !node.negated)
    return runCommand(node.commands[0], s, must);
  const results = node.commands.map((c) => runCommand(c, clone(s), must));
  if (!must || node.negated) return result();
  const proven = s.pipefail
    ? results.reduce((acc, r) => union(acc, r.proven), new Set())
    : results.at(-1).proven;
  return result(proven);
}

function runCommand(node, s, must) {
  switch (node.type) {
    case 'simple':
      return runSimple(node.words, s, must);
    case 'group':
      return runList(node.body, s, must);
    case 'subshell': {
      const r = runList(node.body, clone(s), must);
      return result(r.proven, 'no', r.impossible);
    }
    case 'function':
      s.functions[node.name] = node.body;
      return result();
    case 'if':
      return runIf(node, s, must);
    case 'case':
      return runCase(node, s, must);
    case 'for':
      return runFor(node, s, must);
    case 'loop': {
      // A while or until body may run any number of times, or none.
      const branch = clone(s);
      runList(node.condition, branch, false);
      runList(node.body, branch, false);
      merge(s, [s, branch]);
      return result();
    }
    default:
      throw new Error(`unknown node ${node.type}`);
  }
}

/** Runs alternative branches; proves what every passable branch proves. */
function alternatives(s, must, branches) {
  const states = [];
  const results = [];
  for (const body of branches) {
    const branch = clone(s);
    const r = body ? runList(body, branch, must) : result();
    if (r.impossible) continue;
    states.push(branch);
    results.push(r);
  }
  if (!results.length) return result(new Set(), 'no', true);
  merge(s, states);
  const proven = results.map((r) => r.proven).reduce((a, b) => intersect(a, b));
  const exits = results.map((r) => r.exit);
  const exit = exits.every((e) => e === exits[0])
    ? exits[0]
    : exits.some((e) => e !== 'no')
      ? 'maybe'
      : 'no';
  return result(proven, exit);
}

function runIf(node, s, must) {
  for (let k = 0; k < node.branches.length; k++) {
    const { condition, body } = node.branches[k];
    runList(condition, s, false);
    const value = testValue(condition, s);
    if (value === true) return runList(body, s, must);
    if (value === undefined) {
      const rest = { ...node, branches: node.branches.slice(k + 1) };
      return alternatives(s, must, [
        body,
        rest.branches.length
          ? { type: 'list', items: [ifAsItem(rest)] }
          : node.otherwise,
      ]);
    }
  }
  return node.otherwise ? runList(node.otherwise, s, must) : result();
}

const ifAsItem = (node) => ({
  type: 'andor',
  parts: [{ type: 'pipeline', commands: [node], negated: false }],
  ops: [],
  background: false,
});

function runCase(node, s, must) {
  const subject = expandWord(node.subject, s, false);
  if (subject.length === 1 && known(subject[0])) {
    for (const arm of node.arms)
      for (const pattern of arm.patterns) {
        const p = expandWord(pattern, s, false);
        if (p.length !== 1 || !known(p[0])) return caseUnknown(node, s, must);
        if (path.matchesGlob(subject[0], p[0]) || subject[0] === p[0])
          return runList(arm.body, s, must);
      }
    return result();
  }
  return caseUnknown(node, s, must);
}

function caseUnknown(node, s, must) {
  const hasDefault = node.arms.some((a) => a.patterns.includes('*'));
  return alternatives(s, must, [
    ...node.arms.map((a) => a.body),
    ...(hasDefault ? [] : [undefined]),
  ]);
}

function runFor(node, s, must) {
  const values = [];
  for (const raw of node.items ?? ['"$@"']) {
    if (/\{[^}]*(\.\.|,)[^}]*\}/.test(raw)) return unknownLoop(node, s);
    const fields = expandWord(raw, s, true);
    if (fields.some((f) => !known(f))) return unknownLoop(node, s);
    values.push(...fields);
  }
  if (containsWord(node.body, ['break', 'continue']))
    return unknownLoop(node, s);
  let proven = new Set();
  for (let k = 0; k < values.length; k++) {
    s.vars[node.name] = values[k];
    const r = runList(node.body, s, must && k === values.length - 1);
    if (r.impossible) return result(proven, 'no', true);
    proven = union(proven, r.proven);
    if (r.exit !== 'no') return result(proven, r.exit);
  }
  return result(proven);
}

function unknownLoop(node, s) {
  const branch = clone(s);
  branch.vars[node.name] = UNKNOWN;
  runList(node.body, branch, false);
  merge(s, [s, branch]);
  return result();
}

function containsWord(node, words) {
  return JSON.stringify(node).match(
    new RegExp(`"words":\\["(${words.join('|')})"`),
  );
}

/** The value of an `if` condition, or undefined when it cannot be known. */
function testValue(condition, s) {
  if (condition.items.length !== 1) return undefined;
  const { parts, ops } = condition.items[0];
  if (parts.length !== 1 || ops.length) return undefined;
  const { commands, negated } = parts[0];
  if (commands.length !== 1 || commands[0].type !== 'simple') return undefined;
  const words = commands[0].words;
  let value;
  if (words[0] === 'true' && words.length === 1) value = true;
  else if (words[0] === 'false' && words.length === 1) value = false;
  else if (words[0] === '[[' && words.at(-1) === ']]')
    value = testExpression(words.slice(1, -1), s);
  else if (words[0] === '[' && words.at(-1) === ']')
    value = testExpression(words.slice(1, -1), s);
  else if (words[0] === 'test') value = testExpression(words.slice(1), s);
  if (value === undefined) return undefined;
  return negated ? !value : value;
}

function testExpression(words, s) {
  for (const [op, combine] of [
    [
      '||',
      (a, b) =>
        a === true || b === true
          ? true
          : a === false && b === false
            ? false
            : undefined,
    ],
    [
      '&&',
      (a, b) =>
        a === false || b === false
          ? false
          : a === true && b === true
            ? true
            : undefined,
    ],
  ]) {
    const k = words.lastIndexOf(op);
    if (k > 0)
      return combine(
        testExpression(words.slice(0, k), s),
        testExpression(words.slice(k + 1), s),
      );
  }
  if (words[0] === '!') {
    const v = testExpression(words.slice(1), s);
    return v === undefined ? undefined : !v;
  }
  const value = (raw) => {
    const f = expandWord(raw, s, false);
    return f.length === 1 && known(f[0]) ? f[0] : undefined;
  };
  if (words.length === 2) {
    const v = value(words[1]);
    if (v === undefined) return undefined;
    if (words[0] === '-z') return v === '';
    if (words[0] === '-n') return v !== '';
    return undefined;
  }
  if (words.length === 3) {
    const [a, op, b] = [value(words[0]), words[1], value(words[2])];
    if (a === undefined || b === undefined) return undefined;
    if (op === '==' || op === '=') return a === b;
    if (op === '!=') return a !== b;
    if (op === '-eq') return Number(a) === Number(b);
    if (op === '-ne') return Number(a) !== Number(b);
  }
  return undefined;
}

// ---------------------------------------------------------------- expansion

/**
 * Expands one word into fields. A field that depends on something unknown
 * contains UNKNOWN. Unquoted globs are matched against the file system.
 */
export function expandWord(raw, s, glob = true) {
  if (raw === '"$@"' || raw === '$@' || raw === '"$*"' || raw === '$*')
    return [...s.positional];
  let out = '';
  let pattern = false;
  let i = 0;
  while (i < raw.length) {
    const c = raw[i];
    if (c === "'") {
      const end = raw.indexOf("'", i + 1);
      out += raw.slice(i + 1, end);
      i = end + 1;
    } else if (c === '"') {
      const end = skipDouble(raw, i + 1);
      out += expandInner(raw.slice(i + 1, end - 1), s, true);
      i = end;
    } else if (c === '\\') {
      out += raw[i + 1] ?? '';
      i += 2;
    } else if (c === '$') {
      const [value, end] = dollar(raw, i, s);
      out += value;
      i = end;
    } else if (c === '`') {
      out += UNKNOWN;
      i = raw.indexOf('`', i + 1) + 1 || raw.length;
    } else {
      if ('*?['.includes(c)) pattern = true;
      if (c === '~' && i === 0) out += UNKNOWN;
      else out += c;
      i++;
    }
  }
  if (glob && pattern) {
    if (!known(out) || !known(s.cwd)) return [UNKNOWN];
    const matches = globSync(out, { cwd: s.cwd }).sort();
    if (matches.length) return matches;
  }
  return [out];
}

function expandInner(text, s) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '\\' && '$`"\\'.includes(text[i + 1])) {
      out += text[i + 1];
      i += 2;
    } else if (c === '$') {
      const [value, end] = dollar(text, i, s);
      out += value;
      i = end;
    } else if (c === '`') {
      out += UNKNOWN;
      i = text.indexOf('`', i + 1) + 1 || text.length;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** Expands the `$` construct at `i`; returns [value, end]. */
function dollar(text, i, s) {
  const next = text[i + 1];
  if (next === '(') {
    const end = skipParens(text, i + 2);
    return [substitute(text.slice(i + 2, end - 1), s), end];
  }
  if (next === '{') {
    const end = text.indexOf('}', i + 2);
    const body = text.slice(i + 2, end);
    const m = body.match(/^([A-Za-z_][A-Za-z0-9_]*|[0-9])(:?[-?=+])?(.*)$/s);
    if (!m) return [UNKNOWN, end + 1];
    const value = variable(m[1], s);
    const [, , op, word] = m;
    if (!op) return [value ?? '', end + 1];
    const empty = op.startsWith(':')
      ? value === undefined || value === ''
      : value === undefined;
    if (value === UNKNOWN) return [UNKNOWN, end + 1];
    if (op.endsWith('-') || op.endsWith('='))
      return [empty ? expandInner(word, s) : value, end + 1];
    if (op.endsWith('?')) return [empty ? UNKNOWN : value, end + 1];
    if (op.endsWith('+')) return [empty ? '' : expandInner(word, s), end + 1];
  }
  const m = text.slice(i + 1).match(/^([A-Za-z_][A-Za-z0-9_]*|[0-9#?$!@*-])/);
  if (!m) return ['$', i + 1];
  const value = variable(m[1], s);
  return [value === undefined ? '' : value, i + 1 + m[1].length];
}

/** A variable's value: a string, UNKNOWN, or undefined when surely unset. */
function variable(name, s) {
  if (name === '0') return s.zero;
  if (/^[1-9]$/.test(name)) return s.positional[Number(name) - 1];
  if (name === '#') return String(s.positional.length);
  if (name === '@' || name === '*') return s.positional.join(' ');
  if (Object.hasOwn(s.vars, name)) return s.vars[name];
  return UNKNOWN;
}

/** Command substitution: only `pwd`, `dirname` and `cd DIR && pwd`. */
function substitute(text, s) {
  let tree;
  try {
    tree = parse(tokenize(text));
  } catch {
    return UNKNOWN;
  }
  const inner = clone(s);
  let value = UNKNOWN;
  for (const item of tree.items) {
    for (const [k, part] of item.parts.entries()) {
      if (k > 0 && item.ops[k - 1] !== '&&') return UNKNOWN;
      if (part.commands.length !== 1 || part.commands[0].type !== 'simple')
        return UNKNOWN;
      const words = part.commands[0].words.flatMap((w) =>
        expandWord(w, inner, false),
      );
      if (words[0] === 'pwd') value = inner.cwd;
      else if (words[0] === 'cd' && words.length === 2)
        inner.cwd = resolve(inner.cwd, words[1]);
      else if (words[0] === 'dirname' && words.length === 2)
        value = known(words[1]) ? path.dirname(words[1]) : UNKNOWN;
      else return UNKNOWN;
    }
  }
  return value;
}

const resolve = (cwd, p) =>
  known(p) && (path.isAbsolute(p) || known(cwd))
    ? path.resolve(known(cwd) ? cwd : '/', p)
    : UNKNOWN;

// ----------------------------------------------------------------- commands

const assignment = /^([A-Za-z_][A-Za-z0-9_]*)=/;

function runSimple(rawWords, s, must) {
  if (rawWords[0] === '[[') return result();
  const env = {};
  let k = 0;
  for (; k < rawWords.length && assignment.test(rawWords[k]); k++) {
    const [, name] = rawWords[k].match(assignment);
    const value = expandWord(rawWords[k].slice(name.length + 1), s, false);
    env[name] = value.length === 1 ? value[0] : UNKNOWN;
  }
  if (k === rawWords.length) {
    Object.assign(s.vars, env);
    return result();
  }
  const argv = rawWords.slice(k).flatMap((w) => expandWord(w, s));
  return execute(argv, s, env, must);
}

/** Runs an expanded command; `env` holds the assignments before it. */
function execute(argv, s, env, must) {
  const [name, ...args] = argv;
  if (!known(name)) return result();
  switch (name) {
    case 'cd':
      s.cwd = args.length === 1 ? resolve(s.cwd, args[0]) : UNKNOWN;
      return result();
    case 'set':
      for (let k = 0; k < args.length; k++) {
        const a = args[k];
        if (!known(a) || !/^[-+]/.test(a)) continue;
        const on = a[0] === '-';
        if (a.slice(1).includes('e') && !a.startsWith('--')) s.errexit = on;
        if (/^[-+][a-z]*o$/.test(a) && args[k + 1] === 'pipefail')
          s.pipefail = on;
        if (/^[-+][a-z]*o$/.test(a) && args[k + 1] === 'errexit')
          s.errexit = on;
      }
      return result();
    case 'export':
    case 'local':
    case 'declare':
    case 'readonly':
      for (const a of args) {
        if (!known(a) && !a.includes('=')) continue;
        const m = a.match(/^([A-Za-z_][A-Za-z0-9_]*)(=(.*))?$/s);
        if (!m) continue;
        if (m[2] !== undefined) s.vars[m[1]] = m[3];
        if (name === 'export') s.exported.add(m[1]);
      }
      return result();
    case 'exit':
    case 'return':
      return args.length === 0 || args[0] === '0'
        ? result(new Set(), name === 'exit' ? 'yes' : 'return')
        : result(new Set(), 'no', true);
    case 'false':
      return result(new Set(), 'no', must);
    case 'source':
    case '.':
    case 'eval':
      // Anything may have changed.
      for (const key of Object.keys(s.vars)) s.vars[key] = UNKNOWN;
      s.cwd = UNKNOWN;
      return result();
    case 'exec':
      if (args.length) {
        // The shell is replaced: nothing after this line runs.
        const r = execute(args, s, env, must);
        return result(r.proven, 'yes', r.impossible);
      }
      return result();
  }
  if (s.functions[name]) {
    if (s.depth > 20) return result();
    // Bash functions share the caller's variables; assignments before the
    // call last for the call only.
    const positional = s.positional;
    const before = Object.fromEntries(
      Object.keys(env).map((key) => [key, Object.hasOwn(s.vars, key)]),
    );
    const saved = { ...s.vars };
    Object.assign(s.vars, env);
    s.positional = args;
    s.depth++;
    const r = runCommand(s.functions[name], s, must);
    s.depth--;
    s.positional = positional;
    for (const [key, had] of Object.entries(before))
      if (had) s.vars[key] = saved[key];
      else delete s.vars[key];
    return result(r.proven, r.exit === 'return' ? 'no' : r.exit, r.impossible);
  }
  const child = { ...childEnv(s), ...env };
  const program = path.basename(name);
  const wrapped = unwrap(program, args, child);
  if (wrapped) return execute(wrapped, s, child, must);
  if (!must) return result();
  const files = programRuns(program, name, args, s, child);
  return result(files);
}

function childEnv(s) {
  const env = {};
  for (const name of s.exported) env[name] = s.vars[name] ?? UNKNOWN;
  return env;
}

/** The command a wrapper such as `env` or `xvfb-run` runs, if `program` is one. */
function unwrap(program, args, env) {
  const rest = [...args];
  const take = (valueOptions) => {
    while (rest.length && known(rest[0]) && rest[0].startsWith('-')) {
      const option = rest.shift();
      if (option === '--') break;
      if (valueOptions.includes(option)) rest.shift();
    }
    return rest;
  };
  switch (program) {
    case 'env': {
      while (rest.length) {
        const a = rest[0];
        if (a === '-u' || a === '--unset') {
          rest.splice(0, 2);
          continue;
        }
        if (known(a) && a.startsWith('-')) {
          rest.shift();
          continue;
        }
        const m = known(a) && a.match(assignment);
        if (!m) break;
        env[m[1]] = a.slice(m[1].length + 1);
        rest.shift();
      }
      return rest.length ? rest : undefined;
    }
    case 'sudo':
      return take(['-u', '-g', '-C', '-D']);
    case 'timeout':
      take(['-s', '--signal', '-k', '--kill-after']);
      rest.shift();
      return rest;
    case 'xvfb-run':
      return take(
        '-s --server-args -n --server-num -e --error-file -f --auth-file -p --xauth-protocol'.split(
          ' ',
        ),
      );
    case 'nice':
      return take(['-n']);
    case 'nohup':
    case 'time':
      return take([]);
    case 'command':
      return rest[0] === '-v' || rest[0] === '-V' ? undefined : take([]);
  }
  return undefined;
}

/** The repository files that running `program` with `args` proves ran. */
function programRuns(program, name, args, s, env) {
  const cwd = s.cwd;
  switch (program) {
    case 'bash':
    case 'sh':
      return runShellProgram(args, s, env);
    case 'node':
      return runNode(args, cwd);
    case 'python':
    case 'python3':
      return runFirstFile(args, cwd, ['-c', '-m', '-'], ['-W', '-X']);
    case 'swift':
      return runFirstFile(args, cwd, ['-e'], []);
    case 'npm':
      return runNpm(args, s, env);
    case 'pnpm':
      return runPnpm(args, s, env);
    case 'corepack':
      if (args[0] === 'pnpm' || args[0] === 'npm')
        return execute(args, { ...s }, env, true).proven;
      return new Set();
    case 'npx': {
      const rest = [...args];
      while (rest.length && known(rest[0]) && rest[0].startsWith('-'))
        rest.shift();
      return rest.length ? execute(rest, s, env, true).proven : new Set();
    }
    case 'vitest':
      return runVitest(args, cwd);
  }
  // A script run by its path.
  if (name.includes('/')) {
    const file = repositoryFile(resolve(cwd, name));
    if (!file) return new Set();
    if (/\.(sh|bash)$/.test(file))
      return runShellProgram([name, ...args], s, env);
    return new Set([file]);
  }
  return new Set();
}

/** A repository-relative path for an absolute path, if it is a file here. */
function repositoryFile(absolute) {
  if (!known(absolute)) return undefined;
  const relative = path.relative(checkout, absolute);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return undefined;
  if (!existsSync(absolute) || !statSync(absolute).isFile()) return undefined;
  return relative.split(path.sep).join('/');
}

function runShellProgram(args, s, env) {
  let errexit = false;
  const rest = [...args];
  while (rest.length && known(rest[0]) && /^[-+]/.test(rest[0])) {
    const option = rest.shift();
    if (option === '-c')
      return runScriptText(rest[0] ?? '', s, env, rest.slice(1), { errexit });
    if (option === '-o' || option === '+o') {
      if (rest.shift() === 'errexit') errexit = option === '-o';
      continue;
    }
    if (option === '--') break;
    if (option.startsWith('--')) continue;
    if (option.slice(1).includes('e')) errexit = option[0] === '-';
    if (option.endsWith('o') && rest.shift() === 'errexit')
      errexit = option[0] === '-';
  }
  if (!rest.length) return new Set();
  const file = repositoryFile(resolve(s.cwd, rest[0]));
  if (!file) return new Set();
  if (s.depth > 20) return new Set([file]);
  const text = readFileSync(path.join(checkout, file), 'utf8');
  const inner = runScriptText(text, s, env, rest.slice(1), {
    errexit,
    zero: path.join(checkout, file),
  });
  return union(new Set([file]), inner);
}

/** Runs shell text in a new process; returns what a pass proves. */
function runScriptText(text, s, env, args, options = {}) {
  if (!known(text)) return new Set();
  const child = shell({
    cwd: s.cwd,
    env,
    args,
    zero: options.zero,
    errexit: options.errexit,
    pipefail: options.pipefail,
    depth: s.depth + 1,
  });
  const tree = parse(tokenize(text));
  const r = runList(tree, child, true);
  return r.impossible ? new Set() : r.proven;
}

function runNode(args, cwd) {
  const files = new Set();
  const values = new Set(
    '--import -r --require --loader --experimental-loader -C --conditions --env-file --input-type --test-name-pattern --test-reporter --test-reporter-destination --test-concurrency --test-shard --stack-size --title'.split(
      ' ',
    ),
  );
  const preload = new Set(['--import', '-r', '--require']);
  // Options after which node runs no file: inline code, stdin, syntax only.
  const stops = new Set(
    '-e --eval -p --print -c --check - -v --version -h --help'.split(' '),
  );
  let test = false;
  const positional = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (!known(a)) {
      if (positional.length === 0 && !test) return new Set();
      positional.push(a);
      continue;
    }
    if (positional.length && !test) break;
    if (a === '--') {
      positional.push(...args.slice(k + 1));
      break;
    }
    if (stops.has(a)) return files;
    if (a === '--test') test = true;
    else if (values.has(a)) {
      const value = args[++k];
      if (preload.has(a)) addFile(files, cwd, value);
    } else if (/^--(import|require)=/.test(a))
      addFile(files, cwd, a.slice(a.indexOf('=') + 1));
    else if (!a.startsWith('-')) positional.push(a);
  }
  if (test) {
    for (const p of positional)
      if (known(p) && /[*?[]/.test(p) && known(cwd))
        for (const m of globSync(p, { cwd })) addFile(files, cwd, m);
      else addFile(files, cwd, p);
    return files;
  }
  if (positional.length) addFile(files, cwd, positional[0]);
  return files;
}

function addFile(files, cwd, p) {
  const file = repositoryFile(resolve(cwd, p));
  if (file) files.add(file);
}

function runFirstFile(args, cwd, stops, valueOptions) {
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (!known(a)) return new Set();
    if (stops.includes(a)) return new Set();
    if (valueOptions.includes(a)) {
      k++;
      continue;
    }
    if (a.startsWith('-')) continue;
    const files = new Set();
    addFile(files, cwd, a);
    return files;
  }
  return new Set();
}

function packageDir(from) {
  if (!known(from)) return UNKNOWN;
  for (let dir = from; ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, 'package.json'))) return dir;
    if (dir === path.dirname(dir)) return UNKNOWN;
  }
}

function workspaceRoot(from) {
  if (!known(from)) return UNKNOWN;
  for (let dir = from; ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, 'pnpm-workspace.yaml'))) return dir;
    if (dir === path.dirname(dir)) return UNKNOWN;
  }
}

function packageScript(dir, name, s, env, extra) {
  if (!known(dir) || !known(name)) return new Set();
  const manifest = path.join(dir, 'package.json');
  if (!existsSync(manifest)) return new Set();
  const script = JSON.parse(readFileSync(manifest, 'utf8')).scripts?.[name];
  if (typeof script !== 'string') return new Set();
  const quoted = extra.map((a) =>
    known(a) ? `'${a.replaceAll("'", `'\\''`)}'` : UNKNOWN,
  );
  return runScriptText(
    [script, ...quoted].join(' '),
    { ...s, cwd: dir },
    env,
    [],
  );
}

function runNpm(args, s, env) {
  let dir = s.cwd;
  const rest = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a === '--prefix') dir = resolve(s.cwd, args[++k]);
    else if (known(a) && a.startsWith('--prefix='))
      dir = resolve(s.cwd, a.slice(9));
    else if (known(a) && /^--(workspace|workspaces)\b|^-w$/.test(a))
      return new Set();
    else if (known(a) && /^-/.test(a) && !rest.length) continue;
    else rest.push(a);
  }
  dir = packageDir(dir);
  const [command, ...more] = rest;
  let name;
  let extra = more;
  if (['test', 't', 'tst'].includes(command)) name = 'test';
  else if (['run', 'run-script', 'rum', 'urn'].includes(command)) {
    [name, ...extra] = more;
  } else if (command === 'start') name = 'start';
  else return new Set();
  extra = extra.filter((a) => a !== '--');
  return packageScript(dir, name, s, env, extra);
}

const pnpmCommands = new Set(
  'add install i update up remove rm link unlink import rebuild prune fetch dedupe pack publish store dlx create outdated list ls why audit licenses config root bin env setup server deploy patch'.split(
    ' ',
  ),
);

function runPnpm(args, s, env) {
  let dir = s.cwd;
  let workspace = false;
  const rest = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (!rest.length && (a === '--dir' || a === '-C'))
      dir = resolve(s.cwd, args[++k]);
    else if (!rest.length && known(a) && a.startsWith('--dir='))
      dir = resolve(s.cwd, a.slice(6));
    else if (!rest.length && (a === '-w' || a === '--workspace-root'))
      workspace = true;
    else if (
      !rest.length &&
      known(a) &&
      /^(--filter|-F|-r|--recursive)/.test(a)
    )
      return new Set();
    else if (!rest.length && known(a) && a.startsWith('-')) continue;
    else rest.push(a);
  }
  dir = workspace ? workspaceRoot(dir) : packageDir(dir);
  const [command, ...more] = rest;
  if (!known(command)) return new Set();
  if (command === 'exec') {
    const inner = { ...s, cwd: dir };
    return execute(more, inner, env, true).proven;
  }
  if (command === 'run' || command === 'run-script') {
    const [name, ...extra] = more;
    return packageScript(
      dir,
      name,
      s,
      env,
      extra.filter((a) => a !== '--'),
    );
  }
  if (command === 'test' || command === 't')
    return packageScript(dir, 'test', s, env, more);
  if (pnpmCommands.has(command)) return new Set();
  return packageScript(dir, command, s, env, more);
}

/** Asks Vitest which files a run with these arguments collects. */
function runVitest(args, cwd) {
  if (!known(cwd) || args.some((a) => !known(a))) return new Set();
  const rest = [...args];
  if (['run', 'related'].includes(rest[0])) rest.shift();
  else if (['list', 'bench', 'init', 'dev', 'watch'].includes(rest[0]))
    return new Set();
  let binary;
  try {
    const require = createRequire(path.join(cwd, 'package.json'));
    binary = path.join(
      path.dirname(require.resolve('vitest/package.json')),
      'vitest.mjs',
    );
  } catch {
    return new Set();
  }
  const key = JSON.stringify([cwd, rest]);
  if (!vitestCache.has(key)) {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ci-runs-'));
    const out = path.join(dir, 'files.json');
    try {
      execFileSync(
        process.execPath,
        [binary, 'list', '--filesOnly', `--json=${out}`, ...rest],
        { cwd, stdio: ['ignore', 'ignore', 'pipe'] },
      );
      const listed = JSON.parse(readFileSync(out, 'utf8'));
      vitestCache.set(
        key,
        listed.map((t) => t.file),
      );
    } catch (error) {
      throw new Error(
        `vitest list failed in ${path.relative(checkout, cwd)} (${rest.join(' ')}): ${error.stderr ?? error.message}`,
        { cause: error },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const files = new Set();
  for (const file of vitestCache.get(key)) addFile(files, cwd, file);
  return files;
}
const vitestCache = new Map();

// ---------------------------------------------------------------- workflows

/**
 * Evaluates a GitHub expression for one matrix combination: true, false, or
 * undefined when it cannot be known before the run.
 */
export function evaluate(value, matrix) {
  if (typeof value === 'boolean') return value;
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  const inner = text.match(/^\$\{\{([\s\S]*)\}\}$/)?.[1].trim() ?? text;
  if (inner === 'true') return true;
  if (inner === 'false') return false;
  if (/^(always|success)\(\)$/.test(inner)) return true;
  if (/^(failure|cancelled)\(\)$/.test(inner)) return false;
  const m = inner.match(/^matrix\.([\w-]+)\s*(==|!=)\s*'([^']*)'$/);
  if (m && Object.hasOwn(matrix, m[1]))
    return (String(matrix[m[1]]) === m[3]) === (m[2] === '==');
  return undefined;
}

/**
 * Replaces `${{ matrix.x }}` with its value, `${{ github.workspace }}` with
 * the checkout, and any other expression with UNKNOWN.
 */
export function interpolate(text, matrix, workspace = UNKNOWN) {
  return String(text).replace(/\$\{\{\s*([^}]*?)\s*\}\}/g, (_, expr) => {
    if (expr === 'github.workspace') return workspace;
    const m = expr.match(/^matrix\.([\w-]+)$/);
    return m && Object.hasOwn(matrix, m[1]) ? String(matrix[m[1]]) : UNKNOWN;
  });
}

/** The combinations of a job's matrix, or undefined if it cannot be expanded. */
export function combinations(matrix) {
  if (matrix === undefined) return [{}];
  if (typeof matrix !== 'object' || matrix === null) return undefined;
  const { include = [], exclude = [], ...axes } = matrix;
  if (!Array.isArray(include) || !Array.isArray(exclude)) return undefined;
  let combos = [{}];
  for (const [key, values] of Object.entries(axes)) {
    if (!Array.isArray(values)) return undefined;
    combos = combos.flatMap((c) => values.map((v) => ({ ...c, [key]: v })));
  }
  const matches = (combo, partial) =>
    Object.entries(partial).every(([k, v]) => combo[k] === v);
  combos = combos.filter((c) => !exclude.some((e) => matches(c, e)));
  if (!Object.keys(axes).length) combos = [];
  const original = combos.map((c) => ({ ...c }));
  for (const entry of include) {
    const targets = combos.filter((c, k) =>
      Object.entries(entry).every(
        ([key, v]) =>
          !Object.hasOwn(original[k], key) || original[k][key] === v,
      ),
    );
    if (targets.length && Object.keys(axes).length)
      for (const c of targets) Object.assign(c, entry);
    else combos.push({ ...entry });
  }
  return combos;
}

const pullRequestTrigger = (on) => {
  if (typeof on === 'string') return on === 'pull_request' ? {} : undefined;
  if (Array.isArray(on)) return on.includes('pull_request') ? {} : undefined;
  if (on === null || typeof on !== 'object' || !('pull_request' in on))
    return undefined;
  return on.pull_request ?? {};
};

/** The branch pull requests target. */
const baseBranch = 'main';
const asList = (value) => (Array.isArray(value) ? value : [value]);

/**
 * Why a workflow with this `pull_request` trigger runs on only some pull
 * requests against main, or undefined when it runs on every one. A
 * `paths-ignore` that lists only other workflow files is no limit: a pull
 * request that changes nothing else changes nothing this workflow tests.
 */
export function triggerCondition(trigger, workflowFile) {
  if (trigger.paths !== undefined)
    return `only when a pull request changes ${asList(trigger.paths).join(', ')}`;
  const ignored = trigger['paths-ignore'];
  if (
    ignored !== undefined &&
    !asList(ignored).every(
      (p) =>
        /^\.github\/workflows\/[\w.-]+\.ya?ml$/.test(p) &&
        path.basename(p) !== workflowFile,
    )
  )
    return `not when a pull request changes only ${asList(ignored).join(', ')}`;
  if (
    trigger.branches !== undefined &&
    !asList(trigger.branches).some((b) => path.matchesGlob(baseBranch, b))
  )
    return `only on pull requests against ${asList(trigger.branches).join(', ')}`;
  if (
    trigger['branches-ignore'] !== undefined &&
    asList(trigger['branches-ignore']).some((b) =>
      path.matchesGlob(baseBranch, b),
    )
  )
    return `not on pull requests against ${baseBranch}`;
  if (
    trigger.types !== undefined &&
    !['opened', 'synchronize'].every((t) => asList(trigger.types).includes(t))
  )
    return `only on pull request events ${asList(trigger.types).join(', ')}`;
  return undefined;
}

/**
 * Actions that run a shell script given as an input. The emulator runner
 * runs each non-empty line that does not start with `#` as `sh -c <line>` in
 * `working-directory`; a failing line fails the step.
 */
const scriptActions = {
  'reactivecircus/android-emulator-runner': {
    inputs: ['pre-emulator-launch-script', 'script'],
    cwd: 'working-directory',
  },
};

/** The files a pass of this step proves ran. */
function stepRuns(step, { base, matrix, defaults, env, windows }) {
  const stepEnv = { ...env, ...stringValues(step.env, matrix, base) };
  const at = (dir) => path.resolve(base, interpolate(dir ?? '.', matrix, base));
  if (typeof step.run === 'string') {
    const shellName =
      step.shell ?? defaults.shell ?? (windows ? 'pwsh' : 'bash');
    if (shellName !== 'bash' && shellName !== 'sh') return new Set();
    // GitHub runs a step's text with `bash -eo pipefail`.
    return runScriptText(
      interpolate(step.run, matrix, base),
      shell({
        cwd: at(step['working-directory'] ?? defaults['working-directory']),
        env: {},
      }),
      stepEnv,
      [],
      { errexit: true, pipefail: true },
    );
  }
  const name = String(step.uses ?? '')
    .split('@')[0]
    .toLowerCase();
  const action = scriptActions[name];
  if (!action) return new Set();
  const inputs = step.with ?? {};
  let proven = new Set();
  for (const input of action.inputs) {
    if (typeof inputs[input] !== 'string') continue;
    const lines = interpolate(inputs[input], matrix, base)
      .split(/\r\n|\n|\r/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'));
    for (const line of lines)
      proven = union(
        proven,
        runScriptText(
          line,
          shell({ cwd: at(inputs[action.cwd]), env: {} }),
          stepEnv,
          [],
        ),
      );
  }
  return proven;
}

/**
 * Every file a pull-request job runs, mapped to its runs as
 * `{ workflow, job, when }`. `when` says why that run does not prove the
 * file on every pull request: a path filter, a condition (such as a job
 * gated on another job's output), or `continue-on-error`. A run without
 * `when` is a blocking job that runs on every pull request.
 */
export function pullRequestRuns(base = root) {
  checkout = base;
  try {
    return collect(base);
  } finally {
    checkout = root;
  }
}

/** The runs that prove a file: blocking, on every pull request. */
export function blockingRuns(base = root) {
  const runs = new Map();
  for (const [file, entries] of pullRequestRuns(base)) {
    const proving = entries.filter((r) => !r.when);
    if (proving.length) runs.set(file, proving);
  }
  return runs;
}

/** Why a job, or a job it needs, may not run on a pull request. */
function jobCondition(jobs, jobId, matrix, seen = new Set()) {
  const job = jobs[jobId];
  if (!job || seen.has(jobId)) return 'needs a job that is not defined';
  seen.add(jobId);
  if (job.if !== undefined && evaluate(job.if, matrix) !== true)
    return `only when ${String(job.if).trim()}`;
  // A job is skipped when a job it needs is skipped.
  for (const need of job.needs === undefined ? [] : asList(job.needs)) {
    const why = jobCondition(jobs, need, {}, seen);
    if (why) return `after ${need}, which runs ${why}`;
  }
  return undefined;
}

function collect(base) {
  const runs = new Map();
  const record = (file, entry) => {
    const entries = runs.get(file) ?? [];
    const same = entries.find(
      (r) => r.workflow === entry.workflow && r.job === entry.job,
    );
    if (!same) entries.push(entry);
    // One proving run of the job is enough.
    else if (same.when && !entry.when) delete same.when;
    runs.set(file, entries);
  };
  const directory = path.join(base, '.github/workflows');
  const files = existsSync(directory)
    ? readdirSync(directory)
        .filter((f) => /\.ya?ml$/.test(f))
        .sort()
    : [];
  for (const workflowFile of files) {
    const workflow = parseYaml(
      readFileSync(path.join(directory, workflowFile), 'utf8'),
    );
    const trigger = pullRequestTrigger(workflow?.on);
    if (!trigger) continue;
    const filtered = triggerCondition(trigger, workflowFile);
    const jobs = workflow.jobs ?? {};
    for (const [jobId, job] of Object.entries(jobs)) {
      if (job.uses) continue;
      for (const matrix of combinations(job.strategy?.matrix) ?? []) {
        const mayFail =
          evaluate(job['continue-on-error'] ?? false, matrix) !== false;
        const jobWhen =
          filtered ??
          jobCondition(jobs, jobId, matrix) ??
          (mayFail ? 'in a job that may fail (continue-on-error)' : undefined);
        const context = {
          base,
          matrix,
          windows: /windows/i.test(interpolate(job['runs-on'] ?? '', matrix)),
          defaults: { ...workflow.defaults?.run, ...job.defaults?.run },
          env: {
            CI: 'true',
            GITHUB_ACTIONS: 'true',
            GITHUB_WORKSPACE: base,
            ...stringValues(workflow.env, matrix, base),
            ...stringValues(job.env, matrix, base),
          },
        };
        for (const step of job.steps ?? []) {
          const stepWhen =
            step.if !== undefined && evaluate(step.if, matrix) !== true
              ? `in a step that runs only when ${String(step.if).trim()}`
              : evaluate(step['continue-on-error'] ?? false, matrix) !== false
                ? 'in a step that may fail (continue-on-error)'
                : undefined;
          const when = jobWhen ?? stepWhen;
          for (const file of stepRuns(step, context))
            record(file, {
              workflow: workflowFile,
              job: jobId,
              ...(when ? { when } : {}),
            });
        }
      }
    }
  }
  return runs;
}

function stringValues(object, matrix, workspace) {
  const out = {};
  for (const [k, v] of Object.entries(object ?? {}))
    out[k] = interpolate(String(v), matrix, workspace);
  return out;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  const runs = pullRequestRuns();
  const wanted = process.argv.slice(2);
  for (const file of wanted.length ? wanted : [...runs.keys()].sort()) {
    const jobs = runs.get(file) ?? [];
    const named = jobs.map(
      (j) => `${j.workflow}: ${j.job}${j.when ? ` (${j.when})` : ''}`,
    );
    console.log(
      `${file}: ${named.length ? named.join(', ') : 'not run by a pull-request job'}`,
    );
  }
}
