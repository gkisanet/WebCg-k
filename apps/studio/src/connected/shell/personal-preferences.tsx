import { createContext, useContext, useEffect, useState } from "react";
import type { MenuPreferences } from "../../shell/navigation-catalog";

/** Theme and sidebar follow the account. The identity color is fixed by job
 * role (see `identityColor`), so a previously stored color is ignored. */
export type ProfilePreferences = {
  theme: "light" | "dark";
  sidebarHidden: boolean;
};
export type PersonalPreferences = ProfilePreferences & {
  menu: MenuPreferences;
  setTheme: (theme: ProfilePreferences["theme"]) => void;
  setSidebarHidden: (hidden: boolean) => void;
  setMenu: (menu: MenuPreferences) => void;
  reset: () => void;
  storageUnavailable: boolean;
};
type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;
const emptyMenu = (): MenuPreferences => ({
  favorites: [],
  hidden: [],
  order: [],
});
export const preferenceKeys = (owner: string, workspace: string) => ({
  profile: `webcg:profile:${JSON.stringify(owner)}`,
  menu: `webcg:menu:${JSON.stringify([owner, workspace])}`,
  legacy: `webcg:ui:${JSON.stringify([owner, workspace])}`,
});
function read(storage: Storage | null, key: string): unknown {
  try {
    return JSON.parse(storage?.getItem(key) ?? "null");
  } catch {
    return null;
  }
}
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function ids(value: unknown) {
  return Array.isArray(value)
    ? [
        ...new Set(
          value.filter(
            (id): id is string =>
              typeof id === "string" && id.length > 0 && id.length <= 160,
          ),
        ),
      ].slice(0, 512)
    : [];
}
export function loadPersonalPreferences(
  storage: Storage | null,
  owner: string,
  workspace: string,
) {
  const keys = preferenceKeys(owner, workspace);
  const current = read(storage, keys.profile);
  // Adopt the old workspace value only when no account profile exists; later
  // workspace switches cannot overwrite an explicit account preference.
  const profile = object(current ?? read(storage, keys.legacy));
  const menu = object(read(storage, keys.menu));
  return {
    profile: {
      theme: profile.theme === "dark" ? ("dark" as const) : ("light" as const),
      sidebarHidden: profile.sidebarHidden === true,
    },
    menu: {
      favorites: ids(menu.favorites),
      hidden: ids(menu.hidden),
      order: ids(menu.order),
    },
  };
}
function storage(): Storage | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}
export const PersonalPreferencesContext =
  createContext<PersonalPreferences | null>(null);
export function usePersonalPreferences() {
  const value = useContext(PersonalPreferencesContext);
  if (!value) throw new Error("Personal preferences missing");
  return value;
}
export function usePreferencesState(
  owner: string,
  workspace: string,
): PersonalPreferences {
  const [saved, setSaved] = useState(() =>
    loadPersonalPreferences(storage(), owner, workspace),
  );
  const [unavailable, setUnavailable] = useState(false);
  const keys = preferenceKeys(owner, workspace);
  useEffect(() => {
    try {
      const target = storage();
      if (!target) throw new Error("unavailable");
      target.setItem(keys.profile, JSON.stringify(saved.profile));
      target.setItem(keys.menu, JSON.stringify(saved.menu));
      setUnavailable(false);
    } catch {
      setUnavailable(true);
    }
  }, [keys.profile, keys.menu, saved]);
  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (event.key !== null && ![keys.profile, keys.menu].includes(event.key))
        return;
      const next = loadPersonalPreferences(storage(), owner, workspace);
      setSaved((previous) =>
        JSON.stringify(previous) === JSON.stringify(next) ? previous : next,
      );
    };
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, [keys.profile, keys.menu, owner, workspace]);
  return {
    ...saved.profile,
    menu: saved.menu,
    setTheme: (theme) =>
      setSaved((s) => ({ ...s, profile: { ...s.profile, theme } })),
    setSidebarHidden: (sidebarHidden) =>
      setSaved((s) => ({ ...s, profile: { ...s.profile, sidebarHidden } })),
    setMenu: (menu) => setSaved((s) => ({ ...s, menu })),
    reset: () =>
      setSaved({
        profile: { theme: "light", sidebarHidden: false },
        menu: emptyMenu(),
      }),
    storageUnavailable: unavailable,
  };
}
