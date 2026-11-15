import { ChevronDown, LayoutPanelTop, RotateCcw, Save, X } from "lucide-react";
import { Popover } from "radix-ui";
import { type Dispatch, type SetStateAction, useId, useState } from "react";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { tr, useLocale } from "../../../i18n";
import {
  isReservedProductLayoutName,
  type ProductLayout,
  type ProductPreferences,
  productLayoutIsModified,
  productPanels,
  productPreset,
  productViews,
} from "./product-layout";
import {
  moveWorkspacePanel,
  openWorkspacePanel,
  resolveWorkspace,
  workspacePanels,
} from "./workspace-layout";
import "./workspace-menu.css";

type Props = {
  value: ProductLayout;
  change: Dispatch<SetStateAction<ProductLayout>>;
  saved: ProductPreferences["saved"];
  setSaved: Dispatch<SetStateAction<ProductPreferences["saved"]>>;
  sourceLabel: string;
  notice: string;
};

const previews = productViews.map((name) => ({
  name,
  layout: resolveWorkspace(productPreset(name), 1440, 900),
}));

export function ProductWorkspaceMenu({
  value,
  change,
  saved,
  setSaved,
  sourceLabel,
  notice,
}: Props) {
  useLocale();
  const heading = useId(),
    inputId = useId();
  const [name, setName] = useState("");
  const [feedback, setFeedback] = useState("");
  const modified = productLayoutIsModified(value, saved);
  const currentLabel = modified
    ? tr("사용자 지정")
    : productViews.some((preset) => preset === value.preset)
      ? tr(value.preset)
      : value.preset;
  const title = name.trim();
  const replacing = saved.some((item) => item.name === title);
  const reserved = isReservedProductLayoutName(title);
  const full = saved.length >= 12 && !replacing;
  const invalid = !title || reserved || full;
  return (
    <Popover.Root onOpenChange={() => setFeedback("")}>
      <Popover.Trigger asChild>
        <Button
          variant="outline"
          size="sm"
          aria-label={tr("화면 구성")}
          title={tr("화면 구성 · {{value0}}", { value0: currentLabel })}
        >
          <LayoutPanelTop aria-hidden="true" />
          {tr("화면 구성")}
          <ChevronDown aria-hidden="true" />
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="playout-workspace-menu"
          align="end"
          sideOffset={8}
          collisionPadding={12}
          aria-labelledby={heading}
        >
          <header className="playout-workspace-menu-heading">
            <h2 id={heading}>{tr("화면 구성")}</h2>
            <span
              className="playout-workspace-current"
              title={currentLabel}
              role="status"
            >
              {currentLabel}
            </span>
            <Popover.Close asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={tr("화면 구성 닫기")}
              >
                <X aria-hidden="true" />
              </Button>
            </Popover.Close>
          </header>
          <fieldset className="playout-workspace-section">
            <legend>{tr("배치 선택")}</legend>
            <div className="playout-workspace-presets">
              {previews.map(({ name, layout }) => (
                <button
                  type="button"
                  key={name}
                  className="playout-workspace-preset"
                  aria-pressed={!modified && value.preset === name}
                  onClick={() => {
                    change(productPreset(name));
                    setFeedback("");
                  }}
                >
                  <svg viewBox="0 0 1440 900" aria-hidden="true">
                    {[0, 1].map((n) => (
                      <rect
                        key={n}
                        x={
                          layout.monitors.x +
                          n * (layout.monitors.width / 2 + 8)
                        }
                        y={layout.monitors.y}
                        width={layout.monitors.width / 2 - 8}
                        height={layout.monitors.height}
                        rx="22"
                        className="preview-monitor"
                      />
                    ))}
                    {layout.groups.map((group) => (
                      <rect
                        key={group.id}
                        x={group.rect.x}
                        y={group.rect.y}
                        width={group.rect.width}
                        height={group.rect.height}
                        rx="22"
                        className="preview-panel"
                      />
                    ))}
                  </svg>
                  <span>{tr(name)}</span>
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset className="playout-workspace-section">
            <legend>{tr("패널 표시")}</legend>
            <div className="playout-workspace-panels">
              {(["pvw", "pgm"] as const).map((id) => (
                <label
                  key={id}
                  title={
                    id === "pgm"
                      ? tr("PGM 모니터만 숨깁니다. 실제 송출은 유지됩니다.")
                      : undefined
                  }
                >
                  <input
                    type="checkbox"
                    aria-label={tr("{{value0}} 표시", {
                      value0: id.toUpperCase(),
                    })}
                    checked={value[id]}
                    onChange={(event) => {
                      const checked = event.target.checked;
                      change((old) => ({ ...old, [id]: checked }));
                      setFeedback("");
                    }}
                  />
                  <span>{id.toUpperCase()}</span>
                </label>
              ))}
              {productPanels.map((id) => {
                const label =
                  id === "changes" ? sourceLabel : workspacePanels[id].label;
                const automatic = id === "outline" && value.autoOutline;
                return (
                  <label
                    key={id}
                    title={automatic ? tr("자동 · 넓은 화면에서 표시") : label}
                  >
                    <input
                      type="checkbox"
                      aria-label={tr("{{value0}} 표시", { value0: label })}
                      checked={value.panels[id] !== "hidden" || !!automatic}
                      onChange={(event) => {
                        const checked = event.target.checked;
                        change((old) => ({
                          ...old,
                          ...(checked
                            ? openWorkspacePanel(old, id)
                            : moveWorkspacePanel(old, id, "hidden")),
                        }));
                        setFeedback("");
                      }}
                    />
                    <span>{label}</span>
                    {automatic && <small>{tr("자동")}</small>}
                  </label>
                );
              })}
            </div>
          </fieldset>
          <fieldset className="playout-workspace-section">
            <legend>{tr("내 배치")}</legend>
            {saved.length > 0 && (
              <div className="playout-workspace-saved">
                {saved.map((item) => (
                  <button
                    type="button"
                    key={item.name}
                    aria-label={tr("{{value0}} · 내 배치", {
                      value0: item.name,
                    })}
                    aria-pressed={!modified && value.preset === item.name}
                    title={item.name}
                    onClick={() => {
                      change({
                        ...structuredClone(item.layout),
                        preset: item.name,
                      });
                      setFeedback("");
                    }}
                  >
                    {item.name}
                  </button>
                ))}
              </div>
            )}
            <form
              className="playout-workspace-save"
              onSubmit={(event) => {
                event.preventDefault();
                if (invalid) return;
                const layout = structuredClone(value);
                setSaved((items) => [
                  ...items.filter((item) => item.name !== title),
                  { name: title, layout },
                ]);
                change((old) => ({ ...old, preset: title }));
                setName("");
                setFeedback("배치를 저장했습니다.");
              }}
            >
              <label className="sr-only" htmlFor={inputId}>
                {tr("배치 이름")}
              </label>
              <Input
                id={inputId}
                value={name}
                maxLength={40}
                placeholder={tr("배치 이름")}
                aria-invalid={!!title && reserved}
                onChange={(event) => setName(event.target.value)}
              />
              <Button
                type="submit"
                size="sm"
                variant="secondary"
                disabled={invalid}
              >
                <Save aria-hidden="true" />
                {replacing ? tr("덮어쓰기") : tr("배치 저장")}
              </Button>
            </form>
            <p className="playout-workspace-feedback" role="status">
              {tr(
                notice ||
                  (reserved
                    ? "기본 보기와 다른 이름을 입력하세요."
                    : full
                      ? "내 배치는 최대 12개까지 저장할 수 있습니다."
                      : feedback || "이 브라우저에 저장됩니다."),
              )}
            </p>
          </fieldset>
          <footer className="playout-workspace-footer">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                change(productPreset());
                setFeedback("");
              }}
            >
              <RotateCcw aria-hidden="true" />
              {tr("기본 배치 복원")}
            </Button>
            <span>{tr("패널 위치는 각 패널의 ⋯ 메뉴에서 변경합니다.")}</span>
          </footer>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
