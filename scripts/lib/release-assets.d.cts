export interface ReleaseAsset {
  name: string
  filePath: string
  size: number
}

export interface AssetCheckResult {
  ok: boolean
  missing: string[]
  mismatched: string[]
}

export declare const ASSET_SUFFIXES: string[]
export declare const REQUIRED_INSTALLER_SUFFIXES: string[]
export declare function isAssetFile(name: string): boolean
export declare function isInstallerFile(name: string): boolean
export declare function collectAssets(dir: string): ReleaseAsset[]
export declare function checkAssetsReady(names: string[], version: string): AssetCheckResult
export declare function extractChangelogSection(changelog: string, version: string): string
export declare function buildReleaseNotes(args: {
  tag: string
  version: string
  assetNames: string[]
  changelog: string
  builtAt?: string
}): string
export declare function parseRepoFromRemote(url: string | null | undefined): string | null
