// Contract test: every motion timing in packages/platform/src comes from the
// tokens (src/core/motion/tokens.ts). A duration, a delay, an easing name, a
// cubic-bezier or a spring written anywhere else is a second vocabulary.
//
// The allowlist names, per file, the unit that removes its literals, or why
// they are not motion. It may only shrink: an entry whose file no longer has
// a literal fails, so it is deleted when its unit lands. New code (a new
// primitive, a new host) reads `motion()`.
import * as v from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = resolve(dirname(fileURLToPath(import.meta.url)), '../src');

const ALLOWED: Record<string, string> = {
  'core/motionDefaults.ts': 'motion-u03 deletes motionDefaults()',
  'core/sceneTransition.ts': 'motion-u03 replaces it with pose/presence',
  'primitives/FadeInOut.tsx': 'motion-u03 deletes FadeInOut',
  'primitives/LayoutTransition.tsx': 'motion-u03 moves it onto emphasized',
  'primitives/Sheet.tsx': 'motion-u05 gives Sheet the overlay tokens',
  'primitives/utils/touchScroll.ts':
    'scroll track: the touch reveal glide reads motion().scroll when the scroll driver is rebuilt (scroll-u04)',
  'hosts/web-services/viewport.ts':
    "not a framework timing: the system keyboard's own animation, as the host reports it",
  'hosts/nativescript/KeyBridge.ts': 'not motion: the key auto-repeat delay',
  'sdk/network.ts': 'not motion: the longest delay setTimeout takes',
  'primitives/Toast.tsx': 'not motion: how long a toast stays',
  'primitives/Tooltip.tsx':
    'not motion: the hover delay before a tooltip shows',
  'sdk/scroll.ts':
    'not motion: how long a touch on scroll content waits before it shows as pressed (UIScrollView delaysContentTouches)',
};

/** A timing written as a literal. */
const LITERALS = [
  // A non-zero duration or delay: a key, a default parameter, a constant.
  /\w*(?:duration|delay)\w*\s*(?:[:=]|\?\?)\s*[1-9]/i,
  // A spring's physics or Apple form.
  /\b(?:stiffness|damping|response|dampingFraction|bounce)\s*:\s*-?\.?\d/,
  /cubic-bezier\(/,
  // An easing name in quotes.
  /['"`](?:linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end|ease-(?:in|out|in-out)-[a-z]+)['"`]/,
];

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

/** `file:line` of every literal, by file relative to src. */
function scan(): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const path of sources(src)) {
    const file = relative(src, path).split('\\').join('/');
    if (file === 'core/motion/tokens.ts') continue;
    readFileSync(path, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        const code = line.trim();
        if (/^(?:\/\/|\*|\/\*)/.test(code)) return;
        if (!LITERALS.some((literal) => literal.test(code))) return;
        const list = found.get(file) ?? [];
        list.push(`${file}:${i + 1}: ${code}`);
        found.set(file, list);
      });
  }
  return found;
}

v.describe('motion timings come from the tokens', () => {
  const found = scan();

  v.it('no file outside the allowlist writes a timing literal', () => {
    const offenders = [...found]
      .filter(([file]) => !(file in ALLOWED))
      .flatMap(([, lines]) => lines);
    v.expect(offenders).toEqual([]);
  });

  v.it('the allowlist only shrinks: every entry still has literals', () => {
    const stale = Object.keys(ALLOWED).filter((file) => !found.has(file));
    v.expect(stale).toEqual([]);
  });

  v.it('the scan sees a literal where there is one', () => {
    const line = "  scroll: { duration: 250, easing: 'ease-out-cubic' },";
    v.expect(LITERALS.some((literal) => literal.test(line))).toBe(true);
    v.expect(
      LITERALS.some((literal) =>
        literal.test('const KEYBOARD_DURATION = 285;'),
      ),
    ).toBe(true);
    v.expect(
      LITERALS.some((literal) =>
        literal.test('spring: { stiffness: 260, damping: 34 }'),
      ),
    ).toBe(true);
    v.expect(
      LITERALS.some((literal) => literal.test('function to(v, duration = 0)')),
    ).toBe(false);
  });
});
