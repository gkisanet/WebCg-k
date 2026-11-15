import { Link } from "@tanstack/react-router";
import {
  ArrowLeft,
  ArrowUpRight,
  Bell,
  FileText,
  Globe,
  LockKeyhole,
  Maximize2,
  MessageSquare,
  PanelRight,
  Users,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { DetailDescription, DetailHint } from "../../components/DetailPanel";
import { GraphicPreview, Status } from "../../components/ui";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "../../components/ui/sheet";
import { tr, useLocale } from "../../i18n";
import type { Item, PageDef } from "../../model";
import { useMock } from "../../state";
import { ImageAssetEditDialog } from "../assets/ImageAssetEditDialog";
import { ImageAssetDetails } from "../assets/ImageAssetTools";
import { ResourceConversationSurface } from "../communication/ResourceConversationSurface";
import { BundleEdit } from "../cuesheet/CueLibrary";
import {
  bundleHtmlDocument,
  bundlePreviewDocument,
} from "../cuesheet/cue-library";
import { GraphicThemePreview } from "../graphic-editor/GraphicThemePreview";
import { refLabel, usePrograms } from "../program/program-data";
import {
  isFileResource,
  type ResourceInfo,
  resourceThreads,
  type ShareScope,
  shareLabels,
  useResourceInfo,
} from "./resources";

const shareIcons = {
  private: LockKeyhole,
  none: LockKeyhole,
  workspace: Users,
  all: Globe,
};

export function ResourceIndicators({
  page,
  item,
  info,
}: {
  page: PageDef;
  item: Item;
  info: ResourceInfo;
}) {
  useLocale();
  const ScopeIcon = shareIcons[info.scope];
  const threads = resourceThreads(page, item);
  return (
    <div className="resource-indicators">
      <span
        title={tr("공유 범위: {{value0}}", { value0: shareLabels[info.scope] })}
      >
        <ScopeIcon size={13} aria-hidden="true" />
        {tr(shareLabels[info.scope])}
      </span>
      <span title={info.description || tr("등록된 설명 없음")}>
        <FileText size={13} aria-hidden="true" />
        {info.description ? tr("설명") : tr("설명 없음")}
      </span>
      <span title={tr("관련 소통 {{value0}}건", { value0: threads.length })}>
        <MessageSquare size={13} aria-hidden="true" />
        <span className="sr-only">{tr("관련 소통")}</span>
        {threads.length}
      </span>
      {!info.seen && threads.length > 0 && (
        <span className="resource-unread" title={tr("새 알림 있음")}>
          <Bell size={12} aria-hidden="true" />
          <span className="sr-only">{tr("새 알림 있음")}</span>
        </span>
      )}
    </div>
  );
}

export function ResourceDetail({
  page,
  item,
  info,
  onChange,
  onClose,
  onRestoreFocus,
}: {
  page: PageDef;
  item: Item | undefined;
  info: ResourceInfo | undefined;
  onChange: (patch: Partial<ResourceInfo>) => void;
  onClose: () => void;
  onRestoreFocus: () => void;
}) {
  useLocale();
  const { person } = useMock();
  const { data, canDesign } = usePrograms();
  const [wide, setWide] = useState(
    () => matchMedia("(min-width: 1200px)").matches,
  );
  const heading = useRef<HTMLHeadingElement>(null);
  const previewButton = useRef<HTMLButtonElement>(null);
  const canManage = person.roles.some(
    (role) =>
      role === "design" ||
      role === "admin" ||
      (role === "production" && page.id === "images"),
  );
  useEffect(() => {
    const media = matchMedia("(min-width: 1200px)");
    const change = () => setWide(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  const selectedId = item?.id;
  useEffect(() => {
    if (selectedId && wide) heading.current?.focus({ preventScroll: true });
  }, [selectedId, wide]);
  if (!item || !info)
    return (
      <aside
        className="panel resource-detail-placeholder"
        aria-label={tr("상세 패널")}
      >
        <PanelRight size={28} strokeWidth={1.3} />
        <h2>{tr("상세 정보")}</h2>
        <p>{tr("항목을 선택하세요.")}</p>
      </aside>
    );
  const graphic =
    page.id === "graphics"
      ? data.graphics.find((g) => g.id === item.id)
      : undefined;
  const graphicPublication =
    page.id === "graphics"
      ? data.graphics.find((g) => g.id === item.id)?.publications.at(-1)
      : undefined;
  const threads = resourceThreads(page, item);
  const file = isFileResource(page);
  const bundle =
    page.id === "bundles"
      ? data.bundles?.find((b) => b.id === item.id)
      : undefined;
  const bundleRelease = bundle?.releases.at(-1);
  const bundleCue = bundle
    ? data.cues.find((c) => c.programId === bundle.programId)
    : undefined;
  const scopes: ShareScope[] = file
    ? info.scope === "private"
      ? ["private", "workspace"]
      : ["workspace"]
    : ["none", "workspace", "all"];
  const body = (
    <>
      <div className="resource-detail-heading">
        <div>
          <span>{page.title}</span>
          <h2 ref={heading} tabIndex={-1}>
            {item.title}
          </h2>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={tr("상세 패널 닫기")}
          onClick={() => {
            onClose();
            if (wide) onRestoreFocus();
          }}
        >
          <X size={16} />
        </Button>
      </div>
      <div className="resource-detail-body">
        {bundle && bundleRelease && (
          <section aria-label={tr("묶음 구성")}>
            <p>
              {tr("r{{value0}} · 그래픽 {{value1}}개", {
                value0: bundleRelease.revision,
                value1: bundleRelease.entries.length,
              })}
            </p>
            <ol>
              {bundleRelease.entries.map((entry) => (
                <li key={entry.id}>{refLabel(data, entry.ref)}</li>
              ))}
            </ol>
            {bundleCue &&
              (canDesign ||
                person.roles.some((role) =>
                  ["production", "editorial"].includes(role),
                )) && (
                <BundleEdit
                  bundle={bundle}
                  release={bundleRelease}
                  cue={bundleCue}
                />
              )}
          </section>
        )}
        {graphic ? (
          <GraphicThemePreview key={graphic.id} graphic={graphic} />
        ) : (
          <section
            className="resource-preview-section"
            aria-label={tr("미리보기")}
          >
            <GraphicPreview
              type={page.id}
              imageSource={item.imageAsset?.source}
              htmlDocument={
                page.id === "html"
                  ? data.htmlGraphics.find((g) => g.id === item.id)?.document
                  : page.id === "bundles"
                    ? bundleHtmlDocument(data, item.id)
                    : undefined
              }
              document={
                page.id === "graphics"
                  ? data.graphics.find((g) => g.id === item.id)?.document
                  : page.id === "bundles"
                    ? bundlePreviewDocument(data, item.id)
                    : undefined
              }
              grid={
                page.id === "grids"
                  ? data.grids.find((g) => g.id === item.id)?.grid
                  : undefined
              }
              variant={item.variant}
              title={page.id === "images" ? item.title : item.program}
            />
            <div className="resource-preview-caption">
              <span>
                {item.imageAsset && !item.imageAsset.example
                  ? tr("원본 미리보기")
                  : tr("예시 미리보기")}
              </span>
              <Dialog>
                <DialogTrigger asChild>
                  <Button
                    ref={previewButton}
                    variant="ghost"
                    size="icon-sm"
                    aria-label={tr("크게 보기")}
                    title={tr("크게 보기")}
                  >
                    <Maximize2 size={13} />
                  </Button>
                </DialogTrigger>
                <DialogContent
                  className="resource-preview-dialog"
                  onCloseAutoFocus={(event) => {
                    event.preventDefault();
                    previewButton.current?.focus();
                  }}
                  onEscapeKeyDown={(event) => event.stopPropagation()}
                >
                  <DialogHeader>
                    <DialogTitle>
                      {tr("{{value0}} 미리보기", { value0: item.title })}
                    </DialogTitle>
                    <DialogDescription>
                      {item.imageAsset && !item.imageAsset.example
                        ? tr("원본 미리보기")
                        : tr("예시 미리보기")}
                    </DialogDescription>
                  </DialogHeader>
                  <GraphicPreview
                    type={page.id}
                    imageSource={item.imageAsset?.source}
                    htmlDocument={
                      page.id === "html"
                        ? data.htmlGraphics.find((g) => g.id === item.id)
                            ?.document
                        : page.id === "bundles"
                          ? bundleHtmlDocument(data, item.id)
                          : undefined
                    }
                    document={
                      page.id === "graphics"
                        ? data.graphics.find((g) => g.id === item.id)?.document
                        : page.id === "bundles"
                          ? bundlePreviewDocument(data, item.id)
                          : undefined
                    }
                    grid={
                      page.id === "grids"
                        ? data.grids.find((g) => g.id === item.id)?.grid
                        : undefined
                    }
                    variant={item.variant}
                    title={page.id === "images" ? item.title : item.program}
                  />
                </DialogContent>
              </Dialog>
            </div>
          </section>
        )}
        {item.imageAsset && (
          <ImageAssetDetails key={item.id} image={item.imageAsset}>
            <ImageAssetEditDialog item={item} image={item.imageAsset} />
          </ImageAssetDetails>
        )}
        {!item.imageAsset && (
          <>
            <section className="resource-detail-section detail-setting-row">
              <label htmlFor="resource-share-scope">
                <Users size={15} />
                {tr("공유 범위")}
                <DetailHint label={tr("공유 범위 안내")}>
                  {" "}
                  <span>
                    {file
                      ? info.scope === "private"
                        ? tr(
                            "개인 자료입니다. 작업공간에 공유해 함께 사용할 수 있습니다.",
                          )
                        : tr("작업공간에서 함께 사용하는 자산입니다.")
                      : page.id === "graphics"
                        ? graphicPublication
                          ? tr(
                              "그래픽 게시 r{{value0}}의 사용 범위입니다. 수정 중인 원본은 포함하지 않습니다.",
                              { value0: graphicPublication.revision },
                            )
                          : tr(
                              "게시본을 만든 뒤 공유 범위를 지정할 수 있습니다.",
                            )
                        : tr(
                            "게시본 v{{value0}}의 사용 범위입니다. 수정 중인 원본은 포함하지 않습니다.",
                            { value0: item.variant + 1 },
                          )}
                  </span>
                  {info.scope === "all" && (
                    <p>
                      {tr("로그인한 다른 작업공간의 사용자가 볼 수 있습니다.")}
                    </p>
                  )}
                </DetailHint>
              </label>
              <select
                id="resource-share-scope"
                aria-label={tr("공유 범위")}
                value={info.scope}
                disabled={
                  !canManage ||
                  scopes.length === 1 ||
                  (page.id === "graphics" && !graphicPublication)
                }
                onChange={(event) =>
                  onChange({ scope: event.target.value as ShareScope })
                }
              >
                {scopes.map((scope) => (
                  <option key={scope} value={scope}>
                    {tr(shareLabels[scope])}
                  </option>
                ))}
              </select>
            </section>
            <DetailDescription value={info.description} editable={canManage}>
              <textarea
                id="resource-description"
                aria-label={tr("설명")}
                value={info.description}
                readOnly={!canManage}
                maxLength={1200}
                rows={4}
                placeholder={tr(
                  "사용 목적이나 작업 시 참고할 내용을 적어 주세요.",
                )}
                onChange={(event) =>
                  onChange({ description: event.target.value })
                }
              />
              <div className="resource-field-footer">
                <span>
                  {canManage
                    ? tr("목업에서 자동 반영")
                    : tr("설명과 공유 범위 열람")}
                </span>
                <span>{info.description.length} / 1,200</span>
              </div>
            </DetailDescription>
          </>
        )}
        <section className="resource-detail-section detail-conversation">
          <h3>
            <MessageSquare size={15} />
            {tr(" 소통")}{" "}
            <DetailHint label={tr("관련 소통 안내")}>
              {threads[0]?.title || tr("연결된 대화가 없습니다.")}
            </DetailHint>
          </h3>
          <Button
            asChild
            variant="ghost"
            size="sm"
            className="resource-conversation-link"
            aria-label={tr("관련 소통 보기")}
          >
            <Link
              to="/communication/"
              search={{ resourcePage: page.id, resource: item.id }}
            >
              {tr("{{value0}}{{value1}}건", {
                value0: !info.seen && threads.length ? tr("새 알림 · ") : "",
                value1: threads.length,
              })}
              <ArrowUpRight size={14} />
            </Link>
          </Button>
        </section>
      </div>
    </>
  );
  return wide ? (
    <aside
      id="resource-detail"
      className="panel resource-detail-panel"
      aria-label={tr("상세 패널")}
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          !event.defaultPrevented &&
          event.currentTarget.contains(event.target as Node)
        ) {
          event.stopPropagation();
          onClose();
          onRestoreFocus();
        }
      }}
    >
      {body}
    </aside>
  ) : (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        showCloseButton={false}
        id="resource-detail"
        side="right"
        className="resource-detail-sheet"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (!matchMedia("(min-width: 1200px)").matches) onRestoreFocus();
        }}
      >
        <SheetHeader className="sr-only">
          <SheetTitle>{item.title}</SheetTitle>
          <SheetDescription>
            {tr("미리보기, 공유 범위, 설명과 관련 소통")}
          </SheetDescription>
        </SheetHeader>
        {body}
      </SheetContent>
    </Sheet>
  );
}

export function ResourceConversation({
  page,
  item,
}: {
  page: PageDef;
  item: Item;
}) {
  useLocale();
  const { get, update } = useResourceInfo(page);
  const info = get(item);
  const threads = resourceThreads(page, item);
  useEffect(() => {
    if (!info.seen) update(item, { seen: true });
  }, [info.seen, item, update]);
  return (
    <ResourceConversationSurface
      context={{
        icon: <page.icon size={22} />,
        pageTitle: page.title,
        program: item.program,
        title: item.title,
        status: <Status>{item.status}</Status>,
      }}
      threads={threads}
      backLink={
        <Link to={page.path} search={{ item: item.id }}>
          <ArrowLeft size={15} />
          {tr("자료로 돌아가기")}
        </Link>
      }
    />
  );
}
