import { buildInfo } from "@/modules/platform/build-info";
import { MARKETPLACE_SINCE } from "@/modules/instance/marketplace-config";
export { marketplaceOrigin, marketplaceConfig, requireMarketplace, DEFAULT_MARKETPLACE_URL, MARKETPLACE_SINCE } from "@/modules/instance/marketplace-config";

// The minVersion a package built here needs: this version, at least the
// first one that imports packages.
export function packageMinVersion(version: string = buildInfo().version, first: string = MARKETPLACE_SINCE) {
  const m = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})/.exec(version || "");
  const own = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  const since = first.split(".").map(Number);
  if (!own) return first;
  for (let i = 0; i < 3; i++) if (own[i] !== since[i]) return own[i] > since[i] ? own.join(".") : first;
  return first;
}
// The first version that knows the package kind "theme" (docs/specs/themes.md).
export const THEME_SINCE = "0.16.0";
// … and the kind "flowlet" (docs/specs/flowlets.md "Marketplace").
export const FLOWLET_SINCE = "0.16.0";
