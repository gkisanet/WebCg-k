import { Link } from "@tanstack/react-router";
import { Settings2 } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../components/ui/dialog";
import { tr, useLocale } from "../i18n";
import { allowed, pageById } from "../model";
import { useMock } from "../state";
import "./work-settings.css";

import { WorkSettingsFrame } from "./WorkSettingsFrame";
import {
  type useWorkSettingsSections,
  WorkSettingsContent,
} from "./work-context";

export { WorkSettingsTarget } from "./work-context";

// Editors retain ownership of their settings and pending work. Only the
// controls move into the shared shell, just like WorkHeader's document actions.
export function WorkSettings({ children }: { children: ReactNode }) {
  useLocale();
  return <WorkSettingsContent>{children}</WorkSettingsContent>;
}

export function WorkSettingsDialog({
  open,
  onOpenChange,
  onTarget,
  navigation,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onTarget: (target: HTMLDivElement | null) => void;
  navigation: ReturnType<typeof useWorkSettingsSections>;
}) {
  useLocale();
  const { person, theme, setTheme } = useMock();
  const management = ["ai-settings", "ai-models", "api-keys"]
    .map(pageById)
    .filter((page) => allowed(page, person));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={tr("작업 설정")}
          title={tr("작업 설정")}
        >
          <Settings2 size={18} />
        </Button>
      </DialogTrigger>
      <DialogContent className="work-settings-dialog">
        <DialogHeader>
          <DialogTitle>{tr("작업 설정")}</DialogTitle>
          <DialogDescription>
            {tr(
              "분류를 선택해 현재 작업을 설정합니다. 변경하면 바로 반영됩니다.",
            )}
          </DialogDescription>
        </DialogHeader>
        <WorkSettingsFrame
          {...navigation}
          onTarget={onTarget}
          theme={theme}
          setTheme={setTheme}
        >
          {management.length > 0 && (
            <nav
              className="work-settings-links"
              aria-label={tr("AI 관리 설정")}
            >
              {management.map((page) => (
                <Link
                  key={page.id}
                  to={page.path}
                  onClick={() => onOpenChange(false)}
                >
                  {page.title}
                </Link>
              ))}
            </nav>
          )}
        </WorkSettingsFrame>
      </DialogContent>
    </Dialog>
  );
}
