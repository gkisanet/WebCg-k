import {
  type ProductPreferences,
  parseProductLayout,
  productPreset,
} from "../../features/playout/workspace/product-layout";

export type PreferenceScope = { owner: string; workspace: string };
export type WorkPreferences = {
  timeline: { gapGu: number; paddingGu: number };
  playout: ProductPreferences;
  cuesheet: {
    hideLibrary: boolean;
    hideDetail: boolean;
    libraryWidth: number;
    detailWidth: number;
  };
  graphic: {
    safe: boolean;
    baselines: boolean;
    showGrid: boolean;
    gridOpacity: number;
    fraction: number;
    collapsed: boolean;
  };
  html: {
    guides: boolean;
    chatHidden: boolean;
    panelWidth: number;
    toolsHeight: number;
  };
  grid: { showSafe: boolean | null; guide: number | null };
  list: { pageSize: number };
  ai: { htmlModel: string; cueModel: string; svgModel: string };
  whiteboard: { color: string; width: number };
};
export type PreferenceSection = keyof WorkPreferences;
export type PreferenceStorage = Pick<Storage, "getItem" | "setItem">;
export const workPreferenceSections: PreferenceSection[] = [
  "timeline",
  "playout",
  "cuesheet",
  "graphic",
  "html",
  "grid",
  "list",
  "ai",
  "whiteboard",
];
export function defaultWorkPreference<K extends PreferenceSection>(
  section: K,
): WorkPreferences[K] {
  const defaults: WorkPreferences = {
    timeline: { gapGu: 1, paddingGu: 1 },
    playout: { current: productPreset(), saved: [] },
    cuesheet: {
      hideLibrary: false,
      hideDetail: false,
      libraryWidth: 240,
      detailWidth: 420,
    },
    graphic: {
      safe: true,
      baselines: false,
      showGrid: true,
      gridOpacity: 45,
      fraction: 0.3,
      collapsed: false,
    },
    html: { guides: true, chatHidden: false, panelWidth: 35, toolsHeight: 340 },
    grid: { showSafe: null, guide: null },
    list: { pageSize: 10 },
    ai: { htmlModel: "", cueModel: "", svgModel: "" },
    whiteboard: { color: "#facc15", width: 9 },
  };
  return defaults[section];
}
export function workPreferenceKey(
  section: PreferenceSection,
  scope: PreferenceScope,
) {
  if (section === "playout")
    return `webcg:playout:layout:${JSON.stringify([scope.owner, scope.workspace])}:panels:v2`;
  const identity = ["timeline", "cuesheet", "ai"].includes(section)
    ? [scope.owner, scope.workspace]
    : scope.owner;
  return `webcg:preferences:v1:${section}:${JSON.stringify(identity)}`;
}
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
export function parseWorkPreference<K extends PreferenceSection>(
  section: K,
  value: unknown,
): WorkPreferences[K] {
  const fallback = defaultWorkPreference(section),
    raw = object(value);
  if (section === "playout") {
    const saved = new Map<string, ReturnType<typeof parseProductLayout>>();
    if (Array.isArray(raw.saved))
      for (const entry of raw.saved) {
        const item = object(entry);
        if (typeof item.name === "string" && item.name.trim())
          saved.set(
            item.name.trim().slice(0, 40),
            parseProductLayout(item.layout),
          );
      }
    return {
      current: raw.current ? parseProductLayout(raw.current) : productPreset(),
      saved: [...saved].slice(-12).map(([name, layout]) => ({ name, layout })),
    } as WorkPreferences[K];
  }
  const next = { ...fallback } as Record<string, unknown>;
  for (const [key, def] of Object.entries(fallback)) {
    const item = raw[key];
    if (typeof def === "boolean" && typeof item === "boolean") next[key] = item;
    if (
      typeof def === "string" &&
      typeof item === "string" &&
      item.length <= 200
    )
      next[key] = item;
  }
  const number = (key: string, min: number, max: number, integer = true) => {
    const n = raw[key];
    if (
      typeof n === "number" &&
      Number.isFinite(n) &&
      n >= min &&
      n <= max &&
      (!integer || Number.isInteger(n))
    )
      next[key] = n;
  };
  if (section === "timeline") {
    number("gapGu", 1, 100);
    number("paddingGu", 1, 100);
  }
  if (section === "cuesheet") {
    number("libraryWidth", 160, 480);
    number("detailWidth", 280, 720);
  }
  if (section === "graphic") {
    number("gridOpacity", 10, 90);
    number("fraction", 0.1, 0.85, false);
  }
  if (section === "html") {
    number("panelWidth", 28, 55, false);
    number("toolsHeight", 180, 8192);
  }
  if (section === "grid") {
    next.showSafe = typeof raw.showSafe === "boolean" ? raw.showSafe : null;
    next.guide =
      [0, 2, 3, 4, 8].includes(Number(raw.guide)) &&
      typeof raw.guide === "number"
        ? raw.guide
        : null;
  }
  if (
    section === "list" &&
    [10, 20, 50].includes(Number(raw.pageSize)) &&
    typeof raw.pageSize === "number"
  )
    next.pageSize = raw.pageSize;
  if (section === "whiteboard") {
    next.color =
      typeof raw.color === "string" && /^#[\da-f]{6}$/i.test(raw.color)
        ? raw.color
        : "#facc15";
    if (
      [4, 9, 18, 32].includes(Number(raw.width)) &&
      typeof raw.width === "number"
    )
      next.width = raw.width;
  }
  return next as WorkPreferences[K];
}

