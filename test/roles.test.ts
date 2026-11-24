import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { isUnread, placeOf, readRoleMap, ROLE_IDS, ROLES, RoleMapSchema, roleMap, unmappedRoles, type RoleMap } from "../src/roles.ts";
import { makeDir, write } from "./helpers.ts";

const fixture = (name: string) => join(import.meta.dirname, "fixtures", name);

/** Reads `text` as a repo's `.zita/roles.json`, which must be valid. */
async function readMap(text: string): Promise<RoleMap> {
  const root = makeDir();
  write(root, ".zita/roles.json", text);
  const map = await readRoleMap(join(root, ".zita"));
  expect(map.problem).toBeNull();
  return map;
}

const mapOf = (projects: unknown) => readMap(JSON.stringify({ projects }));

const rolesOf = (map: RoleMap, file: string) => [...placeOf(map, file).roles];

/**
 * pigen's zones as its `scripts/quality/lib/zones.ts` places a file today
 * (pigen 74056c0): a folder under an app's `src/features/` is a feature,
 * `app/` a registry, `common/` and `packages/` platform, anything else under
 * an app's `src/` core, and the rest outside.
 */
function pigenZone(path: string): { zone: string; feature: string | null } {
  const [, , inSource] = /^apps\/([^/]+)\/src\/(.+)$/.exec(path) ?? [];
  if (inSource !== undefined) {
    const feature = /^features\/([^/]+)\//.exec(inSource)?.[1];
    if (feature !== undefined) return { zone: "feature", feature };
    if (inSource.startsWith("app/")) return { zone: "registry", feature: null };
    if (inSource.startsWith("common/")) return { zone: "platform", feature: null };
    return { zone: "core", feature: null };
  }
  if (path.startsWith("packages/")) return { zone: "platform", feature: null };
  return { zone: "outside", feature: null };
}

describe("the role list", () => {
  test("is zita's fixed list, each role with what it means", () => {
    expect(ROLE_IDS).toEqual(["feature", "registry", "core", "platform", "action", "adapter", "domain", "edge", "wire-types", "ui-kit", "test"]);
    for (const role of ROLE_IDS) expect(ROLES[role], role).toMatch(/^[A-Z].*\.$/);
  });
});

