/**
 * The outbound line protocol (design 7.2): one line per message on the
 * console of every target (web console, desktop stdout, Android logcat, iOS
 * os_log, the Roku console), for the lab tool and CI to read.
 *
 *   APP_EVENT  {"v":1,"run":"r1","seq":3,"type":"ready", ...}
 *   APP_RESULT {"v":1,"run":"r1","seq":9,"step":"cmd:7","ok":true,"data":{...}}
 *   APP_SHOT   {"v":1,"run":"r1","seq":10,"name":"smoke-home"}
 *   APP_DONE   {"v":1,"run":"r1","seq":40,"tour":"smoke","ok":false,"failed":[...],"pending":[...]}
 *   APP_PART   {"id":"r1.9","i":1,"n":3} <chunk>
 *
 * Lines are ASCII: every non-ASCII character of the JSON is escaped as
 * \uXXXX, so a character is a byte. A line longer than `LINE_LIMIT` is sent
 * as APP_PART lines of at most that many characters of the original line
 * each, under iOS os_log's 1,024-byte limit for a public string; a reader
 * joins the parts of one id in order.
 */
export const LINE_LIMIT = 800;

export type LineKind = 'APP_EVENT' | 'APP_RESULT' | 'APP_SHOT' | 'APP_DONE';

/** JSON with every character outside printable ASCII escaped. */
export function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(
    /[\u007f-\uffff]/g,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  );
}

/**
 * The console line every message goes out as. Production builds strip
 * `console.*` calls: NativeScript's webpack (Android, Android TV, iOS, tvOS)
 * with Terser's `drop_console`, and `rk build` on Roku with esbuild's
 * `drop: ['console']`; both match a call on the global `console` itself.
 * The protocol is an output a launch asks for (`automation`, `tour`,
 * `probe`), not debug logging, so it reaches the console through
 * `globalThis` and stays in every build (tests/unit/protocol.test.ts runs
 * it through Terser to hold that).
 */
export const consoleLine = (line: string): void => globalThis.console.log(line);

export interface Protocol {
  readonly run: string | undefined;
  event(type: string, fields?: Record<string, unknown>): void;
  result(step: string, ok: boolean, data?: unknown, reason?: string): void;
  shot(name: string): void;
  /** The end of a tour: the steps that failed, and those of pending routes. */
  done(
    tour: string,
    ok: boolean,
    failed: readonly string[],
    pending?: readonly string[],
  ): void;
}

export function createProtocol(
  options: {
    run?: string;
    /** Where lines go; the console by default. */
    write?: (line: string) => void;
  } = {},
): Protocol {
  const write = options.write ?? consoleLine;
  const run = options.run;
  let seq = 0;
  const send = (kind: LineKind, fields: Record<string, unknown>) => {
    const n = ++seq;
    const line =
      kind + ' ' + asciiJson({ v: 1, ...(run && { run }), seq: n, ...fields });
    if (line.length <= LINE_LIMIT) {
      write(line);
      return;
    }
    const id = (run ?? 'run') + '.' + n;
    const parts = Math.ceil(line.length / LINE_LIMIT);
    for (let i = 0; i < parts; i++)
      write(
        'APP_PART ' +
          asciiJson({ id, i: i + 1, n: parts }) +
          ' ' +
          line.slice(i * LINE_LIMIT, (i + 1) * LINE_LIMIT),
      );
  };
  return {
    run,
    event: (type, fields = {}) => send('APP_EVENT', { type, ...fields }),
    result: (step, ok, data, reason) =>
      send('APP_RESULT', {
        step,
        ok,
        ...(reason !== undefined && { reason }),
        ...(data !== undefined && { data }),
      }),
    shot: (name) => send('APP_SHOT', { name }),
    done: (tour, ok, failed, pending = []) =>
      send('APP_DONE', { tour, ok, failed, pending }),
  };
}

/**
 * What a reader does: whole lines as they were sent, parts joined by id.
 * Lines that are not the protocol's are skipped.
 */
export function readLines(lines: readonly string[]): string[] {
  const out: string[] = [];
  const pending = new Map<string, string[]>();
  for (const line of lines) {
    if (line.startsWith('APP_PART ')) {
      const rest = line.slice('APP_PART '.length);
      const end = rest.indexOf('} ');
      const head = JSON.parse(rest.slice(0, end + 1)) as {
        id: string;
        i: number;
        n: number;
      };
      const parts = pending.get(head.id) ?? new Array<string>(head.n);
      parts[head.i - 1] = rest.slice(end + 2);
      pending.set(head.id, parts);
      if (parts.filter((part) => part !== undefined).length === head.n) {
        out.push(parts.join(''));
        pending.delete(head.id);
      }
    } else if (/^APP_(EVENT|RESULT|SHOT|DONE) /.test(line)) out.push(line);
  }
  return out;
}
