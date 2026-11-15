import { FileText, ImagePlus, Tag, Tv, Users, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ImageFileDrop } from "../../components/ImageFileDrop";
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
import { GraphicPropertyField } from "../graphic-editor/GraphicPropertyField";
import { ImageResolutionGuide } from "./ImageAssetToolsSurface";
import { IMAGE_ACCEPT, readImageFile, releaseImageFile } from "./image-file";
import { imageBytes } from "./image-quality";

export type ImageUploadDraft = {
  title: string;
  program: string;
  description: string;
  scope: "private" | "workspace";
  image?: Awaited<ReturnType<typeof readImageFile>>;
  file?: File;
};
const drafts = new Map<string, ImageUploadDraft>();
const emptyDraft = (): ImageUploadDraft => ({
  title: "",
  program: "미지정",
  description: "",
  scope: "private",
});
/** Same upload form for reference and authenticated product; success follows the adapter. */
export function ImageUploadDialogSurface({
  draftKey: key,
  canUpload,
  programs,
  onUpload,
  connected = false,
}: {
  draftKey: string;
  canUpload: boolean;
  programs: { id: string; title: string }[];
  onUpload: (draft: Readonly<ImageUploadDraft>) => void | Promise<void>;
  connected?: boolean;
}) {
  useLocale();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(() => drafts.get(key) ?? emptyDraft());
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const generation = useRef(0);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  useEffect(() => {
    drafts.set(key, draft);
  }, [key, draft]);
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  const changeOpen = (value: boolean) => {
    if (submitting.current) return;
    generation.current++;
    setLoading(false);
    setOpen(value);
  };
  const reject = (message: string) => {
    if (submitting.current) return;
    generation.current++;
    setLoading(false);
    if (draft.image) releaseImageFile(draft.image);
    setDraft((old) => ({ ...old, image: undefined, file: undefined }));
    setError(message);
  };
  const choose = async (file: File) => {
    if (submitting.current) return;
    const ticket = ++generation.current;
    setError("");
    setLoading(true);
    try {
      const image = await readImageFile(file);
      if (generation.current !== ticket) {
        releaseImageFile(image);
        return;
      }
      if (draft.image) releaseImageFile(draft.image);
      setDraft((old) => ({
        ...old,
        image,
        file,
        title:
          old.title || image.fileName.replace(/\.[^.]+$/, "").slice(0, 120),
      }));
    } catch (reason) {
      if (generation.current === ticket) {
        if (draft.image) releaseImageFile(draft.image);
        setDraft((old) => ({ ...old, image: undefined, file: undefined }));
        setError(
          reason instanceof Error
            ? reason.message
            : "파일을 확인할 수 없습니다.",
        );
      }
    } finally {
      if (generation.current === ticket) setLoading(false);
    }
  };
  if (!canUpload) return null;
  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button>
          <ImagePlus size={16} />
          {tr("이미지 업로드")}
        </Button>
      </DialogTrigger>
      <DialogContent className="image-upload-dialog">
        <DialogHeader>
          <DialogTitle>{tr("이미지 자산 업로드")}</DialogTitle>
          <DialogDescription>
            {tr(
              "PNG·JPEG·WebP · 최대 20MB, 4,000만 픽셀. SVG · 최대 256KiB.{{value0}}{{value1}}",
              {
                value0: " ",
                value1: connected
                  ? tr(
                      "원본을 서버에 보존하며 선택한 공유 범위로 사용할 수 있습니다.",
                    )
                  : tr(
                      "원본을 보존하며 현재 목업 세션에서만 사용할 수 있습니다.",
                    ),
              },
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            if (
              !draft.image ||
              !draft.title.trim() ||
              loading ||
              submitting.current
            )
              return;
            submitting.current = true;
            setBusy(true);
            setError("");
            try {
              await onUpload(Object.freeze({ ...draft }));
              // The reference adapter retains this URL as its original asset; the
              // connected adapter has persisted the bytes before resolving.
              if (connected) releaseImageFile(draft.image);
              setDraft(emptyDraft());
              drafts.delete(key);
              setOpen(false);
            } catch (reason) {
              setError(
                reason instanceof Error
                  ? reason.message
                  : "이미지를 등록할 수 없습니다.",
              );
            } finally {
              submitting.current = false;
              setBusy(false);
            }
          }}
        >
          {busy && (
            <p role="status">{tr("이미지를 서버에 등록하고 있습니다…")}</p>
          )}
          <fieldset
            disabled={busy}
            style={{ border: 0, padding: 0, margin: 0 }}
          >
            <div className="image-upload-layout">
              <div className="image-upload-inputs creative-form">
                <ImageFileDrop
                  label={tr("이미지 파일")}
                  accept={IMAGE_ACCEPT}
                  formats="PNG·JPEG·WebP·SVG"
                  limit={tr("이미지 20MB · SVG 256KiB 이하")}
                  disabled={busy}
                  onFile={(file) => void choose(file)}
                  onReject={reject}
                />
                {loading && (
                  <p role="status">
                    {tr("이미지 크기와 파일을 확인하고 있습니다.")}
                  </p>
                )}
                {error && (
                  <p className="image-upload-error" role="alert">
                    {tr(error)}
                  </p>
                )}
                {draft.image && (
                  <div className="image-upload-file-info">
                    <div>
                      <strong>{draft.image.fileName}</strong>
                      <span>
                        {draft.image.width} × {draft.image.height}px ·{" "}
                        {imageBytes(draft.image.bytes)}
                      </span>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={tr("선택한 파일 지우기")}
                      onClick={() => {
                        generation.current++;
                        if (draft.image) releaseImageFile(draft.image);
                        setDraft((old) => ({
                          ...old,
                          image: undefined,
                          file: undefined,
                        }));
                        setError("");
                        setLoading(false);
                      }}
                    >
                      <X size={16} />
                    </Button>
                  </div>
                )}
                <GraphicPropertyField
                  id="image-upload-name"
                  label={tr("이름")}
                  icon={Tag}
                >
                  {(control) => (
                    <InputGroupInput
                      {...control}
                      required
                      maxLength={120}
                      value={draft.title}
                      onChange={(event) =>
                        setDraft((old) => ({
                          ...old,
                          title: event.target.value,
                        }))
                      }
                    />
                  )}
                </GraphicPropertyField>
                <div className="creative-form-pair">
                  <GraphicPropertyField
                    id="image-upload-program"
                    label={tr("프로그램")}
                    icon={Tv}
                  >
                    {(control) => (
                      <select
                        {...control}
                        value={draft.program}
                        onChange={(event) =>
                          setDraft((old) => ({
                            ...old,
                            program: event.target.value,
                          }))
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
                    id="image-upload-scope"
                    label={tr("공유 범위")}
                    icon={Users}
                  >
                    {(control) => (
                      <select
                        {...control}
                        value={draft.scope}
                        onChange={(event) =>
                          setDraft((old) => ({
                            ...old,
                            scope: event.target
                              .value as ImageUploadDraft["scope"],
                          }))
                        }
                      >
                        <option value="private">{tr("나만 보기")}</option>
                        <option value="workspace">
                          {tr("워크스페이스 공유")}
                        </option>
                      </select>
                    )}
                  </GraphicPropertyField>
                </div>
                <GraphicPropertyField
                  id="image-upload-description"
                  label={tr("설명")}
                  icon={FileText}
                  multiline
                >
                  {(control) => (
                    <InputGroupTextarea
                      {...control}
                      rows={3}
                      maxLength={1200}
                      value={draft.description}
                      onChange={(event) =>
                        setDraft((old) => ({
                          ...old,
                          description: event.target.value,
                        }))
                      }
                    />
                  )}
                </GraphicPropertyField>
              </div>
              <ImageResolutionGuide image={draft.image} />
            </div>
          </fieldset>
          <p className="image-guide-note">
            {tr(
              "작은 사진도 등록할 수 있습니다. 업로드한 원본은 크기 변환 없이 보존합니다.",
            )}
          </p>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => changeOpen(false)}
            >
              {tr("취소")}
            </Button>
            <Button
              type="submit"
              disabled={!draft.image || !draft.title.trim() || loading || busy}
            >
              {tr("이미지 등록")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
