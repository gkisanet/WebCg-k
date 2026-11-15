import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { tr } from "../i18n";

export const WorkHeaderTarget = createContext<HTMLDivElement | null>(null);
export const WorkNotificationTarget = createContext<HTMLDivElement | null>(
  null,
);
export type WorkSettingsSection = { id: string; label: string; order: number };
export function useWorkSettingsSections() {
  const [registered, setRegistered] = useState<
    Array<WorkSettingsSection & { registration: symbol }>
  >([]);
  const [selected, select] = useState("workspace");
  const registerSection = useCallback((section: WorkSettingsSection) => {
    const registration = Symbol(section.id);
    setRegistered((old) => [...old, { ...section, registration }]);
    return () =>
      setRegistered((old) =>
        old.filter((s) => s.registration !== registration),
      );
  }, []);
  const sections = [
    ...new Map(registered.map((s) => [s.id, s])).values(),
    {
      id: "display",
      get label() {
        return tr("화면");
      },
      order: 100,
    },
  ].sort((a, b) => a.order - b.order);
  const activeSection = sections.some((s) => s.id === selected)
    ? selected
    : (sections[0]?.id ?? "display");
  return { sections, activeSection, select, registerSection };
}
export const WorkSettingsTarget = createContext<{
  target: HTMLDivElement | null;
  open: boolean;
  activeSection?: string;
  registerSection?: (section: WorkSettingsSection) => () => void;
}>({ target: null, open: false });
export function WorkSettingsContent({
  children,
  section = "work",
  label = tr("작업"),
  order = 20,
}: {
  children: ReactNode;
  section?: string;
  label?: string;
  order?: number;
}) {
  const { target, activeSection, registerSection } =
    useContext(WorkSettingsTarget);
  useEffect(
    () => registerSection?.({ id: section, label, order }),
    [registerSection, section, label, order],
  );
  return target
    ? createPortal(
        <section
          className="work-settings-page"
          aria-label={tr(label)}
          hidden={!!activeSection && activeSection !== section}
        >
          {children}
        </section>,
        target,
      )
    : null;
}
