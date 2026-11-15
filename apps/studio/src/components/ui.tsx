import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Inbox, SearchX } from "lucide-react";
import type { ComponentProps } from "react";
import { GraphicArtwork } from "../features/graphic-editor/GraphicArtwork";
import type { GraphicDocument } from "../features/graphic-editor/graphic-document";
import { GridPreview } from "../features/grid/GridPreview";
import { createGrid, type GridDocument } from "../features/grid/grid-model";
import { HtmlGraphicThumbnail } from "../features/html-editor/HtmlGraphicThumbnail";
import type { HtmlDocument } from "../features/html-editor/html-graphic-document";
import { tr, useLocale } from "../i18n";
import { pageById } from "../model";
import { Button } from "./ui/button";

export function PageLink({
  id,
  children,
  className,
  ...props
}: Omit<ComponentProps<"a">, "href" | "id"> & {
  id: string;
}) {
  useLocale();
  const page = pageById(id);
  return (
    <Link to={page.path} className={className} {...props}>
      {children ?? page.title}
    </Link>
  );
}
export { Status } from "./Status";
export function SectionTitle({
  title,
  id,
  count,
}: {
  title: string;
  id?: string;
  count?: number;
}) {
  useLocale();
  return (
    <div className="section-heading">
      <h2>
        {title}
        {count !== undefined && <span className="count">{count}</span>}
      </h2>
      {id && (
        <PageLink id={id} className="quiet-link">
          {tr("전체 보기 ")}
          <ArrowUpRight size={14} />
        </PageLink>
      )}
    </div>
  );
}
export function Empty({
  filtered = false,
  reset,
}: {
  filtered?: boolean;
  reset?: () => void;
}) {
  useLocale();
  const Icon = filtered ? SearchX : Inbox;
  return (
    <div className="empty-state">
      <Icon size={28} strokeWidth={1.3} />
      <h3>
        {filtered
          ? tr("검색 결과가 없습니다")
          : tr("아직 등록된 항목이 없습니다")}
      </h3>
      <p>
        {filtered
          ? tr("다른 검색어나 필터를 사용해 보세요.")
          : tr("등록한 항목이 이곳에 표시됩니다.")}
      </p>
      {reset && (
        <Button variant="outline" onClick={reset}>
          {tr("필터 초기화")}
        </Button>
      )}
    </div>
  );
}
export function GraphicPreview({
  variant = 0,
  title = "뉴스투데이",
  type = "graphics",
  grid,
  headline,
  imageSource,
  document,
  htmlDocument,
}: {
  variant?: number;
  title?: string;
  type?: string;
  grid?: GridDocument;
  headline?: string;
  imageSource?: string;
  document?: GraphicDocument;
  htmlDocument?: HtmlDocument;
}) {
  useLocale();
  if ((type === "html" || type === "bundles") && htmlDocument)
    return <HtmlGraphicThumbnail doc={htmlDocument} title={title} />;
  if ((type === "graphics" || type === "bundles") && document)
    return (
      <div className="graphic-document-preview">
        <GraphicArtwork document={document} title={title} />
      </div>
    );
  if (type === "fonts")
    return (
      <div
        className="font-preview"
        role="img"
        aria-label={tr("{{value0}} 서체 예시 미리보기", { value0: title })}
      >
        <span style={{ fontWeight: variant ? 700 : 400 }}>
          {tr("오늘을 전하는 글자")}
        </span>
        <small>{tr("가나다 Aa 0123456789")}</small>
      </div>
    );
  if (type === "grids")
    return <GridPreview grid={grid ?? createGrid()} title={title} />;
  if (type === "images")
    return imageSource ? (
      <div className="image-original-preview">
        <img
          src={imageSource}
          alt={tr("{{value0}} 이미지 미리보기", { value0: title })}
        />
      </div>
    ) : (
      <div
        className={`asset-preview asset-variant-${variant}`}
        role="img"
        aria-label={tr("{{value0}} 이미지 예시 미리보기", { value0: title })}
      >
        <div className="asset-sun" />
        <div className="asset-skyline">
          {[38, 65, 44, 87, 56, 72, 32].map((height) => (
            <i key={height} style={{ height: `${height}%` }} />
          ))}
        </div>
        <span>{title}</span>
        <small>{tr("이미지 예시")}</small>
      </div>
    );
  return (
    <div
      className={`graphic-preview visual-${variant}`}
      role="img"
      aria-label={tr("{{value0}} 예시 미리보기", { value0: title })}
    >
      <div className="preview-grid" />
      <span className="preview-brand">
        WCG <b>NEWS</b>
      </span>
      <div className="preview-orbit" />
      <div className="preview-orbit second" />
      {imageSource ? (
        <img className="cue-broadcast-image" src={imageSource} alt="" />
      ) : variant === 2 ? (
        <div className="chart-bars">
          {[40, 68, 52, 90, 74].map((h, i) => (
            <i key={h} style={{ height: `${h}%`, opacity: 0.5 + i / 10 }} />
          ))}
        </div>
      ) : (
        <div className="preview-title">
          <small>
            {variant === 1
              ? tr("사람과 이야기를 잇다")
              : tr("오늘을 보는 새로운 시선")}
          </small>
          <strong>{variant === 1 ? tr("함께 만드는 내일") : title}</strong>
          <span>SATURDAY · 09.26</span>
        </div>
      )}
      <div className="preview-caption">
        <b>{variant === 1 ? "INTERVIEW" : "HEADLINE"}</b>
        <span>
          {headline ??
            (variant === 2
              ? tr("한눈에 보는 오늘의 경제")
              : tr("우리의 일상, 그 안의 새로운 이야기"))}
        </span>
      </div>
    </div>
  );
}
