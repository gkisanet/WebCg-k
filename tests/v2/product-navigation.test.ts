import { type JobRole, jobRoleSchema } from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import {
  availablePages,
  canOpenPage,
  connectedPageIds,
  defaultPageIds,
  identityColor,
  productHome,
  productRole,
  type WorkspaceMembership,
} from "../../apps/studio/src/connected/shell/navigation";
import {
  loadPersonalPreferences,
  preferenceKeys,
} from "../../apps/studio/src/connected/shell/personal-preferences";
import {
  allowed,
  defaultMenu,
  pageById,
  pages,
  roleHomes,
} from "../../apps/studio/src/shell/navigation-catalog";

const membership = (
  patch: Partial<WorkspaceMembership> = {},
): WorkspaceMembership => ({
  id: "workspace",
  jobRole: "other",
  canManage: false,
  capabilities: ["draft.read"],
  ...patch,
});

class MemoryStorage {
  entries = new Map<string, string>();
  writes: string[] = [];
  getItem(key: string) {
    return this.entries.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.entries.set(key, value);
    this.writes.push(key);
  }
  put(key: string, value: unknown) {
    this.entries.set(key, JSON.stringify(value));
  }
}

const owner = "actor-a",
  workspace = "workspace-a";
const emptyMenu = { favorites: [], hidden: [], order: [] };
const defaultProfile = {
  theme: "light",
  sidebarHidden: false,
};

describe("product navigation separates job presets and current capabilities", () => {
  it.each([
    ["reporter", "editorial"],
    ["producer", "production"],
    ["designer", "design"],
    ["operator", "playout"],
    ["engineer", "technical"],
  ] as const)("maps %s to its reviewed %s home", (job, preset) => {
    expect(productRole(job)).toBe(preset);
    expect(productHome(job)).toEqual(roleHomes[preset]);
  });

  it.each(["other", undefined] as const)(
    "uses a common home and minimal default menu for %s",
    (job) => {
      expect(productRole(job)).toBeNull();
      expect(productHome(job)).toMatchObject({
        primary: "all-pages",
        label: "전체 메뉴 보기",
      });
      expect(defaultPageIds(membership({ jobRole: job }))).toEqual([
        "dashboard",
        "communication",
      ]);
    },
  );

  it("keeps a manager's registered job home and adds only the management entry", () => {
    const designer = membership({ jobRole: "designer", canManage: true });
    const snapshot = structuredClone(designer);
    expect(productHome(designer.jobRole)).toEqual(roleHomes.design);
    expect(productHome(designer.jobRole)).not.toEqual(roleHomes.admin);
    expect(defaultPageIds(designer)).toContain("members");
    expect(defaultPageIds(membership({ jobRole: "designer" }))).not.toContain(
      "members",
    );
    expect(canOpenPage(pageById("members"), designer)).toBe(true);
    expect(canOpenPage(pageById("fonts"), designer)).toBe(false);
    expect(canOpenPage(pageById("images"), designer)).toBe(false);
    expect(designer).toEqual(snapshot);
    expect(designer.capabilities).not.toContain("draft.edit");
    expect(designer.capabilities).not.toContain("playout.edit");
  });

  it("includes cuesheets and playout in designer menus without granting editing or execution capabilities", () => {
    const designer = membership({ jobRole: "designer" });
    const snapshot = structuredClone(designer);
    for (const id of ["cuesheets", "playout"]) {
      const page = pageById(id);
      expect(defaultPageIds(designer)).toContain(id);
      expect(canOpenPage(page, designer)).toBe(true);
      expect(allowed(page, { roles: ["design"] })).toBe(true);
      expect(defaultMenu(page, { roles: ["design"] })).toBe(true);
    }
    expect(designer).toEqual(snapshot);
    expect(designer.capabilities).toEqual(["draft.read"]);
  });

  it("never treats a job or manager flag as a workspace read grant", () => {
    for (const jobRole of jobRoleSchema.options) {
      const person = membership({
        jobRole,
        canManage: true,
        capabilities: ["asset.use"],
      });
      expect(availablePages(person)).toEqual([]);
      expect(defaultPageIds(person)).toEqual([]);
      expect(pages.every((page) => !canOpenPage(page, person))).toBe(true);
    }
    expect(availablePages()).toEqual([]);
    expect(defaultPageIds()).toEqual([]);
  });

  it.each(["images", "fonts"])(
    "%s requires asset.use regardless of job, ownership or direct navigation",
    (id) => {
      const page = pageById(id);
      for (const jobRole of jobRoleSchema.options) {
        expect(
          canOpenPage(page, membership({ jobRole, canManage: true })),
        ).toBe(false);
        expect(
          canOpenPage(
            page,
            membership({ jobRole, capabilities: ["draft.read", "asset.use"] }),
          ),
        ).toBe(true);
      }
    },
  );

  it("permits a read-only direct page outside the job's default sidebar", () => {
    const engineer = membership({ jobRole: "engineer" });
    expect(defaultPageIds(engineer)).not.toContain("graphics");
    expect(canOpenPage(pageById("graphics"), engineer)).toBe(true);
    expect(availablePages(engineer).map((page) => page.id)).toContain(
      "graphics",
    );
    expect(canOpenPage(pageById("cuesheets"), engineer)).toBe(true);
    expect(canOpenPage(pageById("playout"), engineer)).toBe(true);
    expect(engineer.capabilities).toEqual(["draft.read"]);
  });

  it("exposes operational preparation pages by job without connecting controls", () => {
    const engineer = membership({ jobRole: "engineer" });
    const operator = membership({ jobRole: "operator" });
    const designer = membership({ jobRole: "designer", canManage: true });
    expect(canOpenPage(pageById("devices"), engineer)).toBe(true);
    expect(canOpenPage(pageById("devices"), operator)).toBe(true);
    expect(canOpenPage(pageById("devices"), designer)).toBe(false);
    expect(canOpenPage(pageById("diagnostics"), engineer)).toBe(true);
    expect(canOpenPage(pageById("diagnostics"), operator)).toBe(false);
    expect(defaultPageIds(engineer)).toContain("devices");
    expect(connectedPageIds.has("devices")).toBe(true);
    expect(connectedPageIds.has("diagnostics")).toBe(false);
    expect(engineer.capabilities).toEqual(["draft.read"]);
    expect(operator.capabilities).toEqual(["draft.read"]);
  });

  it("allows manager API keys without changing job sidebar presets", () => {
    for (const jobRole of [
      "reporter",
      "producer",
      "designer",
      "other",
    ] satisfies JobRole[]) {
      const person = membership({ jobRole, canManage: true });
      expect(canOpenPage(pageById("api-keys"), person)).toBe(true);
      expect(
        canOpenPage(
          pageById("api-keys"),
          membership({ jobRole, canManage: false }),
        ),
      ).toBe(false);
      expect(defaultPageIds(person)).not.toContain("api-keys");
      expect(defaultPageIds(person)).toContain("members");
    }
  });
});

