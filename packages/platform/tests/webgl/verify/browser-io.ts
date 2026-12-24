// The burn-down lists from a browser test: read and written through vitest's
// file commands, whose paths are relative to the project (packages/platform).
import { commands } from 'vitest/browser';
import type { BurnDownIo } from '../../verify/burndown.mjs';

const DIR = 'tests/verify/burndown/';

// A list is read once per test file: the files in a run do not change.
const lists = new Map<string, Promise<string | undefined>>();

export const browserBurnDownIo: BurnDownIo = {
  read(path) {
    let text = lists.get(path);
    if (text === undefined) {
      text = commands.readFile(DIR + path).catch(() => undefined);
      lists.set(path, text);
    }
    return text;
  },
  async write(path, text) {
    await commands.writeFile(DIR + path, text);
  },
};
