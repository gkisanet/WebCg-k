import type { ImageSource } from "@webcg/contracts";
import { ImagePlus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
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
import { tr, useLocale } from "../../i18n";
import {
  type GraphicApi,
  messageFor,
  type Page,
  RequestError,
  type StoredAsset,
} from "../../services/api";

type ImageAsset = Extract<StoredAsset, { kind: "image" }>;
type PhotoWriteCapability = "cuesheet.edit" | "playout.edit" | "draft.edit";

/** Private content always uses the scoped API; never attach credentials to descriptor URLs. */
export function CuePhoto({
  api,
  source,
  label,
}: {
  api: GraphicApi;
  source?: ImageSource;
  label: string;
}) {
  useLocale();
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const ref = source?.type === "asset" ? source.asset : undefined;
  const assetId = ref?.id,
    revision = ref?.revision;
  const allowed = api.allowed("asset.use");
  useEffect(() => {
    void attempt;
    setUrl("");
    setName("");
    setError("");
    if (!assetId || !revision || !allowed) return;
    const abort = new AbortController();
    let objectUrl = "";
    const path = `/assets/${encodeURIComponent(assetId)}/revisions/${revision}`;
    void Promise.all([
      api.request<StoredAsset>(path, { signal: abort.signal }),
      api.request<Blob>(`${path}/content`, { signal: abort.signal }, (r) =>
        r.blob(),
      ),
    ])
      .then(([record, blob]) => {
        if (abort.signal.aborted) return;
        const asset = api.asset(record);
        if (
          asset.kind !== "image" ||
          asset.id !== assetId ||
          asset.revision !== revision
        )
          throw new Error("invalid_response");
        objectUrl = URL.createObjectURL(blob);
        setName(asset.name);
        setUrl(objectUrl);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(messageFor(e));
      });
    return () => {
      abort.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [api, assetId, revision, allowed, attempt]);
  return (
    <figure className="connected-cue-photo">
      {url && allowed ? (
        <img
          src={url}
          alt={label}
          onError={() => {
            setUrl("");
            setError("사진을 표시할 수 없습니다.");
          }}
        />
      ) : (
        <span>
          {!source
            ? tr("선택 없음 · 게시본 기본값 사용")
            : !allowed
              ? tr("사진 열람 권한 없음")
              : source.type === "family"
                ? tr("해상도별 사진 · 그래픽 미리보기에서 확인")
                : error || tr("사진 확인 중…")}
        </span>
      )}
      {name && allowed && <figcaption>{name}</figcaption>}
      {error && allowed && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => retry((n) => n + 1)}
        >
          {tr("사진 다시 확인")}
        </Button>
      )}
    </figure>
  );
}

export function CuesheetImageField({
  api,
  label,
  required,
  source,
  selected,
  disabled,
  onChange,
  writeCapability = "cuesheet.edit",
}: {
  api: GraphicApi;
  label: string;
  required: boolean;
  source?: ImageSource;
  selected: boolean;
  disabled: boolean;
  onChange: (source?: ImageSource) => void;
  writeCapability?: PhotoWriteCapability;
}) {
  useLocale();
  const [open, setOpen] = useState(false);
  return (
    <section
      className="connected-cue-field"
      aria-label={tr("방송 사진 {{value0}}", { value0: label })}
    >
      <span>
        {label}
        {required ? tr(" · 필수") : ""}
      </span>
      <CuePhoto
        api={api}
        source={source}
        label={tr("{{value0}} 현재 사진", { value0: label })}
      />
      <div className="cue-image-actions">
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button
              type="button"
              variant="outline"
              disabled={
                disabled ||
                !api.allowed(writeCapability) ||
                !api.allowed("asset.use")
              }
            >
              <ImagePlus size={16} />
              {label}
              {tr(" 사진 ")}
              {selected ? tr("바꾸기") : tr("선택")}
            </Button>
          </DialogTrigger>
          {open && (
            <DialogContent className="cue-work-dialog connected-cue-image-dialog">
              <DialogHeader>
                <DialogTitle>
                  {tr("{{value0}} 방송 사진 선택", { value0: label })}
                </DialogTitle>
                <DialogDescription>
                  {tr("PNG·JPEG·WebP · 기존 보정 유지.{{value0}}{{value1}}", {
                    value0: " ",
                    value1:
                      writeCapability === "playout.edit"
                        ? tr(
                            "선택 후 오른쪽 패널에서 프로젝트에 사진을 적용하세요.",
                          )
                        : writeCapability === "draft.edit"
                          ? tr("적용 후 묶음을 새 버전으로 저장하세요.")
                          : tr("적용 후 항목을 저장하세요."),
                  })}
                </DialogDescription>
              </DialogHeader>
              <PhotoPicker
                api={api}
                disabled={disabled}
                writeCapability={writeCapability}
                apply={(asset) => {
                  if (
                    disabled ||
                    !api.allowed(writeCapability) ||
                    !api.allowed("asset.use")
                  )
                    return;
                  onChange({
                    type: "asset",
                    asset: { id: asset.id, revision: asset.revision },
                  });
                  setOpen(false);
                }}
                cancel={() => setOpen(false)}
              />
            </DialogContent>
          )}
        </Dialog>
        {selected && (
          <Button
            type="button"
            variant="ghost"
            disabled={disabled || !api.allowed(writeCapability)}
            onClick={() => {
              if (!disabled && api.allowed(writeCapability))
                onChange(undefined);
            }}
          >
            {tr("사진 선택 해제")}
          </Button>
        )}
      </div>
      <small className="connected-cue-hint">
        {tr("선택 해제 시 게시본의 기본 사진을 사용합니다.")}
      </small>
    </section>
  );
}

export function PhotoPicker({
  api,
  disabled,
  apply,
  cancel,
  writeCapability = "cuesheet.edit",
}: {
  api: GraphicApi;
  disabled: boolean;
  apply: (asset: ImageAsset) => void;
  cancel: () => void;
  writeCapability?: PhotoWriteCapability;
}) {
  useLocale();
  const [items, setItems] = useState<ImageAsset[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [candidate, setCandidate] = useState<ImageAsset | null>(null);
  const [loading, setLoading] = useState(false),
    [busy, setBusy] = useState(false);
  const [listError, setListError] = useState(""),
    [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const [pending, setPending] = useState<{ key: string; file: File } | null>(
    null,
  );
  const alive = useRef(false);
  const listTicket = useRef(0);
  const canSelect =
    !disabled && api.allowed("asset.use") && api.allowed(writeCapability);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const load = useCallback(
    async (after?: string, signal?: AbortSignal) => {
      const ticket = ++listTicket.current;
      setLoading(true);
      setListError("");
      try {
        const result = await api.request<Page<StoredAsset>>(
          `/assets?scope=workspace${after ? `&after=${encodeURIComponent(after)}` : ""}`,
          { signal },
        );
        if (!alive.current || signal?.aborted || ticket !== listTicket.current)
          return;
        const images = result.items
          .map((a) => api.asset(a))
          .filter(
            (a): a is ImageAsset =>
              a.kind === "image" && a.access.workspaceUsable,
          );
        setItems((old) =>
          after
            ? [...old, ...images.filter((a) => !old.some((b) => a.id === b.id))]
            : images,
        );
        setCursor(result.nextCursor);
      } catch (e) {
        if (alive.current && !signal?.aborted && ticket === listTicket.current)
          setListError(messageFor(e));
      } finally {
        if (alive.current && !signal?.aborted && ticket === listTicket.current)
          setLoading(false);
      }
    },
    [api],
  );
  useEffect(() => {
    void attempt;
    const abort = new AbortController();
    void load(undefined, abort.signal);
    return () => abort.abort();
  }, [load, attempt]);
  const upload = async (command: NonNullable<typeof pending>) => {
    if (
      !canSelect ||
      !api.allowed(writeCapability) ||
      !api.allowed("asset.use") ||
      !api.allowed("asset.upload") ||
      busy
    )
      return;
    setBusy(true);
    setError("");
    setPending(command);
    try {
      const asset = api.asset(
        await api.request<StoredAsset>(
          `/assets/images?scope=workspace&name=${encodeURIComponent(command.file.name.slice(0, 160))}`,
          {
            method: "POST",
            headers: {
              "Content-Type": command.file.type,
              "Idempotency-Key": command.key,
            },
            body: command.file,
          },
        ),
      );
      if (!alive.current) return;
      if (asset.kind !== "image" || !asset.access.workspaceUsable)
        throw new Error("invalid_response");
      setPending(null);
      setCandidate(asset);
      setItems((old) => [asset, ...old.filter((a) => a.id !== asset.id)]);
    } catch (e) {
      if (!alive.current) return;
      if (
        e instanceof RequestError &&
        [400, 403, 404, 409, 413, 415, 422].includes(e.status)
      )
        setPending(null);
      setError(messageFor(e));
      if (e instanceof RequestError && e.status === 403)
        void api.session.refreshAccess().catch(() => {});
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  return (
    <>
      <ImageFileDrop
        className="cue-image-file"
        title={tr("팀 사진 등록")}
        label={tr("팀 사진 등록")}
        accept="image/png,image/jpeg,image/webp"
        formats="PNG·JPEG·WebP"
        limit={tr("16MB 이하")}
        disabled={
          !canSelect || !api.allowed("asset.upload") || busy || !!pending
        }
        error={error}
        onReject={setError}
        onFile={(file) => {
          if (
            !["image/png", "image/jpeg", "image/webp"].includes(file.type) ||
            file.size < 1 ||
            file.size > 16 * 1024 * 1024
          ) {
            setError("PNG·JPEG·WebP 형식의 16MB 이하 파일을 선택하세요.");
            return;
          }
          void upload({ key: crypto.randomUUID(), file });
        }}
      />
      <p className="connected-cue-hint">
        {tr(
          "등록한 사진은 팀 자산에 저장됩니다. 취소해도 등록한 파일은 남으며,{{value0}}",
          {
            value0:
              writeCapability === "draft.edit"
                ? tr("묶음 반영은 별도 저장이 필요합니다.")
                : tr("큐시트 사진은 바뀌지 않습니다."),
          },
        )}
      </p>
      {busy && <p role="status">{tr("사진을 확인하고 등록하고 있습니다…")}</p>}
      {pending && !busy && (
        <Button
          type="button"
          variant="outline"
          disabled={!canSelect || !api.allowed("asset.upload")}
          onClick={() => void upload(pending)}
        >
          {tr("같은 사진 등록 요청 재시도")}
        </Button>
      )}
      <div className="connected-cue-photo-toolbar">
        <strong>{tr("팀 사진")}</strong>
        <Button
          type="button"
          variant="outline"
          disabled={loading || busy}
          onClick={() => retry((n) => n + 1)}
        >
          {tr("사진 목록 새로고침")}
        </Button>
      </div>
      {listError && <p role="alert">{listError}</p>}
      {loading && <p role="status">{tr("사진 목록을 불러오는 중…")}</p>}
      {!loading && !listError && !items.length && (
        <p>{tr("등록된 사진이 없습니다.")}</p>
      )}
      <fieldset
        className="connected-cue-photo-list"
        aria-label={tr("팀 사진 목록")}
      >
        {items.map((a) => (
          <Button
            key={a.id}
            type="button"
            variant={candidate?.id === a.id ? "default" : "outline"}
            aria-pressed={candidate?.id === a.id}
            disabled={!canSelect || busy || !!pending}
            onClick={() => {
              setCandidate(a);
              setError("");
            }}
          >
            <span>{a.name}</span>
            <small>
              {a.width} × {a.height}
            </small>
          </Button>
        ))}
      </fieldset>
      {cursor && (
        <Button
          type="button"
          variant="outline"
          disabled={loading || busy}
          onClick={() => void load(cursor)}
        >
          {tr("사진 더 보기")}
        </Button>
      )}
      {candidate && (
        <CuePhoto
          api={api}
          source={{
            type: "asset",
            asset: { id: candidate.id, revision: candidate.revision },
          }}
          label={tr("선택한 방송 사진")}
        />
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={cancel}>
          {tr("취소")}
        </Button>
        <Button
          type="button"
          disabled={!candidate || !canSelect || busy || !!pending}
          onClick={() => {
            if (
              candidate &&
              !disabled &&
              !busy &&
              !pending &&
              api.allowed(writeCapability) &&
              api.allowed("asset.use")
            )
              apply(candidate);
          }}
        >
          {tr("사진 적용")}
        </Button>
      </DialogFooter>
    </>
  );
}
