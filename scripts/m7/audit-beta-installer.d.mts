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
export function auditBetaInstaller(options: {
  installer: string; targetDir: string; work: string; notices: string;
}): Readonly<Record<string, unknown>>;
