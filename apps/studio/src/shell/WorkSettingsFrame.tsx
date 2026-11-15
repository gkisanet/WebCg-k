import { type ReactNode, useEffect, useRef } from "react";
import { tr, useLocale } from "../i18n";
import { LanguageSelect } from "../i18n/LanguageSelect";
import type { WorkSettingsSection } from "./work-context";
import "./work-settings.css";

/** The portal target stays mounted when categories change, preserving editor inputs. */
export function WorkSettingsFrame({
  sections,
  activeSection,
  select,
  onTarget,
  theme,
  setTheme,
  children,
  personalPreferences,
}: {
  sections: WorkSettingsSection[];
  activeSection: string;
  select: (id: string) => void;
  onTarget: (target: HTMLDivElement | null) => void;
  theme: "light" | "dark";
  setTheme: (theme: "light" | "dark") => void;
  children?: ReactNode;
  personalPreferences?: ReactNode;
}) {
  useLocale();
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    void activeSection;
    scroll.current?.scrollTo({ top: 0 });
  }, [activeSection]);
  return (
    <div className="work-settings-layout">
      <nav className="work-settings-nav" aria-label={tr("설정 분류")}>
        {sections.map((section) => (
          <button
            key={section.id}
            type="button"
            aria-current={activeSection === section.id ? "page" : undefined}
            onClick={() => select(section.id)}
          >
            {tr(section.label)}
          </button>
        ))}
      </nav>
      <div className="work-settings-main" ref={scroll}>
        <div className="work-settings-editor" ref={onTarget} />
        <section
          className="work-settings-page"
          aria-label={tr("화면")}
          hidden={activeSection !== "display"}
        >
          <fieldset className="work-settings-section">
            <legend>{tr("화면")}</legend>
            {personalPreferences ?? (
              <>
                <LanguageSelect />
                <label>
                  {tr("화면 테마")}
                  <select
                    aria-label={tr("화면 테마")}
                    value={theme}
                    onChange={(event) =>
                      setTheme(event.target.value === "dark" ? "dark" : "light")
                    }
                  >
                    <option value="light">{tr("밝게")}</option>
                    <option value="dark">{tr("어둡게")}</option>
                  </select>
                </label>
              </>
            )}
          </fieldset>
          {children}
        </section>
      </div>
    </div>
  );
}
