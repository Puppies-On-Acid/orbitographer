export interface BetaNsisVerification {
  readonly mode: string;
  readonly version: string | null;
  readonly identity: Readonly<{ product: string; binary: string; identifier: string }>;
  readonly fileCommands: number;
  readonly executionLevel: string;
  readonly uninstaller: Readonly<{
    generatedOnInstall: boolean;
    sectionPresent: boolean;
    removesUninstaller: boolean;
    registryEntry: boolean;
  }>;
}
export function serializeBetaIndexHtml(html: string): string;
export function activeNsisLines(source: string, mode: string): string[];
export function verifyNsis(filename: string, expectedVersion?: string | null): BetaNsisVerification;
export function windowsReleasePathMappings(options: {
  repo: string; targetDir: string; environment?: NodeJS.ProcessEnv;
  userHome?: string; sysroot?: string; realpath?: (file: string) => string;
}): Array<{from: string; to: string}>;
export function inspectReleasePrivacy(bytes: Uint8Array, roots?: string[]): Record<string, number>;
export function auditBetaInstaller(options: {
  installer: string; targetDir: string; work: string; notices: string;
  dist?: string; retainInputs?: string;
}): Readonly<Record<string, unknown>>;