describe("pigen's layout", () => {
  const files = readFileSync(fixture("pigen-files.txt"), "utf8").trim().split("\n");
  const pigen = () =>
    readMap(readFileSync(fixture("pigen/.zita/roles.json"), "utf8"));

  test("gives every file the same zone as pigen's own zones, but the generated and vendored files no check reads", async () => {
    const map = await pigen();
    // A file's zone is the one structural role it plays; with none, it is outside.
    const zones = ["feature", "registry", "platform", "core"] as const;
    const unread = files.filter((file) => isUnread(map, file));
    expect(unread).toEqual([
      "apps/web/src/app/route-tree.gen.ts",
      ...files.filter((file) => file.startsWith("packages/ui/src/components/ui/")),
    ]);
    expect(unread).toHaveLength(9);
    for (const file of unread) expect(placeOf(map, file), file).toEqual({ project: null, roles: new Set(), feature: null });
    for (const file of files.filter((candidate) => !isUnread(map, candidate))) {
      const placement = placeOf(map, file);
      const played = zones.filter((role) => placement.roles.has(role));
      expect(played.length, file).toBeLessThanOrEqual(1);
      const zone = played[0] ?? "outside";
      expect({ zone, feature: zone === "feature" ? placement.feature : null }, file).toEqual(pigenZone(file));
    }
    // Every zone shows up in pigen's files except core, which pigen has none of today.
    const seen = new Set(files.map((file) => pigenZone(file).zone));
    expect([...seen].sort()).toEqual(["feature", "outside", "platform", "registry"]);
  });

  test("a file under an app's src outside its features, registry and common is core", async () => {
    const map = await pigen();
    for (const file of ["apps/server/src/main.ts", "apps/web/src/session/state.ts"]) {
      expect(pigenZone(file).zone).toBe("core");
      expect(rolesOf(map, file), file).toEqual(["core"]);
    }
  });

  test("each file under a feature folder plays the feature role, with the folder's name", async () => {
    const map = await pigen();
    const features = files.filter((file) => /^apps\/[^/]+\/src\/features\/[^/]+\//.test(file));
    expect(features.length).toBeGreaterThan(0);
    for (const file of features) {
      const placement = placeOf(map, file);
      expect(placement.roles.has("feature"), file).toBe(true);
      expect(placement.feature, file).toBe(file.split("/")[4]);
    }
    const names = new Set(files.flatMap((file) => (placeOf(map, file).roles.has("feature") ? [placeOf(map, file).feature] : [])));
    expect([...names].sort()).toEqual(["health", "session", "windows"]);
  });

  test("a file can play several roles: a feature's action, a shared adapter, a feature's domain test", async () => {
    const map = await pigen();
    expect(placeOf(map, "apps/server/src/features/session/actions/start-session.ts")).toEqual({
      project: "server",
      roles: new Set(["feature", "action"]),
      feature: "session",
    });
    expect(rolesOf(map, "apps/server/src/features/session/adapters/folders.ts")).toEqual(["feature", "adapter"]);
    expect(rolesOf(map, "apps/server/src/features/health/routes.ts")).toEqual(["feature", "edge"]);
    expect(rolesOf(map, "apps/server/src/features/health/domain/uptime.test.ts")).toEqual(["feature", "domain", "test"]);
    expect(rolesOf(map, "apps/server/src/common/adapters/login-shell.ts")).toEqual(["platform", "adapter"]);
    expect(rolesOf(map, "apps/web/src/common/adapters/api-client.test.ts")).toEqual(["platform", "adapter", "test"]);
    expect(rolesOf(map, "apps/web/src/app/router.ts")).toEqual(["registry"]);
    expect(rolesOf(map, "packages/ui/src/motion.ts")).toEqual(["platform", "ui-kit"]);
    expect(placeOf(map, "packages/protocol/src/session.ts")).toEqual({
      project: "packages",
      roles: new Set(["platform", "wire-types"]),
      feature: "session",
    });
    expect(rolesOf(map, "packages/catalog/src/catalog.test.ts")).toEqual(["platform", "test"]);
  });

  test("files outside the apps' src and the packages are in no project and play no role", async () => {
    const map = await pigen();
    for (const file of ["README.md", "scripts/quality/lib/zones.ts", "rules/arc-1.yml", "apps/server/package.json", "apps/web/vite.config.ts"]) {
      expect(placeOf(map, file), file).toEqual({ project: null, roles: new Set(), feature: null });
    }
    const placed = files.filter((file) => placeOf(map, file).project !== null);
    expect(placed.every((file) => /^(apps\/[^/]+\/src|packages)\//.test(file))).toBe(true);
    expect(placed.filter((file) => placeOf(map, file).roles.size === 0)).toEqual([]);
  });
});

describe("a Django-shaped backend where each app is a feature, next to a frontend", () => {
  const projects = [
    {
      name: "backend",
      root: "backend",
      roles: {
        feature: { include: ["<feature>/**"], exclude: ["config/**", "common/**", "manage.py"] },
        registry: { include: ["config/urls.py", "config/settings/**"] },
        platform: { include: ["common/**"] },
        action: { include: ["*/services/**"] },
        adapter: { include: ["*/clients/**"] },
        domain: { include: ["*/domain/**"] },
        edge: { include: ["*/views.py", "*/urls.py"], exclude: ["config/**"] },
        "wire-types": { include: ["*/serializers.py"] },
        test: { include: ["*/tests/**", "**/test_*.py"] },
      },
    },
    {
      name: "frontend",
      root: "frontend",
      roles: {
        feature: { include: ["src/features/<feature>/**"] },
        "ui-kit": { include: ["src/ui/**"] },
        test: { include: ["**/*.test.{ts,tsx}"] },
      },
    },
  ];

  test("features at the top of the project resolve, with their names", async () => {
    const map = await mapOf(projects);
    expect(placeOf(map, "backend/billing/models.py")).toEqual({ project: "backend", roles: new Set(["feature"]), feature: "billing" });
    expect(placeOf(map, "backend/billing/services/charge.py")).toEqual({
      project: "backend",
      roles: new Set(["feature", "action"]),
      feature: "billing",
    });
    expect(rolesOf(map, "backend/billing/clients/stripe.py")).toEqual(["feature", "adapter"]);
    expect(rolesOf(map, "backend/accounts/domain/password.py")).toEqual(["feature", "domain"]);
    expect(rolesOf(map, "backend/accounts/views.py")).toEqual(["feature", "edge"]);
    expect(rolesOf(map, "backend/accounts/serializers.py")).toEqual(["feature", "wire-types"]);
    expect(rolesOf(map, "backend/accounts/tests/test_views.py")).toEqual(["feature", "test"]);
    expect(placeOf(map, "backend/config/urls.py")).toEqual({ project: "backend", roles: new Set(["registry"]), feature: null });
    expect(rolesOf(map, "backend/config/settings/base.py")).toEqual(["registry"]);
    expect(rolesOf(map, "backend/manage.py")).toEqual([]);
    expect(rolesOf(map, "backend/common/money.py")).toEqual(["platform"]);
  });

  test("each project has its own map", async () => {
    const map = await mapOf(projects);
    expect(placeOf(map, "frontend/src/features/cart/Cart.tsx")).toEqual({ project: "frontend", roles: new Set(["feature"]), feature: "cart" });
    expect(rolesOf(map, "frontend/src/ui/Button.test.tsx")).toEqual(["ui-kit", "test"]);
    // The backend's patterns do not apply to the frontend.
    expect(rolesOf(map, "frontend/src/services/api.ts")).toEqual([]);
    expect(placeOf(map, "frontend/package.json").project).toBe("frontend");
    expect(placeOf(map, "docs/setup.md").project).toBeNull();
    expect(unmappedRoles(map, ["edge", "ui-kit", "registry"])).toEqual([]);
  });
});

describe("resolution", () => {
  test("the project with the deepest root holds a file", async () => {
    const map = await mapOf([
      { name: "repo", root: ".", roles: { core: { include: ["**"] } } },
      { name: "server", root: "apps/server", roles: { domain: { include: ["src/**"] } } },
    ]);
    expect(placeOf(map, "apps/server/src/a.ts")).toEqual({ project: "server", roles: new Set(["domain"]), feature: null });
    expect(placeOf(map, "apps/server-two/src/a.ts")).toEqual({ project: "repo", roles: new Set(["core"]), feature: null });
  });

  test("patterns match hidden files and braces; exclusions win; paths are normalized and never leave the base", async () => {
    const map = await mapOf([
      { name: "app", root: ".", roles: { domain: { include: ["src/**/*.{ts,tsx}"], exclude: ["src/**/generated/**"] } } },
    ]);
    expect(rolesOf(map, "src/.hidden/a.tsx")).toEqual(["domain"]);
    expect(rolesOf(map, "src/generated/a.ts")).toEqual([]);
    expect(rolesOf(map, String.raw`src\nested\a.ts`)).toEqual(["domain"]);
    expect(rolesOf(map, "src/./x/../a.ts")).toEqual(["domain"]);
    for (const file of ["", "..", "../src/a.ts", "/src/a.ts", "C:src/a.ts"]) expect(rolesOf(map, file), file).toEqual([]);
  });

  test("a capture can sit inside a segment, and after a globstar", async () => {
    const map = await mapOf([
      {
        name: "app",
        root: ".",
        roles: {
          feature: { include: ["**/features/<feature>/**"] },
          "wire-types": { include: ["wire/<feature>.schema.ts"] },
        },
      },
    ]);
    expect(placeOf(map, "features/cart/a.ts").feature).toBe("cart");
    expect(placeOf(map, "a/b/features/cart/c/d.ts").feature).toBe("cart");
    expect(placeOf(map, "wire/cart.schema.ts")).toEqual({ project: "app", roles: new Set(["wire-types"]), feature: "cart" });
    expect(rolesOf(map, "wire/cart.ts")).toEqual([]);
  });

  test("a path no check reads plays no role and sits in no project, whatever the patterns say", async () => {
    const map = await readMap(
      JSON.stringify({
        unread: ["**/*.gen.ts", "src/vendor/**"],
        projects: [{ name: "app", root: ".", roles: { core: { include: ["**"] } } }],
      }),
    );
    expect(map.unread).toEqual(["**/*.gen.ts", "src/vendor/**"]);
    for (const file of ["src/routes.gen.ts", "src/vendor/button.tsx", "src/vendor/deep/a.ts", String.raw`src\vendor\a.ts`]) {
      expect(isUnread(map, file), file).toBe(true);
      expect(placeOf(map, file), file).toEqual({ project: null, roles: new Set(), feature: null });
    }
    expect(isUnread(map, "src/vendored.ts")).toBe(false);
    expect(placeOf(map, "src/vendored.ts")).toEqual({ project: "app", roles: new Set(["core"]), feature: null });
  });

  test("a map with no unread list reads every path", async () => {
    const map = await mapOf([{ name: "app", root: ".", roles: { core: { include: ["**"] } } }]);
    expect(map.unread).toEqual([]);
    expect(isUnread(map, "src/a.gen.ts")).toBe(false);
  });

  test("a role no project maps is unmapped", () => {
    const map = roleMap("/repo", [{ name: "app", root: ".", roles: { domain: { include: ["**"], exclude: [] } } }]);
    expect([...map.mapped]).toEqual(["domain"]);
    expect(unmappedRoles(map, ["domain", "edge"])).toEqual(["edge"]);
  });
});

describe("roles.json", () => {
  test("a missing file maps no role", async () => {
    const root = makeDir();
    const map = await readRoleMap(join(root, ".zita"));
    expect(map.problem).toBe("missing");
    expect(map.mapped.size).toBe(0);
  });

  test("invalid JSON maps no role and says why", async () => {
    const root = makeDir();
    write(root, ".zita/roles.json", "{ nope");
    const map = await readRoleMap(join(root, ".zita"));
    expect(map.problem).toMatch(/^not valid JSON: /);
    expect(map.projects).toEqual([]);
  });

  const project = (overrides: Record<string, unknown>) => ({ projects: [{ name: "app", root: ".", roles: {}, ...overrides }] });
  test.each([
    ["an unknown role", project({ roles: { features: { include: ["**"] } } }), "projects.0.roles"],
    ["an unknown key", { projects: [], version: 1 }, "(root)"],
    ["an empty include", project({ roles: { domain: { include: [] } } }), "projects.0.roles.domain.include"],
    ["an absolute pattern", project({ roles: { domain: { include: ["/src/**"] } } }), "projects.0.roles.domain.include.0"],
    ["a pattern leaving the project", project({ roles: { domain: { include: ["../**"] } } }), "projects.0.roles.domain.include.0"],
    ["unbalanced braces", project({ roles: { domain: { include: ["src/{a"] } } }), "projects.0.roles.domain.include.0"],
    ["two captures", project({ roles: { feature: { include: ["<feature>/<feature>/**"] } } }), "projects.0.roles.feature.include.0"],
    ["a capture next to a wildcard", project({ roles: { feature: { include: ["<feature>*/**"] } } }), "projects.0.roles.feature.include.0"],
    ["an unknown capture", project({ roles: { feature: { include: ["<app>/**"] } } }), "projects.0.roles.feature.include.0"],
    ["a root with a wildcard", project({ root: "apps/*" }), "projects.0.root"],
    ["a root leaving the repo", project({ root: "../other" }), "projects.0.root"],
    ["an unread path leaving the repo", { projects: [], unread: ["../vendor/**"] }, "unread.0"],
    ["an absolute unread path", { projects: [], unread: ["/vendor/**"] }, "unread.0"],
    ["an unread list that is not a list", { projects: [], unread: "vendor/**" }, "unread"],
    [
      "two projects with one name",
      { projects: [{ name: "a", root: "x", roles: {} }, { name: "a", root: "y", roles: {} }] },
      "projects.1.name",
    ],
    [
      "two projects with one root",
      { projects: [{ name: "a", root: "x", roles: {} }, { name: "b", root: "x", roles: {} }] },
      "projects.1.root",
    ],
  ])("rejects %s", (_case, data, path) => {
    const parsed = RoleMapSchema.safeParse(data);
    expect(parsed.success).toBe(false);
    const paths = parsed.error!.issues.map((issue) => (issue.path.length > 0 ? issue.path.join(".") : "(root)"));
    expect(paths.some((found) => found.startsWith(path)), paths.join(", ")).toBe(true);
  });
});
