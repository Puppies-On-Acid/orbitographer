import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// M3 P9 Phase C2: planetary-nebula interiors are the production consumer of
// the nebula Web Worker and the single EDAstro catalogue asset, so the C1
// production stub alias was removed (see ADR-0030).
export default defineConfig(() => ({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: '127.0.0.1',
    watch: {
      // Tauri watches the Rust source. Vite must not inspect Cargo's
      // Windows build outputs: the linker can lock .exe/.dll files (EBUSY).
      // Also exclude root-level target/ when using a Cargo workspace.
      // Local review captures/profiles are not source; WebView locks Cookies.
      ignored: ['**/src-tauri/**', '**/target/**', '**/.local/**'],
    },
  },
  envPrefix: ['VITE_', 'TAURI_ENV_*'],
}));
