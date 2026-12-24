// As the CLI's web template (cli/templates/web/vite.config.mjs) configures an
// app, resolving @solid-multiplatform/platform to its built package.
import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';

export default defineConfig({
  base: './',
  logLevel: 'warn',
  define: { SOLIDTV_DOM_RENDERING: false, __DEV__: false },
  plugins: [
    solid({
      hot: false,
      solid: {
        generate: 'universal',
        moduleName: '@solid-multiplatform/platform',
      },
    }),
  ],
  resolve: {
    dedupe: [
      'solid-js',
      '@solid-multiplatform/platform',
      '@solid-multiplatform/renderer',
    ],
  },
});
