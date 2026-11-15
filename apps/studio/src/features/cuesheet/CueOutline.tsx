import {
  ChevronDown,
  ChevronRight,
  FolderOpen,
  GripVertical,
  Layers,
  Monitor,
  MonitorOff,
} from "lucide-react";
import { type DragEvent, useId, useMemo, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import {
  type INode,
  TreeView,
  TreeViewItem,
} from "../../components/ui/tree-view";
import { formatLocale, tr, useLocale } from "../../i18n";
import type { Cue } from "../program/program-data";
import { cueBranch, indentCueBranch, placeCueBranch } from "./cue-tree";
import type { CueCommand } from "./cue-work";
import "./cue-outline.css";

export function cueKeyboardHelp(canGraphics: boolean) {
  return `방향키로 선택${canGraphics ? " · Tab 들여쓰기 · Shift+Tab 내어쓰기 · 그래픽 최대 3층" : ""} · Esc 상세로 이동`;
}

export function CueOutline({
  cue,
  selected,
  onSelect,
  closed,
  onClosed,
  canStructure,
  canGraphics,
  onCommand,
  onExit,
  describe,
  playoutStatus,
}: {
  cue: Pick<Cue, "id" | "sections" | "entries">;
  selected: string;
  onSelect: (id: string, detail?: boolean) => void;
  closed: string[];
  onClosed: (ids: string[]) => void;
  canStructure: boolean;
  canGraphics: boolean;
  onCommand: (command: CueCommand) => void;
  onExit: () => void;
  describe?: (entry: Cue["entries"][number]) => string;
  playoutStatus?: Record<
    string,
    { label: string; description: string; confirmed: boolean }
  >;
}) {
  useLocale();
  const helpId = useId();
  const rootId = `tree-root:${cue.id}`;
  const dragging = useRef<string | null>(null);
  const [drop, setDrop] = useState("");
  const sections = cue.sections ?? [];
  const nodes = useMemo<INode[]>(() => {
    const sectionIds = new Set(sections.map((s) => s.id));
    const parent = (e: Cue["entries"][number]) =>
      e.parentId ||
      (e.sectionId && sectionIds.has(e.sectionId) ? e.sectionId : rootId);
    const roots = [
      ...cue.entries.filter((e) => parent(e) === rootId).map((e) => e.id),
      ...sections.map((s) => s.id),
    ];
    return [
      { id: rootId, name: "큐시트", parent: null, children: roots },
      ...sections.map((s) => ({
        id: s.id,
        name: s.title,
        parent: rootId,
        isBranch: true,
        children: cue.entries
          .filter((e) => parent(e) === s.id)
          .map((e) => e.id),
      })),
      ...cue.entries.map((e) => ({
        id: e.id,
        name: e.headline || "문구 미입력",
        parent: parent(e),
        children: cue.entries
          .filter((c) => c.parentId === e.id)
          .map((c) => c.id),
      })),
    ];
  }, [cue.entries, sections, rootId]);
  const expanded = useMemo(() => {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    return nodes
      .filter((n) => {
        let ancestor = n.parent;
        while (ancestor !== null) {
          if (closed.includes(String(ancestor))) return false;
          ancestor = byId.get(ancestor)?.parent ?? null;
        }
        return (
          // The primitive also expands ancestors, including the hidden root.
          // Keep it controlled so a later text edit never collapses its descendants.
          n.id === rootId ||
          ((n.isBranch || n.children.length) && !closed.includes(String(n.id)))
        );
      })
      .map((n) => n.id);
  }, [nodes, rootId, closed]);
  const selection = useMemo(
    () => (selected && nodes.some((n) => n.id === selected) ? [selected] : []),
    [nodes, selected],
  );
  const treeRef = useRef<HTMLUListElement>(null);
  const structureKey = nodes.map((n) => `${n.id}:${n.parent}`).join("|");
  const focusNode = (id: string) =>
    requestAnimationFrame(() =>
      treeRef.current
        ?.querySelector<HTMLElement>(`[data-cue-select="${CSS.escape(id)}"]`)
        ?.closest<HTMLElement>('[role="treeitem"]')
        ?.focus(),
    );
  const finish = () => {
    dragging.current = null;
    setDrop("");
  };
  const placement = (event: DragEvent<HTMLElement>, id: string) => {
    const source = dragging.current;
    if (!source || source === id) return null;
    const fromSection = sections.some((s) => s.id === source);
    const toSection = sections.some((s) => s.id === id);
    if (fromSection && !toSection) return null;
    if (!fromSection && toSection) return "inside" as const;
    if (cueBranch(cue.entries, source).some((e) => e.id === id)) return null;
    const box = event.currentTarget.getBoundingClientRect();
    const ratio = (event.clientY - box.top) / box.height;
    if (!fromSection && ratio >= 0.3 && ratio <= 0.7)
      return placeCueBranch(cue, source, id, "inside")
        ? ("inside" as const)
        : null;
    return ratio < 0.5 ? ("before" as const) : ("after" as const);
  };
  if (!sections.length && !cue.entries.length)
    return (
      <div className="empty-state">
        <FolderOpen size={26} />
        <h3>{tr("등록된 섹션 없음")}</h3>
      </div>
    );
  return (
    <>
      <p id={helpId} className="sr-only">
        {cueKeyboardHelp(canGraphics)}
      </p>
      <TreeView
        key={structureKey}
        ref={treeRef}
        data={nodes}
        aria-label={tr("큐시트 항목 트리")}
        aria-describedby={helpId}
        className="cue-outline-tree"
        selectedIds={selection}
        expandedIds={expanded}
        togglableSelect={false}
        clickAction="SELECT"
        expandOnKeyboardSelect={false}
        onNodeSelect={({ element, isSelected }) => {
          if (isSelected && element.id !== selected)
            onSelect(String(element.id), false);
        }}
        onKeyDownCapture={(event) => {
          if (
            event.nativeEvent.isComposing ||
            event.nativeEvent.keyCode === 229
          )
            return;
          const target = event.target as HTMLElement;
          if (
            target.closest('input, textarea, select, [contenteditable="true"]')
          )
            return;
          const row = target.closest('[role="treeitem"]');
          const id =
            row?.querySelector<HTMLElement>("[data-cue-select]")?.dataset
              .cueSelect ??
            (row instanceof HTMLElement ? row.dataset.cueId : undefined);
          if (!id) return;
          const node = nodes.find((n) => n.id === id);
          const section = sections.some((s) => s.id === id);
          if (
            !event.altKey &&
            !event.ctrlKey &&
            !event.metaKey &&
            target === row
          ) {
            if (event.key === "Escape" && !event.shiftKey) {
              event.preventDefault();
              event.stopPropagation();
              onExit();
              return;
            }
            // Match v2: Tab edits hierarchy only on a tree row. Inputs and nested
            // controls retain browser focus traversal; Escape leaves the tree.
            if (event.key === "Tab" && (section ? canStructure : canGraphics)) {
              event.preventDefault();
              event.stopPropagation();
              if (section) return;
              const next = indentCueBranch(cue, id, event.shiftKey);
              if (!next) return;
              const reveal = new Set<string>();
              let item = next.find((e) => e.id === id);
              if (item?.sectionId) reveal.add(item.sectionId);
              while (item?.parentId) {
                reveal.add(item.parentId);
                item = next.find((e) => e.id === item?.parentId);
              }
              onClosed(closed.filter((c) => !reveal.has(c)));
              onSelect(id, false);
              onCommand({
                type: event.shiftKey ? "outdent-entry" : "indent-entry",
                id,
              });
              focusNode(id);
              return;
            }
          }
          if (
            event.altKey &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.shiftKey &&
            ["ArrowUp", "ArrowDown"].includes(event.key)
          ) {
            event.preventDefault();
            event.stopPropagation();
            if (section ? !canStructure : !canGraphics) return;
            onSelect(id, false);
            onCommand({
              type: section ? "move-section" : "move-entry",
              id,
              offset: event.key === "ArrowUp" ? -1 : 1,
            });
            focusNode(id);
            return;
          }
          if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
            return;
          if (["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
            event.preventDefault();
            event.stopPropagation();
            const visible: string[] = [];
            const visit = (parent: INode) => {
              for (const child of parent.children) {
                const item = nodes.find((n) => n.id === child);
                if (!item) continue;
                visible.push(String(child));
                if (expanded.includes(child)) visit(item);
              }
            };
            if (nodes[0]) visit(nodes[0]);
            const current = visible.indexOf(id);
            const target =
              event.key === "Home"
                ? visible[0]
                : event.key === "End"
                  ? visible.at(-1)
                  : visible[current + (event.key === "ArrowUp" ? -1 : 1)];
            if (target) {
              onSelect(target, false);
              focusNode(target);
            }
            return;
          }
          if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
            event.preventDefault();
            event.stopPropagation();
            if (event.key === "ArrowRight") {
              if (closed.includes(id)) onClosed(closed.filter((c) => c !== id));
              else if (node?.children[0]) {
                const child = String(node.children[0]);
                onSelect(child, false);
                focusNode(child);
              }
            } else if (
              (node?.isBranch || node?.children.length) &&
              !closed.includes(id)
            )
              onClosed([...closed, id]);
            else if (node?.parent && node.parent !== rootId) {
              onSelect(String(node.parent), false);
              focusNode(String(node.parent));
            }
          }
        }}
        nodeRenderer={({
          element,
          getNodeProps,
          level,
          isExpanded,
          isSelected,
          handleSelect,
        }) => {
          const id = String(element.id);
          const section = sections.find((s) => s.id === id);
          const entry = cue.entries.find((e) => e.id === id);
          const output =
            entry && playoutStatus && Object.hasOwn(playoutStatus, entry.id)
              ? playoutStatus[entry.id]
              : undefined;
          const canMove = section ? canStructure : canGraphics;
          const branch = !!section || element.children.length > 0;
          const name = section?.title ?? entry?.headline ?? "";
          const count = section
            ? cue.entries.filter((e) => e.sectionId === id).length
            : cueBranch(cue.entries, id).length - 1;
          const ancestors: INode[] = [];
          let parent = nodes.find((n) => n.id === element.parent);
          while (parent && parent.id !== rootId) {
            ancestors.unshift(parent);
            parent = nodes.find((n) => n.id === parent?.parent);
          }
          return (
            <TreeViewItem
              {...getNodeProps({ onClick: handleSelect })}
              data-cue-id={id}
              level={level}
              isSelected={isSelected}
              isBranch={branch}
              className={
                section
                  ? "cue-tree-section cue-work-section-row"
                  : "cue-tree-graphic cue-work-entry"
              }
              data-drop={
                drop.startsWith(`${id}:`)
                  ? drop.slice(id.length + 1)
                  : undefined
              }
              onDragOver={(event) => {
                const p = placement(event, id);
                if (!p) return;
                event.preventDefault();
                event.stopPropagation();
                setDrop(`${id}:${p}`);
              }}
              onDragLeave={(event) => {
                if (
                  !(event.relatedTarget instanceof Node) ||
                  !event.currentTarget.contains(event.relatedTarget)
                )
                  setDrop("");
              }}
              onDrop={(event) => {
                const p = placement(event, id);
                event.preventDefault();
                event.stopPropagation();
                if (p && dragging.current) {
                  onSelect(dragging.current, false);
                  onCommand({
                    type: "reorder",
                    id: dragging.current,
                    targetId: id,
                    placement: p,
                  });
                  onClosed(
                    closed.filter((c) => c !== id && c !== entry?.sectionId),
                  );
                }
                finish();
              }}
            >
              <span className="cue-tree-guides" aria-hidden="true">
                {ancestors.map((ancestor, index) => {
                  const child = ancestors[index + 1] ?? element;
                  const last = ancestor.children.at(-1) === child.id;
                  const elbow = index === ancestors.length - 1;
                  return elbow || !last ? (
                    <span
                      key={ancestor.id}
                      className="cue-tree-guide"
                      data-elbow={elbow || undefined}
                      data-last={last || undefined}
                      style={{ insetInlineStart: 24 + index * 22 }}
                    />
                  ) : null;
                })}
                {branch && isExpanded && element.children.length > 0 && (
                  <span
                    className="cue-tree-guide-stem"
                    style={{ insetInlineStart: 24 + (level - 1) * 22 }}
                  />
                )}
              </span>
              {branch ? (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="cue-tree-toggle"
                  tabIndex={-1}
                  aria-label={`${name} ${isExpanded ? "접기" : "펼치기"}`}
                  aria-expanded={isExpanded}
                  onClick={(event) => {
                    event.stopPropagation();
                    onClosed(
                      isExpanded
                        ? [...closed, id]
                        : closed.filter((c) => c !== id),
                    );
                  }}
                >
                  {isExpanded ? (
                    <ChevronDown size={15} />
                  ) : (
                    <ChevronRight size={15} />
                  )}
                </Button>
              ) : (
                <span className="cue-tree-chevron-space" />
              )}
              <button
                type="button"
                tabIndex={-1}
                className="cue-tree-select"
                data-cue-select={id}
                aria-label={`${section ? "섹션" : "그래픽"} ${name || "문구 미입력"}${output ? ` · ${output.description}` : ""}`}
                aria-pressed={isSelected}
                onClick={(event) => {
                  event.stopPropagation();
                  handleSelect(event);
                  onSelect(id, true);
                }}
              >
                {section ? (
                  <FolderOpen size={17} />
                ) : (
                  <span className="cue-work-order">
                    {String(
                      cue.entries.findIndex((e) => e.id === id) + 1,
                    ).padStart(2, "0")}
                  </span>
                )}
                <span className="cue-tree-label">
                  <strong>{name || tr("문구를 입력하세요")}</strong>
                  <small>
                    {section
                      ? tr("섹션 · 그래픽 {{value0}}개{{value1}}", {
                          value0: count,
                          value1: section.task ? tr(" · 작업 메모") : "",
                        })
                      : (describe?.(entry as Cue["entries"][number]) ??
                        (entry?.ref.kind === "html"
                          ? tr("HTML 그래픽")
                          : tr("방송 그래픽")))}
                  </small>
                  {entry?.modifiedAt && (
                    <small className="cue-item-modified">
                      {Object.keys(entry.adjustments ?? {}).length
                        ? tr("이번만 수정")
                        : tr("내용 수정")}{" "}
                      ·{" "}
                      {new Date(entry.modifiedAt).toLocaleTimeString(
                        formatLocale(),
                        {
                          hour: "2-digit",
                          minute: "2-digit",
                          hour12: false,
                        },
                      )}
                    </small>
                  )}
                  {output && (
                    <small
                      className="cue-tree-playout"
                      data-confirmed={output.confirmed || undefined}
                      title={output.description}
                    >
                      {output.confirmed ? (
                        <Monitor size={12} aria-hidden="true" />
                      ) : (
                        <MonitorOff size={12} aria-hidden="true" />
                      )}
                      {output.label}
                    </small>
                  )}
                </span>
                {!section && count > 0 && (
                  <span
                    className="cue-tree-count"
                    title={tr("하위 그래픽 {{value0}}개", { value0: count })}
                  >
                    <Layers size={13} />
                    {count}
                  </span>
                )}
              </button>
              {canMove && (
                <button
                  type="button"
                  tabIndex={-1}
                  className="cue-drag-handle"
                  data-cue-move={id}
                  draggable
                  aria-label={tr("{{value0}} 순서 끌기", {
                    value0: name || tr("그래픽"),
                  })}
                  title={tr("끌어서 이동 · Alt + 방향키")}
                  onClick={(event) => {
                    event.stopPropagation();
                    onSelect(id, false);
                  }}
                  onDragStart={(event) => {
                    dragging.current = id;
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", id);
                  }}
                  onDragEnd={finish}
                >
                  <GripVertical size={15} />
                </button>
              )}
            </TreeViewItem>
          );
        }}
      />
    </>
  );
}
