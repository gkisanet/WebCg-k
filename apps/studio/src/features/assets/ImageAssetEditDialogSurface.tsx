import { Pencil } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";
import {
  InputGroupInput,
  InputGroupTextarea,
} from "../../components/ui/input-group";
import { tr, useLocale } from "../../i18n";
import type { Item } from "../../model";
import { GraphicPropertyField } from "../graphic-editor/GraphicPropertyField";
import { ImageResolutionGuide } from "./ImageAssetToolsSurface";
import type { ImageAssetData } from "./image-quality";

export type ImageInfoDraft = Pick<Item, "title" | "program"> &
  Pick<ImageAssetData, "scope" | "description">;
const drafts = new Map<string, ImageInfoDraft>();
export function ImageAssetEditDialogSurface({
  item,
  image,
  draftKey: key,
  canEdit,
  programs,
  onSave,
  renderScope,
}: {
  item: Item;
  image: ImageAssetData;
  draftKey: string;
  canEdit: boolean;
  programs: { id: string; title: string }[];
  onSave: (draft: Readonly<ImageInfoDraft>) => void | Promise<void>;
  renderScope?: (control: {
    id: string;
    "data-slot": "input-group-control";
    value: ImageInfoDraft["scope"];
    disabled: boolean;
    onChange: (scope: ImageInfoDraft["scope"]) => void;
  }) => ReactNode;
}) {
  useLocale();
  const [open, setOpen] = useState(false);
  const initial = (): ImageInfoDraft => ({
    title: item.title,
    program: item.program,
    scope: image.scope,
    description: image.description,
  });
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const patch = (value: Partial<ImageInfoDraft>) =>
    setDraft((old) => {
      const next = { ...old, ...value };
      if (canEdit) drafts.set(key, next);
      return next;
    });
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (busy) return;
        if (value) setDraft(drafts.get(key) ?? initial());
        setOpen(value);
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={canEdit ? tr("이미지 정보 수정") : tr("이미지 정보")}
          title={canEdit ? tr("이미지 정보 수정") : tr("이미지 정보")}
        >
          <Pencil size={15} />
        </Button>
      </DialogTrigger>
      <DialogContent
        className="image-upload-dialog"
        onEscapeKeyDown={(event) => event.stopPropagation()}
      >
        <DialogHeader>
          <DialogTitle>
            {canEdit ? tr("이미지 정보 수정") : tr("이미지 정보")}
          </DialogTitle>
          <DialogDescription>
            {tr("원본의 HD 해상도 안내와 등록 정보를 확인합니다.")}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            if (!canEdit || !draft.title.trim() || busy) return;
            setBusy(true);
            setError("");
            try {
              await onSave({
                ...draft,
                scope: image.scope === "workspace" ? "workspace" : draft.scope,
              });
              drafts.delete(key);
              setOpen(false);
            } catch (cause) {
              setError(
                cause instanceof Error ? cause.message : "저장하지 못했습니다.",
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="image-upload-layout">
            <div className="image-upload-inputs creative-form">
              <GraphicPropertyField
                id="image-edit-title"
                label={tr("이름")}
                icon={Tag}
              >
                {(control) => (
                  <InputGroupInput
                    {...control}
                    maxLength={120}
                    required
                    readOnly={!canEdit || busy}
                    value={draft.title}
                    onChange={(event) => patch({ title: event.target.value })}
                  />
                )}
              </GraphicPropertyField>
              <div className="creative-form-pair">
                <GraphicPropertyField
                  id="image-edit-program"
                  label={tr("프로그램")}
                  icon={Tv}
                >
                  {(control) => (
                    <select
                      {...control}
                      disabled={!canEdit || busy}
                      value={draft.program}
                      onChange={(event) =>
                        patch({ program: event.target.value })
                      }
                    >
                      <option value="미지정">{tr("미지정")}</option>
                      {programs.map((program) => (
                        <option key={program.id}>{program.title}</option>
                      ))}
                    </select>
                  )}
                </GraphicPropertyField>
                <GraphicPropertyField
                  id="image-edit-scope"
                  label={tr("공유 범위")}
                  icon={Users}
                >
                  {(control) =>
                    renderScope ? (
                      renderScope({
                        ...control,
                        value:
                          image.scope === "workspace"
                            ? "workspace"
                            : draft.scope,
                        disabled: busy,
                        onChange: (scope) => patch({ scope }),
                      })
                    ) : (
                      <select
                        {...control}
                        disabled={
                          !canEdit || busy || image.scope === "workspace"
                        }
                        value={
                          image.scope === "workspace"
                            ? "workspace"
                            : draft.scope
                        }
                        onChange={(event) =>
                          patch({
                            scope: event.target
                              .value as ImageInfoDraft["scope"],
                          })
                        }
                      >
                        <option value="private">{tr("나만 보기")}</option>
                        <option value="workspace">
                          {tr("워크스페이스 공유")}
                        </option>
                      </select>
                    )
                  }
                </GraphicPropertyField>
              </div>
              <GraphicPropertyField
                id="image-edit-description"
                label={tr("설명")}
                icon={FileText}
                multiline
              >
                {(control) => (
                  <InputGroupTextarea
                    {...control}
                    rows={3}
                    maxLength={1200}
                    readOnly={!canEdit || busy}
                    value={draft.description}
                    onChange={(event) =>
                      patch({ description: event.target.value })
                    }
                  />
                )}
              </GraphicPropertyField>
              <p className="image-guide-note">
                {image.width} × {image.height}px · {image.fileName}
              </p>
            </div>
            <ImageResolutionGuide image={image} />
          </div>
          {error && <p role="alert">{tr(error)}</p>}
          {busy && <p role="status">{tr("저장 중…")}</p>}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              {canEdit ? tr("취소") : tr("닫기")}
            </Button>
            {canEdit && (
              <Button type="submit" disabled={!draft.title.trim() || busy}>
                {tr("저장")}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

import { FileText, Tag, Tv, Users } from "lucide-react";
