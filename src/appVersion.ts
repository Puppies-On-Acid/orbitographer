/**
 * The application's canonical version comes from package.json. Tauri reads the
 * same file (tauri.conf.json "version": "../package.json"), and
 * tests/appVersion.test.ts keeps Cargo.toml / Cargo.lock in step with it.
 * Vite inlines only the named field, not the whole manifest.
 */
import { version } from '../package.json';

export const APP_VERSION: string = version;
