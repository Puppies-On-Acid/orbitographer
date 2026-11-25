export interface PublicAssetAuditResult {
  readonly phase: 'source' | 'dist';
  readonly derivedMaps: number;
  readonly detailTiles: number;
  readonly manifests: number;
  readonly nebulaRows: number;
  readonly trackedSourceFiles?: number;
  readonly outputFiles?: number;
}

/** Pure audit of an already-staged public checkout or its Vite dist output. */
export function auditPublicAssets(root: string, phase: string): PublicAssetAuditResult;
