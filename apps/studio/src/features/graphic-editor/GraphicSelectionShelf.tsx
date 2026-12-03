import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignStartVertical,
  ClipboardPaste,
  Combine,
  Copy,
  Group,
  Paintbrush,
  Rows3,
  Split,
  Trash2,
  Ungroup,
} from "lucide-react";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import type {
  GraphicDocument,
  GraphicElement,
  GraphicGroup,
} from "./graphic-document";
import { flowSelectionError } from "./graphic-production";

const ALIGN_ACTIONS = [
  { mode: "left", name: "왼쪽 정렬", Icon: AlignStartVertical },
  { mode: "center", name: "가로 가운데 정렬", Icon: AlignCenterVertical },
  { mode: "right", name: "오른쪽 정렬", Icon: AlignEndVertical },
  { mode: "top", name: "위쪽 정렬", Icon: AlignStartHorizontal },
  { mode: "middle", name: "세로 가운데 정렬", Icon: AlignCenterHorizontal },
  { mode: "bottom", name: "아래쪽 정렬", Icon: AlignEndHorizontal },
] as const;

export type GraphicAlignMode = (typeof ALIGN_ACTIONS)[number]["mode"];

/**
 * Tier 4 Contextual Emergence:
 * 도형이 1개 이상 선택되었을 때만 우측 인스펙터 최상단에 나타나는 Figma형 정렬·구성 셸프.
 * 미선택 시 상단 툴바의 비활성 버튼 무덤을 없애고 시선을 작업 흐름에 맞춥니다.
 */
export function GraphicSelectionShelf({
  doc,
  ids,
  nodes,
  single,
  selectedGroup,
  editable,
  movable,
  styleAvailable,
  styleKind,
  onAlign,
  onDuplicate,
  onCopyStyle,
  onPasteStyle,
  onGroup,
  onUngroup,
  onFlow,
  onBoolean,
  onReleaseBoolean,
  onDelete,
}: {
  doc: GraphicDocument;
  ids: string[];
  nodes: GraphicElement[];
  single: GraphicElement | undefined;
  selectedGroup: GraphicGroup | undefined;
  editable: boolean;
  movable: boolean;
  styleAvailable: boolean;
  styleKind: GraphicElement["type"] | undefined;
  onAlign: (mode: GraphicAlignMode) => void;
  onDuplicate: () => void;
  onCopyStyle: () => void;
  onPasteStyle: () => void;
  onGroup: () => void;
  onUngroup: () => void;
  onFlow: () => void;
  onBoolean: () => void;
  onReleaseBoolean: () => void;
  onDelete: () => void;
}) {
  useLocale();
  if (ids.length === 0) return null;

  const canCopyStyle = nodes.length === 1 && nodes[0]?.type !== "image";
  const canPasteStyle =
    movable &&
    styleAvailable &&
    Boolean(styleKind) &&
    nodes.some((n) => n.type === styleKind);
  const canGroup = ids.length >= 2 && !selectedGroup;
  const canUngroup =
    Boolean(selectedGroup) || nodes.some((n) => Boolean(n.groupId));
  const canFlow = !flowSelectionError(doc, ids);

  return (
    <section
      className="ga-selection-shelf"
      aria-label={tr("선택 요소 정렬 및 구성")}
    >
      {/* 1행: 정렬 6종 (Quiet Icon Rail) */}
      <div className="ga-selection-align">
        {ALIGN_ACTIONS.map(({ mode, name, Icon }) => (
          <Button
            key={mode}
            variant="quiet"
            size="icon-xs"
            aria-label={tr(name)}
            title={tr(name)}
            disabled={!movable}
            onClick={() => onAlign(mode)}
          >
            <Icon size={15} />
          </Button>
        ))}
      </div>

      {/* 2행: 현재 선택에 유효한 구성·편집 동작만 맥락 출현 */}
      <div className="ga-selection-ops">
        <Button
          variant="quiet"
          size="icon-xs"
          aria-label={tr("선택 요소 복제")}
          title={tr("복제 (Ctrl+D)")}
          disabled={!movable}
          onClick={onDuplicate}
        >
          <Copy size={14} />
        </Button>

        {canCopyStyle && (
          <Button
            variant="quiet"
            size="icon-xs"
            aria-label={tr("스타일 복사")}
            title={tr("스타일 복사 (Ctrl+Alt+C)")}
            onClick={onCopyStyle}
          >
            <Paintbrush size={14} />
          </Button>
        )}

        {styleAvailable && (
          <Button
            variant="quiet"
            size="icon-xs"
            aria-label={tr("스타일 붙여넣기")}
            title={tr("스타일 붙여넣기 (Ctrl+Alt+V)")}
            disabled={!canPasteStyle}
            onClick={onPasteStyle}
          >
            <ClipboardPaste size={14} />
          </Button>
        )}

        <Button
          variant="quiet"
          size="icon-xs"
          aria-label={single?.compound ? tr("도형 결합 편집") : tr("도형 결합")}
          title={tr("도형 결합 · 합치기/빼기/교차/겹침 제외")}
          disabled={!editable || !ids.length}
          onClick={onBoolean}
        >
          <Combine size={15} />
        </Button>

        {single?.compound && (
          <Button
            variant="quiet"
            size="icon-xs"
            aria-label={tr("도형 결합 해제")}
            title={tr("원본 도형으로 결합 해제")}
            disabled={!movable}
            onClick={onReleaseBoolean}
          >
            <Split size={15} />
          </Button>
        )}

        {canGroup && (
          <Button
            variant="quiet"
            size="icon-xs"
            aria-label={tr("그룹 만들기")}
            title={tr("그룹 만들기 (Ctrl+G)")}
            disabled={!movable}
            onClick={onGroup}
          >
            <Group size={15} />
          </Button>
        )}

        {canUngroup && (
          <Button
            variant="quiet"
            size="icon-xs"
            aria-label={tr("그룹 해제")}
            title={tr("그룹 해제 (Ctrl+Shift+G)")}
            disabled={!movable}
            onClick={onUngroup}
          >
            <Ungroup size={15} />
          </Button>
        )}

        {canFlow && (
          <Button
            variant="quiet"
            size="icon-xs"
            aria-label={tr("가로 자동 배치 만들기")}
            title={tr("문구 길이에 맞춰 간격을 유지하는 가로 배치")}
            disabled={!movable}
            onClick={onFlow}
          >
            <Rows3 size={14} />
          </Button>
        )}

        <Button
          variant="quiet"
          size="icon-xs"
          className="ga-selection-delete"
          aria-label={tr("선택 요소 삭제")}
          title={tr("삭제 (Delete)")}
          disabled={!movable}
          onClick={onDelete}
        >
          <Trash2 size={14} />
        </Button>
      </div>
    </section>
  );
}
