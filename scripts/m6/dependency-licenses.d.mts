// Types for tests importing the dependency licence inventory (plain ESM script).
export interface SpdxNode { id?: string; and?: SpdxNode[]; or?: SpdxNode[] }
export interface LicensePackage {
  ecosystem: 'npm' | 'cargo'; name: string; version: string; license: string | null;
  runtime: boolean; files: { name: string; text: string }[]; installed: boolean;
  supplemental?: string; eff: { ids: string[]; worst: number } | null;
  findings: { level: 'error' | 'warn' | 'info'; text: string }[];
}
export const DEFAULT_CARGO_TARGET: string;
export function parseSpdx(expression: string): SpdxNode;
export function evaluate(pkg: Omit<LicensePackage, 'eff' | 'findings'>): Pick<LicensePackage, 'eff' | 'findings'>;
export function collectNpm(): Omit<LicensePackage, 'eff' | 'findings'>[];
export function collectCargo(target?: string): Omit<LicensePackage, 'eff' | 'findings'>[];
export function inventory(target?: string): LicensePackage[];
export function noticesText(all: LicensePackage[]): string;
export function inventoryMarkdown(all: LicensePackage[], target?: string): string;
