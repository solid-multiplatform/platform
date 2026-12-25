import { rendererArchive } from './renderer-archive.mjs';
import { packageManager, scaffoldTarget } from './scaffold.mjs';
import path from 'node:path';
import { existsSync } from 'node:fs';
import {
  command,
  copy,
  framework,
  freshDirectory,
  json,
  template,
  validateName,
  write,
  writeJson,
} from './files.mjs';

export function init(destination, selected) {
  const name = validateName(path.basename(destination));
  const meta = json(path.join(framework, 'package.json'));
  if (!existsSync(path.join(framework, 'dist/src/index.js')))
    throw new Error(
      'Build the platform package before running init from a source checkout.',
    );
  freshDirectory(destination, (root) => {
    const vendor = path.join(root, 'vendor');
    // Packed again in a source checkout: a cached archive would put an old
    // renderer beside a freshly packed platform. A packed platform has no
    // workspace renderer and uses its own archive.
    const { file: rendererFile, name: renderer } = rendererArchive({
      refresh: true,
    });
    copy(rendererFile, path.join(vendor, renderer));
    command(
      'npm',
      ['pack', '--ignore-scripts', '--silent', '--pack-destination', vendor],
      framework,
    );
    const archive = `solid-multiplatform-platform-${meta.version}.tgz`;
    write(path.join(root, 'pnpm-workspace.yaml'), "packages:\n  - '.'\n");
    writeJson(path.join(root, 'package.json'), {
      name,
      version: '0.1.0',
      private: true,
      type: 'module',
      packageManager: packageManager(),
      scripts: {
        platform: 'solid-platform',
        check: 'solid-platform check',
        build: 'solid-platform build',
        dev: 'solid-platform dev',
      },
      // Each target project installs these too (scaffold.mjs).
      dependencies: {
        '@solid-multiplatform/platform': 'file:vendor/' + archive,
        '@solid-multiplatform/renderer': 'file:vendor/' + renderer,
        'solid-js': '1.9.17',
        '@solidjs/router': '0.16.1',
      },
      devDependencies: { typescript: '7.0.2' },
    });
    writeJson(path.join(root, 'tsconfig.json'), {
      compilerOptions: {
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'bundler',
        jsx: 'preserve',
        jsxImportSource: '@solid-multiplatform/platform',
        strict: true,
        skipLibCheck: true,
        noEmit: true,
      },
      include: ['src/**/*.ts', 'src/**/*.tsx'],
    });
    writeJson(path.join(root, 'solid-platform.config.json'), {
      id: 'dev.solidapp.a' + name.replaceAll('-', ''),
      name,
      version: '0.1.0',
      targets: selected,
      // Fonts come from assets/fonts unless `app.fonts` lists them.
      app: { designSize: { width: 1920, height: 1080 }, theme: 'dark' },
      deepLinks: { schemes: [], hosts: [] },
      services: [],
      signing: {},
    });
    write(
      path.join(root, 'src/app.tsx'),
      template('app/app.tsx', { APP_NAME: name }),
    );
    // The starter's font: its MSDF atlas, which WebGL draws text from, and
    // the font file itself with its licence, which Canvas 2D draws from.
    copy(
      path.join(framework, 'tests/webgl/fonts'),
      path.join(root, 'assets/fonts'),
    );
    copy(
      path.join(framework, 'cli/templates/roku/fonts'),
      path.join(root, 'assets/fonts'),
    );
    write(
      path.join(root, '.gitignore'),
      [
        'node_modules/',
        'targets/*/work/',
        'targets/*/.solid-build.lock/',
        'targets/*/platforms/',
        'targets/*/hooks/',
        'targets/*/dist/',
        'targets/*/dist-legacy/',
        'targets/*/dist-package/',
        'targets/*/dist-legacy-package/',
        'targets/*/dist-roku/',
        'targets/*/public/fonts/',
        'targets/*/public/icons/',
        '',
      ].join('\n'),
    );
    write(
      path.join(root, 'README.md'),
      `# ${name}\n\nInstall with \`corepack pnpm install\`. Create an extension with \`corepack pnpm platform plugin new my-plugin\`. Build a target with \`corepack pnpm build ${selected[0]}\`. Add one with \`corepack pnpm platform add target <name>\`. App code lives in src, extensions in plugins, and native projects in targets. The CLI regenerates each target's work directory on build.\n\nTargets: ${selected.join(', ')}.\n`,
    );
    for (const target of selected) scaffoldTarget(root, target);
  });
}
