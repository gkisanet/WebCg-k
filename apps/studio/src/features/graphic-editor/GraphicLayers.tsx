import {
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Group,
  ImagePlus,
  Layers,
  Link2,
  Lock,
  RectangleEllipsis,
  Square,
  Type,
  Unlock,
} from "lucide-react";
import { type CSSProperties, useState } from "react";
import { tr, useLocale } from "../../i18n";
import type { GraphicDocument } from "./graphic-document";
import {
  groupDescendantIds,
  groupIsLocked,
  nodeIsLocked,
  selectedGraphicLeafIds,
} from "./graphic-groups";
import "./graphic-layers.css";

export function GraphicLayers({
  doc,
  ids,
  editable,
  select,
  onChange,
}: {
  doc: GraphicDocument;
  ids: string[];
  editable: boolean;
  select: (id: string, additive?: boolean, individual?: boolean) => void;
  onChange: (doc: GraphicDocument) => void;
}) {
  useLocale();
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const leaves = new Set(selectedGraphicLeafIds(doc, ids));
  const positions = new Map(
    doc.elements.map((node, index) => [node.id, index]),
  );
  const fieldsById = new Map((doc.fields ?? []).map((f) => [f.id, f]));
  const motionStepsByNode = new Map<
    string,
    { stepNumber: number; kind: "enter" | "change" | "exit" }[]
  >();
  (doc.motion?.steps ?? []).forEach((step, idx) => {
    for (const track of step.tracks) {
      const list = motionStepsByNode.get(track.nodeId) ?? [];
      list.push({ stepNumber: idx + 1, kind: track.kind });
      motionStepsByNode.set(track.nodeId, list);
    }
  });
  const render = (
    parent: string | undefined,
    depth: number,
    chain = new Set<string>(),
  ): React.ReactNode => {
    if (depth > 16) return null;
    const entries = [
      ...doc.elements
        .filter((node) => node.groupId === parent)
        .map((node) => ({
          kind: "node" as const,
          node,
          position: positions.get(node.id) ?? 0,
        })),
      ...doc.groups
        .filter((group) => group.groupId === parent && !chain.has(group.id))
        .map((group) => ({
          kind: "group" as const,
          group,
          position: Math.min(
            ...groupDescendantIds(doc, group.id).map(
              (id) => positions.get(id) ?? 0,
            ),
          ),
        })),
    ].sort((a, b) => b.position - a.position);
    return entries.map((entry) => {
      if (entry.kind === "group") {
        const group = entry.group;
        const kind = group.autoBox ? "자동 상자" : "일반 그룹";
        const parentLocked =
          !!group.groupId && groupIsLocked(doc, group.groupId);
        const locked = !!group.locked || parentLocked;
        const members = groupDescendantIds(doc, group.id);
        const selected =
          ids.includes(group.id) ||
          (members.length > 0 && members.every((id) => leaves.has(id)));
        const nested = new Set(chain);
        nested.add(group.id);
        return (
          <div
            key={group.id}
            className="ga-layer-group"
            data-group-id={group.id}
            data-selected={selected}
          >
            <div
              className="ga-group-header"
              style={{ paddingLeft: 8 + depth * 16 }}
              data-selected={selected}
            >
              <button
                type="button"
                className="ga-layer-toggle"
                aria-label={`${group.name} ${collapsed.includes(group.id) ? "펼치기" : "접기"}`}
                aria-expanded={!collapsed.includes(group.id)}
                title={`${group.name} ${collapsed.includes(group.id) ? "펼치기" : "접기"}`}
                onClick={() =>
                  setCollapsed((current) =>
                    current.includes(group.id)
                      ? current.filter((id) => id !== group.id)
                      : [...current, group.id],
                  )
                }
              >
                {collapsed.includes(group.id) ? (
                  <ChevronRight size={14} aria-hidden="true" />
                ) : (
                  <ChevronDown size={14} aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                className="ga-group-name"
                aria-label={tr("그룹 선택: {{value0}}", { value0: group.name })}
                aria-pressed={selected}
                title={`${kind}: ${group.name}`}
                aria-description={kind}
                onClick={(event) =>
                  select(
                    group.id,
                    event.ctrlKey || event.metaKey || event.shiftKey,
                    true,
                  )
                }
              >
                {group.autoBox ? (
                  <RectangleEllipsis size={15} aria-hidden="true" />
                ) : (
                  <Group size={15} aria-hidden="true" />
                )}
                <span>{group.name}</span>
              </button>
              <button
                type="button"
                className="ga-layer-control"
                data-active={!!group.hidden}
                aria-label={`${group.name} ${group.hidden ? "표시" : "숨기기"}`}
                title={`${group.name} ${group.hidden ? "표시" : "숨기기"}`}
                disabled={!editable || parentLocked}
                onClick={() =>
                  onChange({
                    ...doc,
                    groups: doc.groups.map((g) =>
                      g.id === group.id ? { ...g, hidden: !g.hidden } : g,
                    ),
                  })
                }
              >
                {group.hidden ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
              <button
                type="button"
                className="ga-layer-control"
                data-active={locked}
                aria-label={`${group.name} ${group.locked ? "잠금 해제" : "잠그기"}`}
                title={
                  parentLocked
                    ? tr("상위 그룹이 잠겨 있습니다")
                    : `${group.name} ${group.locked ? "잠금 해제" : "잠그기"}`
                }
                disabled={!editable || parentLocked}
                onClick={() =>
                  onChange({
                    ...doc,
                    groups: doc.groups.map((g) =>
                      g.id === group.id ? { ...g, locked: !g.locked } : g,
                    ),
                  })
                }
              >
                {locked ? <Lock size={14} /> : <Unlock size={14} />}
              </button>
            </div>
            {!collapsed.includes(group.id) && (
              <div
                className="ga-layer-children"
                style={
                  { "--guide-offset": `${16 + depth * 16}px` } as CSSProperties
                }
              >
                {render(group.id, depth + 1, nested)}
              </div>
            )}
          </div>
        );
      }
      const node = entry.node;
      const parentLocked = !!node.groupId && groupIsLocked(doc, node.groupId);
      return (
        <div
          key={node.id}
          className="ga-layer-row"
          data-grouped={!!node.groupId}
          data-selected={leaves.has(node.id)}
          data-selection={
            ids.includes(node.id)
              ? "direct"
              : leaves.has(node.id)
                ? "group"
                : "none"
          }
          style={{ paddingLeft: 8 + depth * 16 }}
        >
          <span className="ga-layer-toggle-space" aria-hidden="true" />
          <button
            type="button"
            className="ga-layer-name"
            aria-label={tr("레이어 선택: {{value0}}", { value0: node.name })}
            aria-pressed={leaves.has(node.id)}
            title={node.name || tr("이름 없는 요소")}
            onClick={(event) =>
              select(
                node.id,
                event.ctrlKey || event.metaKey || event.shiftKey,
                true,
              )
            }
          >
            {node.compound ? (
              <Layers size={15} />
            ) : node.type === "text" ? (
              <Type size={15} />
            ) : node.type === "rect" ? (
              <Square size={14} />
            ) : (
              <ImagePlus size={15} />
            )}
            <span>
              {node.compound && (
                <small>
                  {tr("결합 · {{value0}}개", {
                    value0: node.compound.sources.length,
                  })}
                </small>
              )}
              {node.name || tr("이름 없는 요소")}
            </span>
          </button>
          {(node.fieldId && fieldsById.has(node.fieldId)) ||
          motionStepsByNode.has(node.id) ? (
            <span className="ga-layer-badges" aria-hidden="true">
              {node.fieldId && fieldsById.has(node.fieldId) && (
                <span
                  className="ga-layer-link-badge"
                  title={tr("큐시트 입력 연결: {{value0}}", {
                    value0: fieldsById.get(node.fieldId)?.label ?? "",
                  })}
                >
                  <Link2 size={10} />
                </span>
              )}
              {(motionStepsByNode.get(node.id) ?? [])
                .slice(0, 2)
                .map((badge) => (
                  <span
                    key={`${badge.stepNumber}-${badge.kind}`}
                    className="ga-layer-step-badge"
                    data-kind={badge.kind}
                  >
                    {badge.stepNumber}
                  </span>
                ))}
            </span>
          ) : null}
          <button
            type="button"
            className="ga-layer-control"
            data-active={!!node.hidden}
            aria-label={`${node.name} ${node.hidden ? "표시" : "숨기기"}`}
            title={`${node.name} ${node.hidden ? "표시" : "숨기기"}`}
            disabled={!editable || parentLocked}
            onClick={() =>
              onChange({
                ...doc,
                elements: doc.elements.map((n) =>
                  n.id === node.id ? { ...n, hidden: !n.hidden } : n,
                ),
              })
            }
          >
            {node.hidden ? <EyeOff size={14} /> : <Eye size={14} />}
          </button>
          <button
            type="button"
            className="ga-layer-control"
            data-active={nodeIsLocked(doc, node)}
            aria-label={`${node.name} ${node.locked ? "잠금 해제" : "잠그기"}`}
            title={
              parentLocked
                ? tr("상위 그룹이 잠겨 있습니다")
                : `${node.name} ${node.locked ? "잠금 해제" : "잠그기"}`
            }
            disabled={!editable || parentLocked}
            onClick={() =>
              onChange({
                ...doc,
                elements: doc.elements.map((n) =>
                  n.id === node.id ? { ...n, locked: !n.locked } : n,
                ),
              })
            }
          >
            {nodeIsLocked(doc, node) ? (
              <Lock size={14} />
            ) : (
              <Unlock size={14} />
            )}
          </button>
        </div>
      );
    });
  };
  return (
    <section className="ga-layer-list" aria-label={tr("그래픽 레이어 목록")}>
      {render(undefined, 0)}
      {!doc.elements.length && (
        <p className="ga-empty">
          {tr("텍스트·사각형·이미지를 추가하거나 시작 구성을 선택하세요.")}
        </p>
      )}
    </section>
  );
}
