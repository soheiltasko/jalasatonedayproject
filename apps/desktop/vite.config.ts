import { defineConfig } from 'vite';

// The desktop webview is static: Tauri serves `dist-ui`, and the Rust core owns all
// disk and network access (no dev-time proxy to the API — Section 13 keeps the
// webview without general-purpose power).
export default defineConfig({
  root: 'ui',
  base: './',
  publicDir: false,
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: '127.0.0.1',
  },
  build: {
    outDir: '../dist-ui',
    emptyOutDir: true,
    target: 'es2022',
    assetsInlineLimit: 0,
  },
});