/** Only preferences are serialized. Drafts, card IDs and output state never enter this store. */
export function createWorkPreferenceStore<K extends PreferenceSection>(
  section: K,
  scope: PreferenceScope,
  storage: PreferenceStorage | null,
  legacy?: () => unknown,
) {
  const key = workPreferenceKey(section, scope);
  let snapshot = {
    value: defaultWorkPreference(section),
    stored: false,
    unavailable: false,
  };
  const listeners = new Set<() => void>();
  const read = () => {
    let raw: string | null;
    try {
      if (!storage) throw Error("storage unavailable");
      raw = storage.getItem(key);
    } catch {
      return { ...snapshot, unavailable: true };
    }
    try {
      if (!raw)
        return {
          value: parseWorkPreference(section, legacy?.()),
          stored: false,
          unavailable: false,
        };
      const record = JSON.parse(raw);
      const data =
        section === "playout"
          ? record
          : record?.version === 1
            ? record.value
            : undefined;
      return {
        value: parseWorkPreference(section, data),
        stored: data !== undefined,
        unavailable: false,
      };
    } catch {
      return {
        value: defaultWorkPreference(section),
        stored: false,
        unavailable: false,
      };
    }
  };
  snapshot = read();
  const publish = (next: typeof snapshot) => {
    if (JSON.stringify(next) === JSON.stringify(snapshot)) return;
    snapshot = next;
    for (const listener of listeners) listener();
  };
  const set = (
    update:
      | WorkPreferences[K]
      | ((current: WorkPreferences[K]) => WorkPreferences[K]),
  ) => {
    const value = parseWorkPreference(
      section,
      typeof update === "function" ? update(snapshot.value) : update,
    );
    let unavailable = false;
    try {
      if (!storage) throw Error("storage unavailable");
      storage.setItem(
        key,
        JSON.stringify(section === "playout" ? value : { version: 1, value }),
      );
    } catch {
      unavailable = true;
    }
    publish({ value, stored: true, unavailable });
  };
  return {
    key,
    snapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refresh: () => publish(read()),
    set,
    patch: (patch: Partial<WorkPreferences[K]>) =>
      set((old) => ({ ...old, ...patch })),
    reset: () => set(defaultWorkPreference(section)),
    adopt: (old: unknown) => {
      if (!snapshot.stored && old)
        set({ ...snapshot.value, ...object(old) } as WorkPreferences[K]);
    },
  };
}

/** A personal model is a preference, never permission to use a disabled model. */
export function preferredAiModel(
  config: {
    defaultModelId?: string;
    models: { id: string; configured: boolean }[];
  },
  preferred: string,
) {
  return config.models.some(
    (model) => model.id === preferred && model.configured,
  )
    ? preferred
    : (config.defaultModelId ?? "");
}
