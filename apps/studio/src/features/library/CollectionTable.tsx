import type {
  OnChangeFn,
  PaginationState,
  SortingState,
} from "@tanstack/react-table";
import { ChevronRight } from "lucide-react";
import { useMemo } from "react";
import {
  displayBroadcastDate,
  itemBroadcastDate,
} from "../../components/broadcast-date";
import { GraphicPreview, Status } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import type { Item, PageDef } from "../../model";
import { useMock } from "../../state";
import { imageBytes } from "../assets/image-quality";
import { useCueReadiness } from "../cuesheet/cue-readiness";
import { referenceGraphicPreview } from "../graphic-editor/graphic-theme-preview";
import { type Cue, themeLabel, usePrograms } from "../program/program-data";
import { CollectionActions, type ManageHandler } from "./CollectionActions";
import {
  type CollectionFilters,
  type Column,
  useCollectionTableSurface,
} from "./CollectionTableSurface";
import { ResourceIndicators } from "./ResourceDetail";
import { ResourceEditorAction } from "./ResourceEditorAction";
import type { ResourceInfo } from "./resources";

export type { CollectionFilters, Column } from "./CollectionTableSurface";
export {
  CollectionPaginationSurface as CollectionPagination,
  CollectionTableSurface as CollectionTable,
  matchesFilters,
} from "./CollectionTableSurface";

const noCues: Cue[] = [];

