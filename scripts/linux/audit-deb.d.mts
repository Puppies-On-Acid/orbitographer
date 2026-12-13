// Types for tests importing the Linux Debian package auditor (plain ESM script).
export interface LinuxIdentity { identifier: string; productName: string; binary: string; package: string }
export interface TarEntry { type: string; perms: string; owner: string; group: string; size: number; name: string }
export interface ParsedDebianVersion {
  kind: 'release' | 'tester'; base: string; major: number; minor: number; patch: number; testNumber: number | null;
}
export const LINUX_IDENTITY: LinuxIdentity;
export const MAX_GLIBC: readonly [number, number];
export const REQUIRED_DEPENDS: readonly string[];
export const ALLOWED_CONTROL_MEMBERS: readonly string[];
export const TAURI_DEFAULT_DEPENDS: readonly string[];
export const FORBIDDEN_TEXT: readonly string[];
export const ICONS: Readonly<Record<string, string>>;
export const ICON_SIZES: readonly string[];
export const DEBIAN_RELEASE_VERSION: RegExp;
export const DEBIAN_TESTER_VERSION: RegExp;
export function validateDebianVersion(version: string): ParsedDebianVersion;
export function compareDebianVersions(a: string, b: string): -1 | 0 | 1;
export function maintainerHasEmail(value?: string): boolean;
export function expectedFiles(id?: LinuxIdentity): string[];
export function expectedDirectories(id?: LinuxIdentity): string[];
export function parseControl(text: string): Record<string, string>;
export function dependsNames(value?: string): string[][];
export function checkControl(
  fields: Record<string, string>,
  expectVersion: string,
  id?: LinuxIdentity,
  options?: { allowLifecycleVersion?: boolean; requireMaintainerEmail?: boolean }
): string[];
export function checkDesktopEntry(text: string, id?: LinuxIdentity): Record<string, string>;
export function undeclaredDepends(declared?: string, shlibs?: string): string[];
export function unexpectedDepends(declared?: string, shlibs?: string): string[];
export function checkForbiddenText(name: string, bytes: Buffer, extra?: string[]): void;
export function maxGlibc(versionInfo: string): [number, number, number] | null;
export function parseTarListing(text: string): TarEntry[];
export function checkDataEntries(entries: TarEntry[], id?: LinuxIdentity): string[];
export function checkNotices(text: string): void;
export function auditDeb(options: {
  deb: string; targetDir: string; noticesDir: string; expectVersion: string; work: string;
  distDir?: string; forbidText?: string[]; id?: LinuxIdentity;
  requirePrivateChecks?: boolean; requireDistributable?: boolean; allowLifecycleVersion?: boolean;
}): Promise<Record<string, unknown>>;
