// Types for tests importing the cross-platform path-casing gate (plain ESM script).
export function auditTrackedPaths(rootDir: string, paths: readonly string[]): string[];
export function auditPathCasing(
  rootDir: string,
  options?: { trackedPaths?: readonly string[]; allowFilesystemFallback?: boolean }
): {
  ok: boolean;
  problems: string[];
  stats: {
    trackedPaths: number;
    trackedSource: 'explicit' | 'git' | 'git-error' | 'fs';
    jsTsFiles: number;
    refsChecked: number;
  };
};
