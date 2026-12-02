import { defineConfig } from 'tsup'

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    browser: 'src/browser.ts',
    remoteError: 'src/remoteError.ts',
    requestLifecycle: 'src/requestLifecycle.ts',
    sensor: 'src/sensor.ts',
    transport: 'src/transport.ts',
  },
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  minify: false,
  target: 'es2022',
  treeshake: true,
  // Keep each public entry self-contained. Shared chunks are marked
  // sideEffects:false and cause noisy ignored-bare-import warnings in consumers.
  splitting: false,
})
