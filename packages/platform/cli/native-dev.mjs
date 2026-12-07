import { spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { stageSources } from './variants.mjs';

// NativeScript watches the staged project. Mirror edits to selected variants,
// including renames and removals, before its webpack watcher rebuilds.
export async function nativeDev(root, target, device, staged) {
  const dir = path.join(root, 'targets', target);
  const source = path.join(root, 'src');
  const dest = path.join(dir, 'work/src');
  const ns = createRequire(path.join(dir, 'package.json')).resolve(
    'nativescript/bin/tns',
  );
  let files = staged;
  let timer;
  const watcher = watch(source, { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        files = stageSources(source, dest, target, files);
      } catch (error) {
        console.error(error.message);
      }
    }, 60);
  });
  try {
    files = stageSources(source, dest, target, files);
  } catch (error) {
    watcher.close();
    throw error;
  }
  const selection = device
    ? ['--device', device]
    : target === 'ios'
      ? ['--emulator']
      : [];
  const child = spawn(
    process.execPath,
    [ns, 'run', target, '--no-hmr', ...selection],
    { cwd: dir, stdio: 'inherit' },
  );
  let interrupted = false;
  const stop = () => {
    interrupted = true;
    child.kill('SIGTERM');
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => {
        if (interrupted || code === 0) resolve();
        else reject(new Error(`NativeScript dev stopped (${signal ?? code})`));
      });
      watcher.once('error', (error) => {
        child.kill('SIGTERM');
        reject(error);
      });
    });
  } finally {
    clearTimeout(timer);
    watcher.close();
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}