describe("identity color follows the job role", () => {
  it("gives every job role one distinct, fixed color", () => {
    const colors = jobRoleSchema.options.map((role) => identityColor(role));
    expect(new Set(colors).size).toBe(jobRoleSchema.options.length);
    for (const color of colors) expect(color).toMatch(/^oklch\(/);
    expect(identityColor(undefined)).toBe(identityColor("other"));
  });

  it("ignores a color saved by the removed personal picker", () => {
    const store = new MemoryStorage();
    const keys = preferenceKeys(owner, workspace);
    store.put(keys.profile, {
      theme: "dark",
      color: "#925b50",
      sidebarHidden: false,
    });
    expect(loadPersonalPreferences(store, owner, workspace).profile).toEqual({
      theme: "dark",
      sidebarHidden: false,
    });
  });
});

describe("personal preference migration and identity isolation", () => {
  it("adopts the old workspace theme and sidebar without changing the legacy record", () => {
    const store = new MemoryStorage();
    const keys = preferenceKeys(owner, workspace);
    store.put(keys.legacy, { theme: "dark", sidebarHidden: true });
    const before = new Map(store.entries);
    expect(loadPersonalPreferences(store, owner, workspace)).toEqual({
      profile: { theme: "dark", sidebarHidden: true },
      menu: emptyMenu,
    });
    expect(store.entries).toEqual(before);
    expect(store.writes).toEqual([]);
  });

  it("uses an existing account profile instead of another workspace's legacy values", () => {
    const store = new MemoryStorage();
    const a = preferenceKeys(owner, workspace);
    const b = preferenceKeys(owner, "workspace-b");
    expect(a.profile).toBe(b.profile);
    expect(a.menu).not.toBe(b.menu);
    store.put(a.profile, {
      theme: "light",
      color: "#6552a0",
      sidebarHidden: false,
    });
    store.put(a.legacy, { theme: "dark", sidebarHidden: true });
    store.put(b.legacy, { theme: "dark", sidebarHidden: true });
    expect(loadPersonalPreferences(store, owner, workspace).profile).toEqual({
      theme: "light",
      sidebarHidden: false,
    });
    expect(
      loadPersonalPreferences(store, owner, "workspace-b").profile,
    ).toEqual({
      theme: "light",
      sidebarHidden: false,
    });
  });

  it("shares profile by account while isolating menu by account and workspace", () => {
    const store = new MemoryStorage();
    const a = preferenceKeys(owner, workspace);
    const b = preferenceKeys(owner, "workspace-b");
    const other = preferenceKeys("actor-b", workspace);
    store.put(a.profile, {
      theme: "dark",
      color: "#2b6391",
      sidebarHidden: true,
    });
    store.put(other.profile, {
      theme: "light",
      color: "#925b50",
      sidebarHidden: false,
    });
    store.put(a.menu, {
      favorites: ["cuesheets"],
      hidden: ["playout"],
      order: ["playout", "cuesheets"],
    });
    store.put(b.menu, {
      favorites: ["graphics"],
      hidden: ["html"],
      order: ["html", "graphics"],
    });
    store.put(other.menu, {
      favorites: ["fonts"],
      hidden: ["graphics"],
      order: ["fonts"],
    });
    const first = loadPersonalPreferences(store, owner, workspace);
    const switched = loadPersonalPreferences(store, owner, "workspace-b");
    const changedAccount = loadPersonalPreferences(store, "actor-b", workspace);
    expect(switched.profile).toEqual(first.profile);
    expect(first.menu.favorites).toEqual(["cuesheets"]);
    expect(switched.menu.favorites).toEqual(["graphics"]);
    expect(changedAccount.profile).toEqual({
      theme: "light",
      sidebarHidden: false,
    });
    expect(changedAccount.menu.favorites).toEqual(["fonts"]);
    expect(loadPersonalPreferences(store, "actor-c", workspace)).toEqual({
      profile: defaultProfile,
      menu: emptyMenu,
    });
  });

  it("encodes identities without separator collisions", () => {
    const first = preferenceKeys("a:b", "c");
    const second = preferenceKeys("a", "b:c");
    expect(first.menu).not.toBe(second.menu);
    expect(first.legacy).not.toBe(second.legacy);
    expect(preferenceKeys('actor"\n한글', "space:한글")).toEqual(
      preferenceKeys('actor"\n한글', "space:한글"),
    );
  });

  it("falls back safely when storage is missing, inaccessible or contains invalid JSON", () => {
    expect(loadPersonalPreferences(null, owner, workspace)).toEqual({
      profile: defaultProfile,
      menu: emptyMenu,
    });
    const inaccessible = {
      getItem: () => {
        throw Error("storage denied");
      },
      setItem: () => {
        throw Error("storage denied");
      },
    };
    expect(loadPersonalPreferences(inaccessible, owner, workspace)).toEqual({
      profile: defaultProfile,
      menu: emptyMenu,
    });
    const store = new MemoryStorage();
    const keys = preferenceKeys(owner, workspace);
    store.entries.set(keys.profile, "broken JSON");
    store.entries.set(keys.menu, "{");
    store.put(keys.legacy, { theme: "dark", sidebarHidden: true });
    expect(loadPersonalPreferences(store, owner, workspace)).toEqual({
      profile: { theme: "dark", sidebarHidden: true },
      menu: emptyMenu,
    });
  });

  it("ignores malformed profile values and menu containers", () => {
    const store = new MemoryStorage();
    const keys = preferenceKeys(owner, workspace);
    store.put(keys.profile, {
      theme: "system",
      color: "url(fake)",
      sidebarHidden: "true",
    });
    store.put(keys.menu, { favorites: "graphics", hidden: {}, order: null });
    expect(loadPersonalPreferences(store, owner, workspace)).toEqual({
      profile: defaultProfile,
      menu: emptyMenu,
    });
    store.put(keys.profile, []);
    store.put(keys.menu, "menu");
    expect(loadPersonalPreferences(store, owner, workspace)).toEqual({
      profile: defaultProfile,
      menu: emptyMenu,
    });
  });

  it("preserves future and unavailable menu IDs without granting page access", () => {
    const store = new MemoryStorage();
    const keys = preferenceKeys(owner, workspace);
    store.put(keys.menu, {
      favorites: [
        "fonts",
        "future-automation",
        "constructor",
        "__proto__",
        "fonts",
        "",
        false,
      ],
      hidden: ["graphics", "future-hidden", "graphics"],
      order: ["future-automation", "fonts", "future-order", "fonts"],
    });
    const loaded = loadPersonalPreferences(store, owner, workspace);
    expect(loaded.menu).toEqual({
      favorites: ["fonts", "future-automation", "constructor", "__proto__"],
      hidden: ["graphics", "future-hidden"],
      order: ["future-automation", "fonts", "future-order"],
    });
    const available = availablePages(membership()).map((page) => page.id);
    expect(available).not.toContain("fonts");
    expect(available).not.toContain("future-automation");
    expect(available).not.toContain("constructor");
    expect(available).not.toContain("__proto__");
  });

  it("bounds stored arrays and rejects invalid IDs without filtering by current permission", () => {
    const store = new MemoryStorage();
    const keys = preferenceKeys(owner, workspace);
    const list = [
      "",
      0,
      null,
      "x".repeat(161),
      ...Array.from({ length: 520 }, (_, i) => `future-${i}`),
    ];
    store.put(keys.menu, { favorites: list, hidden: list, order: list });
    const loaded = loadPersonalPreferences(store, owner, workspace);
    for (const list of Object.values(loaded.menu)) {
      expect(list).toHaveLength(512);
      expect(list[0]).toBe("future-0");
      expect(list.at(-1)).toBe("future-511");
    }
  });
});
