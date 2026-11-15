import { useBlocker } from "@tanstack/react-router";
import { FileUp, Link, ShieldCheck, Type, Upload, Users } from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import {
  InputGroupInput,
  InputGroupTextarea,
} from "../../components/ui/input-group";
import { GraphicPropertyField } from "../../features/graphic-editor/GraphicPropertyField";
import { tr, useLocale } from "../../i18n";
import {
  type GraphicApi,
  messageFor,
  RequestError,
  type StoredAsset,
} from "../../services/api";

const fontMessage = (e: unknown) =>
  e instanceof RequestError && [415, 422].includes(e.status)
    ? "서버에서 폰트 파일을 확인하지 못했습니다. 손상되지 않은 WOFF2·WOFF·TTF·OTF 파일을 선택하세요."
    : messageFor(e);
type Pending = {
  key: string;
  file: File;
  name: string;
  license: string;
  source: string;
  scope: "workspace" | "private";
};
export function FontUploadDialog({
  api,
  onClose,
  onUploaded,
  onRestoreFocus,
}: {
  api: GraphicApi;
  onClose: () => void;
  onUploaded: (asset: StoredAsset) => void;
  onRestoreFocus: () => void;
}) {
  useLocale();
  useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const [file, setFile] = useState<File | null>(null),
    [name, setName] = useState(""),
    [license, setLicense] = useState(""),
    [source, setSource] = useState(""),
    [scope, setScope] = useState<"workspace" | "private">("workspace"),
    [rights, setRights] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [pending, setPending] = useState<Pending | null>(null),
    [phase, setPhase] = useState<"check" | "retry">("check");
  const id = useId();
  const active = useRef(true);
  useEffect(
    () => () => {
      active.current = false;
    },
    [],
  );
  const allowed = api.allowed("font.register") && api.allowed("asset.upload");
  const locked = busy || !!pending;
  useBlocker({
    shouldBlockFn: () =>
      locked ||
      (!!file &&
        !window.confirm("선택한 폰트 업로드를 취소하고 이동하시겠습니까?")),
    enableBeforeUnload: locked || !!file,
  });
  const accept = (value: StoredAsset) => {
    const asset = api.asset(value);
    if (
      asset.kind !== "font" ||
      !asset.sha256 ||
      !asset.fontInfo ||
      asset.descriptor.id !== asset.id ||
      asset.descriptor.revision !== asset.revision ||
      asset.descriptor.weight !== asset.fontInfo.weight ||
      asset.descriptor.style !== asset.fontInfo.style
    )
      throw Error("invalid_uploaded_font");
    if (
      !active.current ||
      !api.allowed("font.register") ||
      !api.allowed("asset.upload")
    )
      return;
    setPending(null);
    setFile(null);
    onUploaded(asset);
  };
  const send = async (command: Pending) => {
    const query = new URLSearchParams({
      name: command.name,
      license: command.license,
      source: command.source,
      scope: command.scope,
      rightsConfirmed: "true",
    });
    const value = await api.request<StoredAsset>(
      `/assets/fonts/upload?${query}`,
      {
        method: "POST",
        body: command.file,
        headers: {
          "Content-Type": "application/octet-stream",
          "Idempotency-Key": command.key,
        },
      },
    );
    accept(value);
  };
  const submit = async () => {
    if (
      locked ||
      !allowed ||
      !file ||
      !name.trim() ||
      !license.trim() ||
      !rights
    )
      return;
    setBusy(true);
    setError("");
    let command: Pending | null = null;
    try {
      if (file.size > 8 * 1024 * 1024)
        throw Error("폰트 파일은 8MB 이하여야 합니다.");
      if (source && (!source.startsWith("https://") || !URL.canParse(source)))
        throw Error("배포처 주소는 HTTPS 주소로 입력하세요.");
      await new FontFace("WebCG-upload-check", await file.arrayBuffer()).load();
      command = {
        key: crypto.randomUUID(),
        file,
        name: name.trim(),
        license: license.trim(),
        source,
        scope,
      };
      setPending(command);
      await send(command);
    } catch (e) {
      if (
        command &&
        !(
          e instanceof RequestError &&
          e.status >= 400 &&
          e.status < 500 &&
          ![401, 403].includes(e.status)
        )
      ) {
        setPhase("check");
        setError(
          "업로드 결과를 확인하지 못했습니다. 같은 요청의 결과를 확인하세요.",
        );
      } else {
        setPending(null);
        setError(
          e instanceof RequestError
            ? fontMessage(e)
            : command
              ? fontMessage(e)
              : "폰트 파일과 이용 정보를 확인하세요. " +
                (e instanceof Error ? e.message : ""),
        );
      }
    } finally {
      if (active.current) setBusy(false);
    }
  };
  const recover = async () => {
    if (!pending || busy || !allowed) return;
    setBusy(true);
    setError("");
    try {
      if (phase === "retry") await send(pending);
      else {
        const result = await api.request<
          { status: "committed"; result: StoredAsset } | { status: "unknown" }
        >(`/operations/asset.font.upload/${encodeURIComponent(pending.key)}`);
        if (result.status === "committed") accept(result.result);
        else if (result.status === "unknown") {
          setPhase("retry");
          setError(
            "서버에서 완료된 업로드를 찾지 못했습니다. 같은 요청으로 다시 시도하세요.",
          );
        } else throw Error("invalid_operation_response");
      }
    } catch (e) {
      setError(fontMessage(e));
      setPhase("check");
    } finally {
      if (active.current) setBusy(false);
    }
  };
  const close = () => {
    if (!locked) {
      active.current = false;
      onClose();
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        className="font-upload-dialog"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          onRestoreFocus();
        }}
        onEscapeKeyDown={(e) => {
          if (locked) e.preventDefault();
        }}
        onPointerDownOutside={(e) => {
          if (locked) e.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>{tr("폰트 업로드")}</DialogTitle>
          <DialogDescription>
            {tr(
              "사용 가능한 폰트를 등록합니다. 실제 파일의 서체 이름·굵기·스타일을 읽어 제작과 출력에 연결합니다.",
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="font-upload-fields creative-form">
          <GraphicPropertyField
            id={`${id}-file`}
            label={tr("폰트 파일")}
            icon={FileUp}
          >
            {(control) => (
              <InputGroupInput
                {...control}
                type="file"
                accept=".woff2,.woff,.ttf,.otf"
                disabled={locked}
                onChange={(e) => {
                  const f = e.target.files?.[0] ?? null;
                  setFile(f);
                  if (f && !name) setName(f.name.replace(/\.[^.]+$/, ""));
                  setError("");
                }}
              />
            )}
          </GraphicPropertyField>
          <small>{tr("WOFF2·WOFF·TTF·OTF / 한 파일당 8MB 이하")}</small>
          <div className="creative-form-pair">
            <GraphicPropertyField
              id={`${id}-name`}
              label={tr("표시 이름")}
              icon={Type}
            >
              {(control) => (
                <InputGroupInput
                  {...control}
                  value={name}
                  maxLength={160}
                  disabled={locked}
                  onChange={(e) => setName(e.target.value)}
                />
              )}
            </GraphicPropertyField>
            <GraphicPropertyField label={tr("이용 범위")} icon={Users}>
              {(control) => (
                <select
                  {...control}
                  value={scope}
                  disabled={locked}
                  onChange={(e) => setScope(e.target.value as typeof scope)}
                >
                  <option value="workspace">{tr("워크스페이스")}</option>
                  <option value="private">{tr("개인")}</option>
                </select>
              )}
            </GraphicPropertyField>
          </div>
          <GraphicPropertyField
            label={tr("라이선스·이용 조건")}
            icon={ShieldCheck}
            multiline
          >
            {(control) => (
              <InputGroupTextarea
                {...control}
                value={license}
                maxLength={2000}
                rows={3}
                disabled={locked}
                placeholder={tr("라이선스 이름과 방송·팀 사용 조건")}
                onChange={(e) => setLicense(e.target.value)}
              />
            )}
          </GraphicPropertyField>
          <GraphicPropertyField
            id={`${id}-source`}
            label={tr("공식 배포처")}
            icon={Link}
          >
            {(control) => (
              <InputGroupInput
                {...control}
                type="url"
                value={source}
                maxLength={2048}
                disabled={locked}
                placeholder={tr("https:// (선택)")}
                onChange={(e) => setSource(e.target.value)}
              />
            )}
          </GraphicPropertyField>
          <label className="font-upload-confirm">
            <input
              type="checkbox"
              checked={rights}
              disabled={locked}
              onChange={(e) => setRights(e.target.checked)}
            />
            {tr(
              "선택한 범위에서 방송 그래픽 제작·출력에 사용할 권리를 확인했습니다.",
            )}
          </label>
        </div>
        {error && <p role="alert">{tr(error)}</p>}
        <DialogFooter>
          <Button variant="outline" disabled={locked} onClick={close}>
            {tr("취소")}
          </Button>
          <Button
            disabled={
              busy ||
              !allowed ||
              (!pending &&
                (!file || !name.trim() || !license.trim() || !rights))
            }
            onClick={() => void (pending ? recover() : submit())}
          >
            <Upload size={16} />
            {busy
              ? tr("확인 중…")
              : pending
                ? phase === "check"
                  ? tr("결과 확인")
                  : tr("같은 요청 재시도")
                : tr("업로드")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
