// Contract test: core talks to the renderer contract, not concrete backends.
//
// Concrete WebGL shader registration lives in src/hosts/webgl-shaders.ts and
// DOM renderer construction lives behind #default-backend. This scan keeps
// runtime WebGL/DOM imports and `isDomRendererActive` branches from returning
// to src/core/.
import * as v from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const core = resolve(dirname(fileURLToPath(import.meta.url)), '../src/core');

const CONCRETE_BACKEND =
  /^\s*(?:import|export)\s+(?!type\b)[^;]*?from\s+['"]@solid-multiplatform\/renderer\/(?:webgl|dom)(?:\/[^'"]*)?['"]/gm;

const files = readdirSync(core).filter((name) => /\.tsx?$/.test(name));

v.describe('src/core backend boundary', () => {
  v.it('no core module has a runtime import from webgl or dom backends', () => {
    const offenders = files.filter((file) => {
      const source = readFileSync(join(core, file), 'utf8');
      CONCRETE_BACKEND.lastIndex = 0;
      return CONCRETE_BACKEND.test(source);
    });
    v.expect(offenders).toEqual([]);
  });

  v.it(
    'elementNode, shaders and focusManager have no isDomRendererActive branch',
    () => {
      for (const file of ['elementNode.ts', 'shaders.ts', 'focusManager.ts']) {
        const source = readFileSync(join(core, file), 'utf8');
        v.expect(source, file).not.toContain('isDomRendererActive');
      }
    },
  );
});
