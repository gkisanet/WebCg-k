import { Link } from "@tanstack/react-router";
import {
  type GraphicPublication,
  parseGraphicPublication,
} from "@webcg/contracts";
import { X } from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { DetailHint } from "../../components/DetailPanel";
import { UsagePreview } from "../../components/UsagePreview";
import { Button } from "../../components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "../../components/ui/sheet";
import { tr, useLocale } from "../../i18n";
import { messageFor } from "../../services/api";
import { newUsage } from "../../services/usage";
import { useWorkspaceApi } from "../context";
import { GlobalShareControl } from "../library/GlobalSharing";
import { ResourceProvenance } from "../library/ResourceProvenance";

/** A shared immutable publication is readable without opening its private source. */
export function GraphicPublicationDetail({
  id,
  revision,
  close,
  restoreFocus,
}: {
  id: string;
  revision: number;
  close: () => void;
  restoreFocus: () => void;
}) {
  useLocale();
  const api = useWorkspaceApi(),
    auth = useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const [publication, setPublication] = useState<GraphicPublication | null>(
      null,
    ),
    [error, setError] = useState(""),
    [attempt, retry] = useState(0);
  const [wide, setWide] = useState(
    () => matchMedia("(min-width: 1200px)").matches,
  );
  useEffect(() => {
    const media = matchMedia("(min-width: 1200px)"),
      change = () => setWide(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  useEffect(() => {
    void attempt;
    const abort = new AbortController();
    setPublication(null);
    setError("");
    if (!id || !Number.isSafeInteger(revision) || revision < 1) {
      setError("게시본 주소를 확인하지 못했습니다.");
      return;
    }
    void api
      .request(
        `/publications/${encodeURIComponent(id)}/revisions/${revision}`,
        { signal: abort.signal },
      )
      .then((value) => {
        if (abort.signal.aborted || api.session.snapshot() !== auth) return;
        const pub = parseGraphicPublication(value);
        if (
          pub.workspaceId !== api.workspace ||
          pub.definition.id !== id ||
          pub.definition.revision !== revision
        )
          throw Error("게시본 버전을 확인하지 못했습니다.");
        setPublication(pub);
      })
      .catch((e) => {
        if (!abort.signal.aborted && api.session.snapshot() === auth)
          setError(messageFor(e));
      });
    return () => abort.abort();
  }, [api, auth, id, revision, attempt]);
  const pubs = useMemo(
    () => new Map(publication ? [[`${id}@${revision}`, publication]] : []),
    [publication, id, revision],
  );
  const blocks = useMemo(
    () =>
      publication
        ? [
            {
              id: "publication-detail",
              usage: newUsage(
                "publication-detail",
                api.workspace,
                publication,
                "publication-detail",
                publication.metadata.title,
              ),
            },
          ]
        : [],
    [publication, api.workspace],
  );
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (wide && publication) heading.current?.focus();
  }, [wide, publication]);
  const title = publication?.metadata.title ?? "게시본";
  const body = (
    <>
      <div className="resource-detail-heading">
        <div>
          <span>
            {tr("워크스페이스 게시본 r{{value0}}", { value0: revision })}
          </span>
          <h2 ref={heading} tabIndex={-1}>
            {title}
          </h2>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={tr("상세 패널 닫기")}
          onClick={() => {
            close();
            if (wide) restoreFocus();
          }}
        >
          <X size={16} />
        </Button>
      </div>
      <div className="resource-detail-body">
        <ResourceProvenance kind="graphic" id={id} revision={revision} />
        <GlobalShareControl
          kind="graphic"
          id={id}
          revision={revision}
          title={title}
        />
        {publication ? (
          <>
            <section
              className="resource-preview-section"
              aria-label={tr("게시본 미리보기")}
            >
              <UsagePreview
                api={api}
                blocks={blocks}
                publications={pubs}
                label={tr("고정 게시본 미리보기")}
              />
            </section>
            <section className="resource-detail-section">
              <h3>
                {tr("게시 정보")}{" "}
                <DetailHint label={tr("게시본 안내")}>
                  {tr(
                    "팀에서 사용하는 고정본이며 게시된 기본값으로 표시합니다. 필수 입력이 있는 그래픽은 큐시트에서 값을 입력한 뒤 미리볼 수 있습니다.",
                  )}
                </DetailHint>
              </h3>
              <p>
                {tr(
                  "게시 버전 r{{value0}} · {{value1}} ×{{value2}}{{value3}}",
                  {
                    value0: revision,
                    value1: publication.definition.base.width,
                    value2: " ",
                    value3: publication.definition.base.height,
                  },
                )}
              </p>
            </section>
            <section className="resource-detail-section detail-conversation">
              <h3>{tr("소통")}</h3>
              <Button variant="ghost" size="sm" asChild>
                <Link
                  to="/communication/"
                  search={{
                    workspace: api.workspace,
                    resourcePage: "graphics",
                    resource: id,
                    source: "publication",
                    revision: String(revision),
                  }}
                >
                  {tr("관련 소통 보기")}
                </Link>
              </Button>
            </section>
          </>
        ) : (
          <div>
            <p role={error ? "alert" : "status"}>
              {error || tr("게시본을 확인하는 중…")}
            </p>
            <Button variant="outline" onClick={() => retry((n) => n + 1)}>
              {tr("다시 확인")}
            </Button>
          </div>
        )}
      </div>
    </>
  );
  return wide ? (
    <aside
      className="panel resource-detail-panel"
      aria-label={tr("게시본 상세 패널")}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.defaultPrevented) {
          e.stopPropagation();
          close();
          restoreFocus();
        }
      }}
    >
      {body}
    </aside>
  ) : (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <SheetContent
        side="right"
        className="resource-detail-sheet"
        showCloseButton={false}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          restoreFocus();
        }}
      >
        <SheetHeader className="sr-only">
          <SheetTitle>{tr("{{value0}} 게시본", { value0: title })}</SheetTitle>
          <SheetDescription>
            {tr("고정 게시본의 미리보기와 관련 소통")}
          </SheetDescription>
        </SheetHeader>
        {body}
      </SheetContent>
    </Sheet>
  );
}
