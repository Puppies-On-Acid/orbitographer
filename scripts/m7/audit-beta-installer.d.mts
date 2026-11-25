export interface BetaNsisVerification {
  readonly mode: string;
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
export function activeNsisLines(source: string, mode: string): string[];
export function verifyNsis(filename: string): BetaNsisVerification;
export function auditBetaInstaller(options: {
  installer: string; targetDir: string; work: string; notices: string;
}): Readonly<Record<string, unknown>>;
