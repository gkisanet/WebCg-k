import { htmlFontBindingSchema } from "@webcg/contracts";
import { Type } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import type { HtmlDocument } from "../../features/html-editor/html-graphic-document";
import { tr, useLocale } from "../../i18n";
import { messageFor, type StoredAsset } from "../../services/api";
import { useWorkspaceApi } from "../context";
import { libraryPages } from "../library/library-api";

/** Opens on demand inside the existing tools; leaves the code/input/step panel layout intact. */
export function ConnectedHtmlFonts({
  doc,
  change,
  disabled,
  scope,
}: {
  doc: HtmlDocument;
  change: (doc: HtmlDocument) => void;
  disabled: boolean;
  scope: "private" | "workspace";
}) {
  useLocale();
  const api = useWorkspaceApi();
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false),
    [assets, setAssets] = useState<Extract<StoredAsset, { kind: "font" }>[]>(
      [],
    ),
    [query, setQuery] = useState(""),
    [error, setError] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    setAssets([]);
    setLoading(true);
    setError("");
    void libraryPages<StoredAsset>(
      api,
      "/assets?kind=font&scope=all",
      abort.signal,
      100,
    )
      .then((values) => {
        if (abort.signal.aborted) return;
        setLoading(false);
        setAssets(
          values
            .map((value) => api.asset(value))
            .filter(
              (a): a is Extract<StoredAsset, { kind: "font" }> =>
                a.kind === "font" &&
                (scope === "private" || a.access.workspaceUsable),
            ),
        );
      })
      .catch((e) => {
        if (!abort.signal.aborted) {
          setError(messageFor(e));
          setLoading(false);
        }
      });
    return () => abort.abort();
  }, [open, api, scope]);
  const filteredAssets = assets.filter((asset) =>
    asset.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
  );
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          ref={trigger}
          variant="ghost"
          aria-label={tr("서체 자산")}
          title={tr("HTML 서체 자산")}
        >
          <Type size={16} aria-hidden="true" />
          {tr(" 서체")}
        </Button>
      </DialogTrigger>
      <DialogContent
        className="cue-work-dialog hg-font-dialog"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          trigger.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{tr("HTML 서체 자산")}</DialogTitle>
          <DialogDescription>
            {tr(
              "등록한 파일을 이 그래픽에 고정합니다. 기본 서체는 전체 제작 영역에 적용하며, CSS에서 아래 이름을 사용해 요소별로 지정할 수 있습니다.",
            )}
          </DialogDescription>
        </DialogHeader>
        <Input
          aria-label={tr("HTML 서체 검색")}
          placeholder={tr("등록한 서체 검색")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {loading && <p role="status">{tr("등록한 서체를 가져오는 중…")}</p>}
        {error && <p role="alert">{tr(error)}</p>}
        <label>
          {tr("기본 서체")}
          <select
            aria-label={tr("HTML 기본 서체")}
            disabled={disabled}
            value={doc.defaultFont ?? ""}
            onChange={(e) =>
              change({ ...doc, defaultFont: e.target.value || undefined })
            }
          >
            <option value="">{tr("기본 SUIT")}</option>
            {(doc.fonts ?? []).map((f) => (
              <option key={f.family} value={f.family}>
                {assets.find((a) => a.id === f.font.id)?.name ?? f.font.id} ·{" "}
                {f.font.weight}
                {f.font.style === "italic" ? tr(" 기울임") : ""}
              </option>
            ))}
          </select>
        </label>
        <div className="hg-font-assets">
          {filteredAssets.map((asset) => {
            const family = `WebCGAsset-${asset.sha256}-${asset.descriptor.weight}-${asset.descriptor.style}`;
            const included = doc.fonts?.some((f) => f.family === family);
            return (
              <div key={asset.id} className="hg-font-row">
                <span>
                  {asset.name} · {asset.descriptor.weight}{" "}
                  {asset.descriptor.style === "italic"
                    ? tr("기울임")
                    : tr("보통")}
                  <small>
                    {asset.access.workspaceUsable
                      ? tr("팀 사용 가능")
                      : tr("개인용")}{" "}
                    · {asset.license}
                  </small>
                </span>
                <Button
                  variant="outline"
                  disabled={
                    disabled || included || (doc.fonts?.length ?? 0) >= 32
                  }
                  onClick={() => {
                    const binding = htmlFontBindingSchema.parse({
                      family,
                      font: asset.descriptor,
                      sha256: asset.sha256,
                      byteLength: asset.byteLength,
                    });
                    change({
                      ...doc,
                      fonts: [...(doc.fonts ?? []), binding],
                      defaultFont: family,
                    });
                  }}
                >
                  {included ? tr("포함됨") : tr("추가·기본 적용")}
                </Button>
              </div>
            );
          })}
          {!loading &&
            !error &&
            assets.length > 0 &&
            !filteredAssets.length && (
              <p role="status">{tr("검색 결과가 없습니다.")}</p>
            )}
          {!loading && !assets.length && !error && (
            <p>
              {tr(
                "등록한 폰트가 없으면 폰트 페이지에서 파일을 업로드하거나 준비된 서체를 등록하세요.",
              )}
            </p>
          )}
        </div>
        <p className="hg-muted">
          {tr(
            "개인 서체는 개인 원본에서 미리보기할 수 있습니다. 게시·팀 공유 창에서 함께 제공할 서체와 이용 권리를 확인합니다.",
          )}
        </p>
        <div className="hg-font-bindings">
          {(doc.fonts ?? []).map((f) => (
            <div key={f.family}>
              <Input
                aria-label={tr("CSS 서체 이름 {{value0}}", {
                  value0: f.font.id,
                })}
                readOnly
                value={f.family}
              />
              <Button
                variant="ghost"
                disabled={disabled}
                onClick={() =>
                  change({
                    ...doc,
                    fonts: doc.fonts?.filter((x) => x.family !== f.family),
                    defaultFont:
                      doc.defaultFont === f.family
                        ? undefined
                        : doc.defaultFont,
                  })
                }
              >
                {tr("서체 제거")}
              </Button>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
