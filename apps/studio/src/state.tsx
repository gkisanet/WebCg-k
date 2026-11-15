import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useState,
} from "react";
import { type Person, people, workspaces } from "./model";

type MenuPrefs = { favorites: string[]; hidden: string[]; order: string[] };
type Saved = {
  person: string;
  workspace: string;
  themes: Record<string, "light" | "dark">;
  menus: Record<string, MenuPrefs>;
  sidebarHidden: Record<string, boolean>;
};
const empty: Saved = {
  person: "producer",
  workspace: "news",
  themes: {},
  menus: {},
  sidebarHidden: {},
};
function restore(): Saved {
  try {
    const value = JSON.parse(localStorage.getItem("webcg-mockup-v1") ?? "null");
    if (
      !value ||
      !people.some((p) => p.id === value.person) ||
      !workspaces.some((w) => w.id === value.workspace)
    )
      return empty;
    // Only read known values; malformed or old preferences must not prevent entry.
    const menus: Saved["menus"] = {};
    for (const [key, menu] of Object.entries(value.menus ?? {})) {
      const m = menu as Partial<MenuPrefs> | null;
      if (
        m &&
        [m.favorites, m.hidden, m.order].every(
          (a) => Array.isArray(a) && a.every((v) => typeof v === "string"),
        )
      )
        menus[key] = m as MenuPrefs;
    }
    const themes = Object.fromEntries(
      Object.entries(value.themes ?? {}).filter(
        ([, theme]) => theme === "dark" || theme === "light",
      ),
    ) as Saved["themes"];
    return {
      person: value.person,
      workspace: value.workspace,
      themes,
      menus,
      sidebarHidden: Object.fromEntries(
        Object.entries(value.sidebarHidden ?? {}).filter(
          ([, hidden]) => typeof hidden === "boolean",
        ),
      ) as Saved["sidebarHidden"],
    };
  } catch {
    return empty;
  }
}
type State = {
  person: Person;
  workspace: (typeof workspaces)[number];
  theme: "light" | "dark";
  color: string;
  menu: MenuPrefs;
  sidebarHidden: boolean;
  setSidebarHidden: (hidden: boolean) => void;
  selectPerson: (id: string) => void;
  selectWorkspace: (id: string) => void;
  setTheme: (theme: "light" | "dark") => void;
  setMenu: (menu: MenuPrefs) => void;
  reset: () => void;
  storageUnavailable: boolean;
  readNotifications: string[];
  unreadCount: number;
  markNotificationRead: (id: string) => void;
};
const Context = createContext<State | null>(null);
export function MockProvider({ children }: { children: ReactNode }) {
  const [saved, setSaved] = useState(restore);
  const [readByContext, setReadByContext] = useState<Record<string, string[]>>(
    {},
  );
  const [storageUnavailable, setStorageUnavailable] = useState(false);
  const person = people.find((p) => p.id === saved.person) ?? people[0];
  const workspace =
    workspaces.find((w) => w.id === saved.workspace) ?? workspaces[0];
  const key = `${person.id}:${workspace.id}`;
  const readNotifications = readByContext[key] ?? [];
  const unreadCount =
    workspace.id === "empty"
      ? 0
      : ["communication-0", "communication-3"].filter(
          (id) => !readNotifications.includes(id),
        ).length;
  const menu = saved.menus[key] ?? { favorites: [], hidden: [], order: [] };
  const theme = saved.themes[person.id] ?? "light";
  useEffect(() => {
    try {
      localStorage.setItem("webcg-mockup-v1", JSON.stringify(saved));
      setStorageUnavailable(false);
    } catch {
      setStorageUnavailable(true);
    }
  }, [saved]);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);
  return (
    <Context.Provider
      value={{
        person,
        workspace,
        menu,
        sidebarHidden: saved.sidebarHidden[person.id] ?? false,
        setSidebarHidden: (hidden) =>
          setSaved((s) => ({
            ...s,
            sidebarHidden: { ...s.sidebarHidden, [person.id]: hidden },
          })),
        theme,
        // Identity color follows the person's role preset, not a preference.
        color: person.color,
        storageUnavailable,
        readNotifications,
        unreadCount,
        markNotificationRead: (id) =>
          setReadByContext((current) => ({
            ...current,
            [key]: [...new Set([...(current[key] ?? []), id])],
          })),
        selectPerson: (id) => {
          if (people.some((p) => p.id === id))
            setSaved((s) => ({ ...s, person: id }));
        },
        selectWorkspace: (id) => {
          if (workspaces.some((w) => w.id === id))
            setSaved((s) => ({ ...s, workspace: id }));
        },
        setTheme: (value) =>
          setSaved((s) => ({
            ...s,
            themes: { ...s.themes, [person.id]: value },
          })),
        setMenu: (value) =>
          setSaved((s) => ({ ...s, menus: { ...s.menus, [key]: value } })),
        reset: () =>
          setSaved((s) => ({
            ...s,
            themes: { ...s.themes, [person.id]: "light" },
            sidebarHidden: { ...s.sidebarHidden, [person.id]: false },
            menus: {
              ...s.menus,
              [key]: { favorites: [], hidden: [], order: [] },
            },
          })),
      }}
    >
      {children}
    </Context.Provider>
  );
}
export function useMock() {
  const context = useContext(Context);
  if (!context) throw new Error("MockProvider missing");
  return context;
}
