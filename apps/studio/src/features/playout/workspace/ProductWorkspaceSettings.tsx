import { RotateCcw, Save } from "lucide-react";
import { type Dispatch, type SetStateAction, useState } from "react";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { tr, useLocale } from "../../../i18n";
import {
  isReservedProductLayoutName,
  type ProductLayout,
  type ProductPreferences,
  productPanels,
  productPreset,
  productViews,
} from "./product-layout";
import {
  canPlacePanel,
  groupIds,
  groupNames,
  moveWorkspacePanel,
  openWorkspacePanel,
  type PanelLocation,
  type WorkspacePanel,
  workspacePanels,
} from "./workspace-layout";

type Props = {
  value: ProductLayout;
  change: Dispatch<SetStateAction<ProductLayout>>;
  saved: ProductPreferences["saved"];
  setSaved: Dispatch<SetStateAction<ProductPreferences["saved"]>>;
  notice: string;
  sourceLabel: string;
};

export { ProductWorkspaceMenu } from "./ProductWorkspaceMenu";

export function ProductWorkspaceSettings({
  value,
  change,
  saved,
  setSaved,
  notice,
  sourceLabel,
}: Props) {
  useLocale();
  const [name, setName] = useState("");
  const [rename, setRename] = useState<{ name: string; value: string } | null>(
    null,
  );
  const reserved = isReservedProductLayoutName;
  const nameInvalid =
    !name.trim() ||
    reserved(name.trim()) ||
    (saved.length >= 12 && !saved.some((item) => item.name === name.trim()));
  const label = (id: WorkspacePanel) =>
    id === "changes" ? sourceLabel : workspacePanels[id].label;
  return (
    <>
      <fieldset className="personal-playout-settings">
        <legend>{tr("작업공간·배치")}</legend>
        <label className="personal-preference-field">
          <span>{tr("기본 프리셋")}</span>
          <select
            aria-label={tr("작업공간 프리셋")}
            value=""
            onChange={(event) => {
              const name = productViews.find(
                (name) => name === event.target.value,
              );
              if (name) change(productPreset(name));
            }}
          >
            <option value="">{tr("프리셋 선택")}</option>
            {productViews.map((name) => (
              <option key={name} value={name}>
                {tr(name)}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor="playout-layout-name">{tr("내 배치 이름")}</label>
        <div className="personal-layout-save">
          <Input
            id="playout-layout-name"
            aria-label={tr("배치 이름")}
            maxLength={40}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <Button
            variant="outline"
            disabled={nameInvalid}
            onClick={() => {
              const title = name.trim();
              setSaved((items) => [
                ...items.filter((item) => item.name !== title),
                { name: title, layout: structuredClone(value) },
              ]);
              setName("");
            }}
          >
            <Save aria-hidden="true" />
            {tr("배치 저장")}
          </Button>
        </div>
        {reserved(name.trim()) && (
          <p>{tr("기본 보기와 다른 이름을 입력하세요.")}</p>
        )}
        {saved.map((item) => (
          <div className="personal-saved-layout" key={item.name}>
            {rename?.name === item.name ? (
              <>
                <Input
                  aria-label={tr("배치 새 이름")}
                  maxLength={40}
                  value={rename.value}
                  onChange={(event) =>
                    setRename({ ...rename, value: event.target.value })
                  }
                />
                <Button
                  variant="outline"
                  disabled={
                    !rename.value.trim() ||
                    reserved(rename.value.trim()) ||
                    saved.some(
                      (other) =>
                        other.name !== item.name &&
                        other.name === rename.value.trim(),
                    )
                  }
                  onClick={() => {
                    const name = rename.value.trim();
                    setSaved((items) =>
                      items.map((entry) =>
                        entry.name === item.name ? { ...entry, name } : entry,
                      ),
                    );
                    if (value.preset === item.name)
                      change((v) => ({ ...v, preset: name }));
                    setRename(null);
                  }}
                >
                  {tr("이름 변경 적용")}
                </Button>
                <Button variant="ghost" onClick={() => setRename(null)}>
                  {tr("취소")}
                </Button>
              </>
            ) : (
              <>
                <Button
                  variant="outline"
                  onClick={() =>
                    change({
                      ...structuredClone(item.layout),
                      preset: item.name,
                    })
                  }
                >
                  {tr("{{value0}} 불러오기", { value0: item.name })}
                </Button>
                <Button
                  variant="ghost"
                  aria-label={tr("{{value0}} 배치 이름 변경", {
                    value0: item.name,
                  })}
                  onClick={() =>
                    setRename({ name: item.name, value: item.name })
                  }
                >
                  {tr("이름 변경")}
                </Button>
                <Button
                  variant="ghost"
                  aria-label={tr("{{value0}} 배치 삭제", {
                    value0: item.name,
                  })}
                  onClick={() =>
                    setSaved((items) =>
                      items.filter((entry) => entry.name !== item.name),
                    )
                  }
                >
                  {tr("삭제")}
                </Button>
              </>
            )}
          </div>
        ))}
        <Button variant="outline" onClick={() => change(productPreset())}>
          <RotateCcw aria-hidden="true" />
          {tr("기본 배치 복원")}
        </Button>
        {notice && <p role="status">{tr(notice)}</p>}
      </fieldset>

      <fieldset className="personal-playout-settings">
        <legend>{tr("패널·모니터")}</legend>
        {productPanels.map((id) => (
          <div className="personal-panel-location" key={id}>
            <label className="personal-preference-field">
              <span>{label(id)}</span>
              <select
                aria-label={tr("{{value0}} 패널 위치", { value0: label(id) })}
                value={
                  id === "outline" && value.autoOutline
                    ? "auto"
                    : value.panels[id]
                }
                onChange={(event) => {
                  const location = event.target.value;
                  change((v) =>
                    location === "auto"
                      ? {
                          ...v,
                          autoOutline: true,
                          panels: { ...v.panels, outline: "hidden" },
                        }
                      : {
                          ...v,
                          ...moveWorkspacePanel(
                            v,
                            id,
                            location as PanelLocation,
                          ),
                        },
                  );
                }}
              >
                {id === "outline" && (
                  <option value="auto">
                    {tr("자동 · 넓은 화면에서 표시")}
                  </option>
                )}
                <option value="hidden">{tr("숨김")}</option>
                {groupIds
                  .filter((group) => canPlacePanel(id, group))
                  .map((group) => (
                    <option value={group} key={group}>
                      {tr(groupNames[group])}
                    </option>
                  ))}
              </select>
            </label>
            <Button
              variant="ghost"
              size="sm"
              aria-label={tr("{{value0}} 열기", { value0: label(id) })}
              onClick={() =>
                change((v) => ({ ...v, ...openWorkspacePanel(v, id) }))
              }
            >
              {tr("열기")}
            </Button>
          </div>
        ))}
        <div className="personal-monitor-settings">
          {(["pvw", "pgm"] as const).map((id) => (
            <label key={id} className="personal-preference-toggle">
              <input
                type="checkbox"
                checked={value[id]}
                onChange={(event) =>
                  change((v) => ({ ...v, [id]: event.target.checked }))
                }
              />
              {id.toUpperCase()}
              {tr(" 표시")}
            </label>
          ))}
        </div>
      </fieldset>
    </>
  );
}
