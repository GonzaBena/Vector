/** Where an asset lives inside a `.vct` zip: exactly one file directly under `assets/`. */
const ASSET_PATH = /^assets\/[^/]+$/;

/** The rule `writeVct`/`readVct` enforce on `asset.path`; shared so commands can't create an unsaveable document. */
export function isValidAssetPath(path: string): boolean {
  return ASSET_PATH.test(path);
}
