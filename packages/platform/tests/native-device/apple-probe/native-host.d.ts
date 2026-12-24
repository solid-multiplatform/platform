// hosts/nativescript/host.mjs carries no typings; the probes use this much.
declare module '@solid-multiplatform/platform/nativescript/host' {
  import type { HostDefinition } from '@solid-multiplatform/platform/host';
  export function nativeHost(options: {
    form: 'phone' | 'tv' | 'ios' | 'tvOS';
    host?: object;
  }): HostDefinition;
}
