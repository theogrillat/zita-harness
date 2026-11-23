import { placeOf, type Placement, type Role, type RoleMap } from "../roles.ts";

/**
 * The role map as the turn-end checks read it. Paths are relative to the map's
 * base. A file that plays no role is skipped by every check that reads roles.
 */
export interface Layout {
  placeOf(path: string): Placement;
  plays(path: string, role: Role): boolean;
  /** Whether the file plays any role: code the architecture names. */
  playsAnyRole(path: string): boolean;
  /** The names of the features among the given files: the files that play the feature role. */
  featureNames(files: readonly string[]): string[];
  /**
   * The feature a file belongs to: the name its `<feature>` pattern captured,
   * when a feature of that name exists. A feature's wire types belong to it too.
   */
  featureOf(path: string, features: readonly string[]): string | null;
}

const layouts = new WeakMap<RoleMap, Layout>();

/**
 * The layout over `map`, one per map. Placements are cached: the checks ask
 * about the same paths many times.
 */
export function layoutOf(map: RoleMap): Layout {
  let layout = layouts.get(map);
  if (layout === undefined) {
    layout = newLayout(map);
    layouts.set(map, layout);
  }
  return layout;
}

function newLayout(map: RoleMap): Layout {
  const cache = new Map<string, Placement>();
  const place = (path: string): Placement => {
    let placement = cache.get(path);
    if (placement === undefined) {
      placement = placeOf(map, path);
      cache.set(path, placement);
    }
    return placement;
  };
  return {
    placeOf: place,
    plays: (path, role) => place(path).roles.has(role),
    playsAnyRole: (path) => place(path).roles.size > 0,
    featureNames: (files) => {
      const names = files.flatMap((path) => {
        const placement = place(path);
        return placement.roles.has("feature") && placement.feature !== null ? [placement.feature] : [];
      });
      return [...new Set(names)].sort();
    },
    featureOf: (path, features) => {
      const feature = place(path).feature;
      return feature !== null && features.includes(feature) ? feature : null;
    },
  };
}
