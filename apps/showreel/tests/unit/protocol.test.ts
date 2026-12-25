/** The outbound line protocol (design 7.2). */
import * as v from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createProtocol,
  LINE_LIMIT,
  readLines,
} from '../../src/automation/protocol';

function capture(run?: string) {
  const lines: string[] = [];
  const protocol = createProtocol({ run, write: (line) => lines.push(line) });
  return { lines, protocol };
}

const here = dirname(fileURLToPath(import.meta.url));

const body = (line: string) => JSON.parse(line.slice(line.indexOf(' ') + 1));

v.test(
  'a result of 2,000 characters goes as three parts that join back exactly',
  () => {
    const { lines, protocol } = capture('r1');
    const data = 'abcdefghij'.repeat(200);
    protocol.result('cmd:1', true, data);

    v.expect(lines).toHaveLength(3);
    v.expect(
      lines.every((line) => line.startsWith('APP_PART {"id":"r1.1",')),
    ).toBe(true);
    // Under iOS os_log's 1,024 bytes for a public string, a character a byte.
    for (const line of lines) {
      v.expect(line.length).toBeLessThanOrEqual(LINE_LIMIT + 40);
      v.expect(/^[\x20-\x7e]*$/.test(line)).toBe(true);
    }
    const whole = readLines(lines);
    v.expect(whole).toHaveLength(1);
    v.expect(whole[0]!.startsWith('APP_RESULT ')).toBe(true);
    v.expect(body(whole[0]!)).toEqual({
      v: 1,
      run: 'r1',
      seq: 1,
      step: 'cmd:1',
      ok: true,
      data,
    });
  },
);

v.test('parts join whatever order they arrive in', () => {
  const { lines, protocol } = capture();
  protocol.event('big', { text: 'x'.repeat(1700) });
  v.expect(lines).toHaveLength(3);
  const joined = readLines([lines[2]!, 'noise', lines[0]!, lines[1]!]);
  v.expect(body(joined[0]!).text).toBe('x'.repeat(1700));
});

v.test('non-ASCII characters are escaped, and read back unchanged', () => {
  const { lines, protocol } = capture('r2');
  const text = 'Caf\u00e9 \u201cquoted\u201d \u2014 \u{1f3ac}';
  protocol.event('route', { title: text });
  v.expect(lines).toHaveLength(1);
  v.expect(/^[\x20-\x7e]*$/.test(lines[0]!)).toBe(true);
  v.expect(lines[0]).toContain('Caf\\u00e9');
  v.expect(lines[0]).toContain('\\ud83c\\udfac');
  v.expect(body(lines[0]!).title).toBe(text);
});

v.test('every line carries the next sequence number', () => {
  const { lines, protocol } = capture('r3');
  protocol.event('ready');
  protocol.result('cmd:1', false, undefined, 'unknown route');
  protocol.shot('smoke-home');
  protocol.result('cmd:2', true, 'y'.repeat(1000));
  protocol.done('smoke', false, ['home']);

  const read = readLines(lines);
  v.expect(read.map((line) => line.slice(0, line.indexOf(' ')))).toEqual([
    'APP_EVENT',
    'APP_RESULT',
    'APP_SHOT',
    'APP_RESULT',
    'APP_DONE',
  ]);
  v.expect(read.map((line) => body(line).seq)).toEqual([1, 2, 3, 4, 5]);
  v.expect(body(read[1]!)).toEqual({
    v: 1,
    run: 'r3',
    seq: 2,
    step: 'cmd:1',
    ok: false,
    reason: 'unknown route',
  });
  v.expect(body(read[4]!)).toMatchObject({
    tour: 'smoke',
    ok: false,
    failed: ['home'],
  });
});

/**
 * Production builds strip `console.*` calls (Terser's `drop_console` in the
 * NativeScript targets' webpack, esbuild's `drop: ['console']` in `rk build`
 * on Roku): the protocol must still print once minified that way, or a
 * device driver reads nothing from Android, iOS and Roku builds.
 */
v.test(
  'the protocol still prints after a minifier drops console calls',
  async () => {
    const platform = createRequire(
      resolve(here, '../../../../packages/platform/package.json'),
    );
    const { minify } = platform('terser') as typeof import('terser');
    // The module as a minified function body that returns its exports.
    const shipped = async (source: string, names: string[]) => {
      const body =
        stripTypeScriptTypes(source).replace(/^export /gm, '') +
        '\nreturn { ' +
        names.join(', ') +
        ' };';
      const { code } = await minify(body, {
        parse: { bare_returns: true },
        compress: { drop_console: true },
      });
      return new Function(code!)() as {
        createProtocol?: typeof createProtocol;
        plain?: (line: string) => void;
      };
    };
    const printed: unknown[] = [];
    const spy = v.vi
      .spyOn(console, 'log')
      .mockImplementation((line: unknown) => void printed.push(line));
    try {
      const built = await shipped(
        readFileSync(resolve(here, '../../src/automation/protocol.ts'), 'utf8'),
        ['createProtocol'],
      );
      built.createProtocol!({ run: 'min' }).event('ready');
      v.expect(printed).toEqual([
        'APP_EVENT {"v":1,"run":"min","seq":1,"type":"ready"}',
      ]);
      // The control: a plain console call is gone from the same build.
      const plain = await shipped(
        'export const plain = (line) => console.log(line);',
        ['plain'],
      );
      plain.plain!('dropped');
      v.expect(printed).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  },
);
