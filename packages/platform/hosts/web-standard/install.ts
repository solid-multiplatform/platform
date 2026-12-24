// Installs the web-standard globals (./index.ts) when it is evaluated. The
// Roku build injects this module (roku/preset.mjs), so it runs before any
// other module of the app, the framework or a library: code everywhere may
// use `URL`, `URLSearchParams`, `AbortController`, `Event` and the rest as on
// the web. package.json lists it under `sideEffects` so no bundler drops it.
import { installWebStandard } from './index.js';

installWebStandard();