export function useCollectionTable({
  page,
  items,
  selectedId,
  getInfo,
  onSelect,
  onEdit,
  onManage,
  archiveReason,
  filter,
  sorting,
  pagination,
  onSortingChange,
  onPaginationChange,
  customColumns,
}: {
  page: PageDef;
  items: Item[];
  selectedId?: string | null;
  getInfo: (item: Item) => ResourceInfo;
  onSelect: (item: Item) => void;
  onEdit?: (item: Item, opener: HTMLButtonElement | null) => void;
  onManage?: ManageHandler;
  archiveReason?: (item: Item) => string | null;
  filter: CollectionFilters;
  sorting: SortingState;
  pagination: PaginationState;
  onSortingChange: OnChangeFn<SortingState>;
  onPaginationChange: OnChangeFn<PaginationState>;
  customColumns?: Column[];
}) {
  useLocale();
  const { data } = usePrograms();
  const { workspace } = useMock();
  const visual = page.kind === "visual";
  const cuePage = page.id === "cuesheets";
  const preparation = useCueReadiness(cuePage ? data.cues : noCues);
  const programsPage = page.id === "programs";
  const projects = data.projects;
  const value = (item: Item, id: string): string => {
    const cue = data.cues.find((c) => c.id === item.id);
    switch (id) {
      case "name":
        return item.title;
      case "resolution":
        return item.imageAsset
          ? String(item.imageAsset.width * item.imageAsset.height).padStart(
              12,
              "0",
            )
          : "";
      case "fileSize":
        return String(item.imageAsset?.bytes ?? 0).padStart(12, "0");
      case "program":
        return page.id === "members" ? item.owner : item.program;
      case "owner":
        return page.id === "members" ? workspace.name : item.owner;
      case "airDate":
        return cue?.workflow.airDate ?? "미정";
      case "broadcastDate":
        return itemBroadcastDate(item) || "9999";
      case "content":
        return cue?.workflow.content ?? "미정";
      case "design":
        return cue?.workflow.design ?? "미정";
      case "preparation":
        return preparation.get(item.id)?.status ?? "확인 필요";
      case "playout": {
        const linked = projects.filter(
          (p) => !p.archivedAt && p.source?.cueId === cue?.id,
        );
        return cue?.status === "방송 완료"
          ? "방송 완료"
          : linked.some((p) => p.status === "송출 중")
            ? "송출 중"
            : linked.some((p) => p.status === "리허설")
              ? "리허설"
              : linked.length
                ? "준비 중"
                : "준비 전";
      }
      case "theme":
        return themeLabel(
          data,
          data.programs.find((p) => p.id === item.id)?.defaultTheme ?? null,
        );
      case "outlet":
        return projects.find((p) => p.id === item.id)?.outlet ?? "미지정";
      case "time":
        return projects.find((p) => p.id === item.id)?.time ?? "미정";
      case "changed": {
        const [day, time = "00:00"] = item.date.split(" ");
        const order =
          day === "방금" ? 3 : day === "오늘" ? 2 : day === "어제" ? 1 : 0;
        return `${order} ${time}`;
      }
      default:
        return item.status;
    }
  };
  const columns: Column[] = [
    {
      id: "name",
      label: cuePage ? "회차" : programsPage ? "프로그램" : "이름",
      width: visual ? 230 : 200,
      render: (item) => (
        <button
          type="button"
          className="table-title"
          aria-label={item.title}
          data-resource-id={item.id}
          aria-pressed={
            visual || cuePage || page.id === "playout"
              ? selectedId === item.id
              : undefined
          }
          onClick={() => onSelect(item)}
        >
          {visual ? (
            <span className="table-thumbnail">
              <GraphicPreview
                type={page.id}
                imageSource={item.imageAsset?.source}
                htmlDocument={
                  page.id === "html"
                    ? data.htmlGraphics.find((g) => g.id === item.id)?.document
                    : undefined
                }
                document={
                  page.id === "graphics"
                    ? referenceGraphicPreview(data, item.id)?.document
                    : undefined
                }
                grid={
                  page.id === "grids"
                    ? data.grids.find((g) => g.id === item.id)?.grid
                    : undefined
                }
                title={page.id === "images" ? item.title : item.program}
                variant={
                  page.id === "graphics"
                    ? (referenceGraphicPreview(data, item.id)?.variant ??
                      item.variant)
                    : item.variant
                }
              />
            </span>
          ) : (
            <span className={`table-icon tone-${item.variant}`}>
              <page.icon size={17} />
            </span>
          )}
          <strong>{item.title}</strong>
          {item.archivedAt && (
            <span className="archived-badge">{tr("보관됨")}</span>
          )}
        </button>
      ),
    },
  ];
  if (page.id === "images")
    columns.push(
      {
        id: "resolution",
        get label() {
          return tr("해상도");
        },
        width: 130,
        render: (item) =>
          item.imageAsset
            ? `${item.imageAsset.width} × ${item.imageAsset.height}`
            : "—",
      },
      {
        id: "fileSize",
        get label() {
          return tr("파일 크기");
        },
        width: 95,
        render: (item) =>
          item.imageAsset ? imageBytes(item.imageAsset.bytes) : "—",
      },
    );
  if (!programsPage)
    columns.push({
      id: "program",
      label: page.id === "members" ? "업무 역할" : "프로그램",
      width: 106,
      render: (item) => (page.id === "members" ? item.owner : item.program),
    });
  columns.push({
    id: "owner",
    label: page.id === "members" ? "작업공간" : "담당자",
    width: page.id === "members" ? 110 : 76,
    render: (item) => (page.id === "members" ? workspace.name : item.owner),
  });
  if (cuePage) {
    columns.push({
      id: "preparation",
      get label() {
        return tr("그래픽 준비");
      },
      width: 120,
      render: (item) => {
        const result = preparation.get(item.id);
        return result ? (
          <div className="cue-preparation-cell">
            <Status>{result.status}</Status>
            <small>
              {result.ready}/{result.total}
            </small>
          </div>
        ) : (
          "확인 필요"
        );
      },
    });
    columns.push({
      id: "airDate",
      get label() {
        return tr("방송 일시");
      },
      width: 114,
      render: (item) => {
        const [date, time] = (
          data.cues.find((cue) => cue.id === item.id)?.workflow.airDate ??
          "미정"
        ).split(" · ");
        return (
          <span className="table-air-date">
            {date}
            {time && <small>{time}</small>}
          </span>
        );
      },
    });
    columns.push({
      id: "content",
      get label() {
        return tr("내용");
      },
      width: 84,
      render: (item) => (
        <Status>
          {data.cues.find((cue) => cue.id === item.id)?.workflow.content ??
            tr("미정")}
        </Status>
      ),
    });
    columns.push({
      id: "design",
      get label() {
        return tr("디자인");
      },
      width: 76,
      render: (item) => (
        <Status>
          {data.cues.find((cue) => cue.id === item.id)?.workflow.design ??
            tr("미정")}
        </Status>
      ),
    });
    columns.push({
      id: "playout",
      get label() {
        return tr("송출");
      },
      width: 86,
      render: (item) => <Status>{value(item, "playout")}</Status>,
    });
  } else {
    columns.push({
      id: "status",
      get label() {
        return tr("상태");
      },
      width: 96,
      render: (item) => <Status>{item.status}</Status>,
    });
    if (programsPage)
      columns.push({
        id: "theme",
        get label() {
          return tr("기본 디자인 테마");
        },
        width: 154,
        render: (item) =>
          themeLabel(
            data,
            data.programs.find((p) => p.id === item.id)?.defaultTheme ?? null,
          ),
      });
    if (page.id === "playout") {
      columns.push({
        id: "broadcastDate",
        get label() {
          return tr("방송 일자");
        },
        width: 115,
        render: (item) => displayBroadcastDate(itemBroadcastDate(item)),
      });
      columns.push({
        id: "outlet",
        get label() {
          return tr("송출매체");
        },
        width: 100,
        render: (item) =>
          projects.find((p) => p.id === item.id)?.outlet ?? "미지정",
      });
      columns.push({
        id: "time",
        get label() {
          return tr("송출 시간");
        },
        width: 126,
        render: (item) =>
          projects.find((p) => p.id === item.id)?.time ?? "미정",
      });
    }
    columns.push({
      id: "changed",
      get label() {
        return tr("최근 변경");
      },
      width: 110,
      render: (item) => item.date,
    });
    if (visual)
      columns.push({
        id: "sharing",
        get label() {
          return tr("공유·소통");
        },
        width: 160,
        render: (item) => (
          <ResourceIndicators page={page} item={item} info={getInfo(item)} />
        ),
      });
  }
  columns.push({
    id: "open",
    get label() {
      return tr("상세");
    },
    width: onEdit ? 92 : 56,
    render: (item) => (
      <div className="collection-row-actions">
        <Button
          variant="ghost"
          size="icon"
          aria-label={tr("{{value0}} 상세", { value0: item.title })}
          onClick={() => onSelect(item)}
        >
          <ChevronRight size={16} />
        </Button>
        {onEdit && (
          <CollectionActions
            item={item}
            onEdit={onEdit}
            onManage={onManage}
            archiveReason={archiveReason?.(item)}
          />
        )}
      </div>
    ),
  });
  // Font readiness changes derived accessors even when source items are unchanged.
  const tableItems = useMemo(
    () => (cuePage && preparation.size ? [...items] : items),
    [cuePage, items, preparation],
  );
  if (["graphics", "html", "grids"].includes(page.id))
    columns.push({
      id: "editor",
      get label() {
        return tr("편집");
      },
      width: 44,
      render: (item) => <ResourceEditorAction pageId={page.id} id={item.id} />,
    });
  return useCollectionTableSurface({
    items: tableItems,
    customColumns: customColumns ?? columns,
    value,
    filter,
    sorting,
    pagination,
    onSortingChange,
    onPaginationChange,
  });
}
