import {
  Eye,
  FolderOpen,
  Monitor,
  PanelRight,
  RotateCcw,
  Save,
} from "lucide-react";
import { type Dispatch, type SetStateAction, useState } from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { tr, useLocale } from "../../i18n";
import { WorkSettingsContent } from "../../shell/work-context";
import {
  defaultLayout,
  type PanelId,
  panelNames,
  presets,
  type WorkspaceLayout,
} from "./layout";
import { panelIcons } from "./panel-icons";

export function ViewSettings({
  value,
  change,
  saved,
  save,
  notice,
  openPanel,
  refresh,
  refreshDisabled,
  sourceLabel = panelNames.changes,
}: {
  value: WorkspaceLayout;
  change: Dispatch<SetStateAction<WorkspaceLayout>>;
  saved: Array<{ name: string; layout: WorkspaceLayout }>;
  save: (name: string) => void;
  notice: string;
  openPanel: (id: PanelId) => void;
  refresh: () => void;
  refreshDisabled: boolean;
  sourceLabel?: string;
}) {
  useLocale();
  const [name, setName] = useState("");
  const labels = { ...panelNames, changes: sourceLabel };
  return (
    <>
      <WorkSettingsContent
        section="panels"
        label={tr("패널·모니터")}
        order={20}
      >
        <fieldset className="work-settings-section playout-view-settings">
          <legend>{tr("패널·모니터")}</legend>
          {(Object.keys(panelNames) as PanelId[]).map((id) => {
            const Icon = panelIcons[id];
            return (
              <div key={id} className="playout-panel-setting-row">
                <label>
                  <span className="playout-setting-label">
                    <Icon size={16} aria-hidden="true" /> {tr(labels[id])}
                  </span>
                  <select
                    aria-label={tr("{{value0}} 패널 위치", {
                      value0: labels[id],
                    })}
                    value={
                      id === "outline" && value.autoOutline
                        ? "auto"
                        : value.panels[id]
                    }
                    onChange={(e) =>
                      change((v) => ({
                        ...v,
                        ...(id === "outline"
                          ? { autoOutline: e.target.value === "auto" }
                          : {}),
                        panels: {
                          ...v.panels,
                          [id]:
                            e.target.value === "auto"
                              ? v.panels[id]
                              : (e.target
                                  .value as WorkspaceLayout["panels"][PanelId]),
                        },
                      }))
                    }
                  >
                    {id === "outline" && (
                      <option value="auto">
                        {tr("자동 · 넓은 화면에서 표시")}
                      </option>
                    )}
                    <option value="hidden">{tr("숨김")}</option>
                    <option value="left">{tr("왼쪽")}</option>
                    <option value="right">{tr("오른쪽")}</option>
                    <option value="bottom">{tr("하단")}</option>
                  </select>
                </label>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  type="button"
                  aria-label={tr("{{value0}} 열기", { value0: labels[id] })}
                  title={tr("{{value0}} 패널 열기", { value0: labels[id] })}
                  onClick={() => openPanel(id)}
                >
                  <PanelRight aria-hidden="true" />
                </Button>
              </div>
            );
          })}
          <p>
            {tr(
              "같은 위치의 패널은 탭으로 묶입니다. 분할선을 직접 조절하면 해당 높이를 유지합니다.",
            )}
          </p>
          <div className="playout-tools">
            {(["pvw", "pgm"] as const).map((id) => (
              <label key={id}>
                <input
                  type="checkbox"
                  checked={value[id]}
                  onChange={(e) =>
                    change((v) => ({ ...v, [id]: e.target.checked }))
                  }
                />
                {id === "pvw" ? (
                  <Eye size={16} aria-hidden="true" />
                ) : (
                  <Monitor size={16} aria-hidden="true" />
                )}
                {id.toUpperCase()}
                {tr(" 표시")}
              </label>
            ))}
          </div>
          <label>
            <input
              type="checkbox"
              checked={!!value.autoTimeline}
              onChange={(e) =>
                change((v) => ({ ...v, autoTimeline: e.target.checked }))
              }
            />
            {tr("화면 높이에 맞춰 타임라인 자동 조절")}
          </label>
          {(
            [
              ["left", "왼쪽 너비", 180, 480],
              ["right", "오른쪽 너비", 240, 600],
              ["timeline", "타임라인 높이", 220, 700],
            ] as const
          ).map(([key, label, min, max]) => (
            <label key={key}>
              {label} · {value[key]}px
              <input
                aria-label={label}
                type="range"
                min={min}
                max={max}
                value={value[key]}
                onChange={(e) =>
                  change((v) => ({ ...v, [key]: Number(e.target.value) }))
                }
              />
            </label>
          ))}
        </fieldset>
      </WorkSettingsContent>
      <WorkSettingsContent
        section="workspace"
        label={tr("작업공간·배치")}
        order={10}
      >
        <fieldset className="work-settings-section playout-view-settings">
          <legend>{tr("작업공간·배치")}</legend>
          <label>
            {tr("기본 프리셋")}
            <select
              aria-label={tr("작업공간 프리셋")}
              value=""
              onChange={(event) => {
                const next = presets[event.target.value];
                if (next) change(structuredClone(next));
              }}
            >
              <option value="">{tr("프리셋 선택")}</option>
              {Object.keys(presets).map((preset) => (
                <option key={preset} value={preset}>
                  {tr(preset)}
                </option>
              ))}
            </select>
          </label>
          <label htmlFor="playout-layout-name">{tr("내 배치 이름")}</label>
          <div className="playout-tools playout-layout-save">
            <Input
              id="playout-layout-name"
              aria-label={tr("배치 이름")}
              placeholder={tr("내 배치 이름")}
              maxLength={40}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <Button
              variant="quiet"
              className="ui-tonal-action"
              type="button"
              disabled={
                !name.trim() ||
                (saved.length >= 12 &&
                  !saved.some((s) => s.name === name.trim()))
              }
              onClick={() => {
                save(name.trim());
                setName("");
              }}
            >
              <Save aria-hidden="true" />
              {tr(" 배치 저장")}
            </Button>
          </div>
          <div className="playout-tools">
            {saved.map((s) => (
              <Button
                variant="quiet"
                key={s.name}
                type="button"
                onClick={() => change(structuredClone(s.layout))}
              >
                <FolderOpen aria-hidden="true" /> {s.name}
                {tr(" 불러오기")}
              </Button>
            ))}
          </div>
          <Button
            variant="quiet"
            type="button"
            onClick={() => change(defaultLayout())}
          >
            <RotateCcw aria-hidden="true" />
            {tr(" 기본 배치 복원")}
          </Button>
          <Button
            variant="quiet"
            type="button"
            disabled={refreshDisabled}
            onClick={refresh}
          >
            {tr("최신본 확인")}
          </Button>
          <p>
            {tr(
              "최신 저장본을 다시 확인합니다. 미적용 입력은 별도 검토합니다.",
            )}
          </p>
          {notice && <p role="status">{tr(notice)}</p>}
        </fieldset>
      </WorkSettingsContent>
    </>
  );
}
