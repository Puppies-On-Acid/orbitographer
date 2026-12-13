// Types for tests importing the Linux notices generator (plain ESM script).
export const LINUX_TARGET: string;
export const DEB_PACKAGE: string;
export const PUBLIC_WORDING: readonly (readonly [string, string])[];
export const SYSTEM_LIBRARIES: string;
export function linuxNotices(alphaNotices: string, gplText: string): string;
export function debianCopyright(gplText: string): string;
