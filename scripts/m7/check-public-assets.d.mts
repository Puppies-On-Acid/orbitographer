export interface PublicAssetAuditResult {
  readonly phase: 'source' | 'dist';
  readonly derivedMaps: number;
  readonly detailTiles: number;
  readonly manifests: number;
  readonly nebulaRows: number;
  readonly trackedSourceFiles?: number;
  readonly documentationImages?: number;
  readonly outputFiles?: number;
}

/** One owner-approved documentation screenshot: exact public path, byte length and SHA-256. */
export interface DocumentationImagePin {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
}

/** The only documentation screenshots permitted in public source; never application inputs. */
export const DOCUMENTATION_IMAGES: readonly DocumentationImagePin[];

/** The approved documentation screenshot these exact bytes reproduce, or null. */
export function documentationImageFor(bytes: Uint8Array): DocumentationImagePin | null;

/**
 * Public-source path and content rules over an explicit tracked-file list.
 * `images` overrides the frozen screenshot pins for regression tests only.
 */
export function checkTrackedSource(root: string, paths: readonly string[], images?: readonly DocumentationImagePin[]):
  { readonly trackedSourceFiles: number; readonly documentationImages: number };

/** Per-file application-output rules (`relative path -> absolute path`); `images` is test-only. */
export function checkOutputFiles(files: ReadonlyMap<string, string>, images?: readonly DocumentationImagePin[]): number;

/** Repository path of the marker that `git archive` fills in with the commit id. */
export const ARCHIVE_MARKER: string;

/** The source files the public rules apply to; throws for an unrecognised tree. */
export function listSourceFiles(root: string): string[];

/** Pure audit of an already-staged public checkout or its Vite dist output. */
export function auditPublicAssets(root: string, phase: string): PublicAssetAuditResult;
