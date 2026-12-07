import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, globSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Use the pinned Chromium build's ANGLE for windowed desktop tests. */
export function angleEnvironment(chromium) {
  assert.ok(
    ['darwin', 'win32'].includes(process.platform),
    'ANGLE CI helper needs macOS or Windows',
  );
  const windows = process.platform === 'win32';
  const suffix = windows ? '.dll' : '.dylib';
  const libraries = windows
    ? path.dirname(chromium)
    : path.dirname(
        globSync(
          path.resolve(
            chromium,
            '../../Frameworks',
            `*.framework/Versions/*/Libraries/libEGL${suffix}`,
          ),
        )[0] ?? '',
      );
  const egl = path.join(libraries, `libEGL${suffix}`);
  const gles = path.join(libraries, `libGLESv2${suffix}`);
  assert.ok(
    existsSync(egl) && existsSync(gles),
    `Chromium ANGLE libraries were not found for ${chromium}`,
  );
  const swiftShader = path.join(libraries, 'vk_swiftshader_icd.json');
  if (windows)
    assert.ok(
      existsSync(swiftShader),
      `Chromium SwiftShader is missing at ${swiftShader}`,
    );

  const env = {
    ...process.env,
    SDL_OPENGL_ES_DRIVER: '1',
    SDL_EGL_LIBRARY: egl,
    ANGLE_DEFAULT_PLATFORM: windows ? 'swiftshader' : 'metal',
  };
  if (windows) {
    // SDL bootstraps WGL before switching to EGL. Its OpenGL library hint
    // applies to both, so a GLES DLL there would fail the WGL bootstrap.
    const libraryHint = Object.keys(env).find(
      (key) => key.toUpperCase() === 'SDL_OPENGL_LIBRARY',
    );
    if (libraryHint) delete env[libraryHint];
    const pathKey =
      Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'Path';
    env[pathKey] = [libraries, env[pathKey]]
      .filter(Boolean)
      .join(path.delimiter);
    env.VK_DRIVER_FILES = swiftShader;
  } else {
    env.SDL_OPENGL_LIBRARY = gles;
  }
  return env;
}

const script = fileURLToPath(import.meta.url);
if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === script) {
  const env = angleEnvironment(process.argv[2]);
  const here = path.dirname(script);
  const runtime =
    process.env.SOLID_DESKTOP_RUNTIME ??
    path.join(
      here,
      '../target/release',
      process.platform === 'win32' ? 'solid-desktop.exe' : 'solid-desktop',
    );
  for (const fixture of ['first-frame.js', 'gl-binding.js']) {
    const run = spawnSync(runtime, [path.join(here, fixture)], {
      env,
      stdio: 'inherit',
      timeout: 30_000,
    });
    if (run.error) throw run.error;
    assert.equal(
      run.status,
      0,
      `${fixture} exited with ${run.status ?? run.signal}`,
    );
  }
}
