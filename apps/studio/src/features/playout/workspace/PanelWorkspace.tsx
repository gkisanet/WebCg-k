import {
  Columns2,
  Maximize2,
  MoreHorizontal,
  PanelLeftClose,
  Shrink,
} from "lucide-react";
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "../../../components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../../components/ui/dropdown-menu";
import { Tabs, TabsList, TabsTrigger } from "../../../components/ui/tabs";
import { tr, useLocale } from "../../../i18n";
import { ResizeHandle } from "../ResizeHandle";
import {
  canPlacePanel,
  groupIds,
  groupNames,
  moveWorkspacePanel,
  type PanelLayout,
  type PanelRect,
  panelIds,
  resolveWorkspace,
  type WorkspaceGroup,
  type WorkspacePanel,
  workspacePanels,
} from "./workspace-layout";
import "./panel-workspace.css";

const rectStyle = (rect: PanelRect): CSSProperties => ({
  left: rect.x,
  top: rect.y,
  width: rect.width,
  height: rect.height,
});

/** Stable sibling panel hosts: changing tabs, groups or size never reparents children. */
export function PanelWorkspace({
  layout,
  change,
  panels,
  monitors,
  floatingControls,
  labels = {},
  resizeLabel = tr("모니터와 작업 영역 높이 조절"),
}: {
  layout: PanelLayout;
  change: (next: PanelLayout) => void;
  panels: Partial<Record<WorkspacePanel, ReactNode>>;
  monitors: ReactNode;
  floatingControls?: { panel: WorkspacePanel; content: ReactNode };
  labels?: Partial<Record<WorkspacePanel, string>>;
  resizeLabel?: string;
}) {
  useLocale();
  const root = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [expanded, setExpanded] = useState<WorkspacePanel | null>(null);
  const [dragging, setDragging] = useState<WorkspacePanel | null>(null);
  const [over, setOver] = useState<WorkspaceGroup | null>(null);
  const nextFocus = useRef<WorkspacePanel | null>(null);
  const prefix = useId();
  const label = (id: WorkspacePanel) => labels[id] ?? workspacePanels[id].label;
  useEffect(() => {
    void layout.panels;
    setExpanded(null);
  }, [layout.panels]);
  useEffect(() => {
    const node = root.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      setSize((old) =>
        old.width === width && old.height === height ? old : { width, height },
      );
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const resolved = resolveWorkspace(layout, size.width, size.height, expanded);
  const latestLayout = useRef(layout);
  latestLayout.current = layout;
  const visible = new Map(
    resolved.groups.map((group) => [group.active, group]),
  );
  const floatingGroup = floatingControls
    ? visible.get(floatingControls.panel)
    : undefined;
  const minimumWidth = (id: WorkspaceGroup) =>
    Math.max(
      240,
      ...(resolved.groups.find((group) => group.id === id)?.panels ?? []).map(
        (panel) => workspacePanels[panel].minWidth,
      ),
    );
  const splitSide = resolved.groups.some(
    (group) =>
      ["leftLower", "rightLower"].includes(group.id) &&
      resolved.groups.some(
        (other) => other.id === group.id.replace("Lower", ""),
      ),
  );
  const focusTab = (id: WorkspacePanel) => {
    const target = root.current?.querySelector<HTMLButtonElement>(
      `[data-workspace-tab="${id}"]`,
    );
    (target ?? root.current)?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    if (nextFocus.current) {
      focusTab(nextFocus.current);
      nextFocus.current = null;
    } else if (root.current?.contains(document.activeElement)) {
      const focused =
        document.activeElement?.closest<HTMLElement>("[data-panel-body]");
      if (focused?.hidden) focusTab(layout.focus);
    }
  });
  const move = (id: WorkspacePanel, group: WorkspaceGroup | "hidden") => {
    const next = moveWorkspacePanel(layout, id, group);
    if (next === layout) return;
    setExpanded(null);
    nextFocus.current = group === "hidden" ? null : id;
    change(next);
    if (group === "hidden") requestAnimationFrame(() => root.current?.focus());
  };
  const select = (group: WorkspaceGroup, id: WorkspacePanel) => {
    const preferred = layout.panels[id];
    change({
      ...layout,
      focus: id,
      active: {
        ...layout.active,
        [preferred === "hidden" ? group : preferred]: id,
      },
    });
  };
  const finishDrag = () => {
    setDragging(null);
    setOver(null);
  };
  const resize = (
    key: "left" | "right" | "bottom" | "split" | "leftSplit" | "rightSplit",
    n: number,
  ) => change({ ...latestLayout.current, [key]: n });
  const separator = (
    key: string,
    rect: PanelRect,
    label: string,
    axis: "x" | "y",
    value: number,
    min: number,
    max: number,
    onChange: (n: number) => void,
    reverse = false,
  ) => (
    <div
      key={key}
      className={`pw-separator pw-separator-${axis}`}
      style={rectStyle(rect)}
    >
      <ResizeHandle
        label={label}
        axis={axis}
        value={value}
        min={min}
        max={max}
        change={onChange}
        reverse={reverse}
      />
    </div>
  );
  return (
    // biome-ignore lint/a11y/useSemanticElements: Chromium drops size-contained children after resizing a fieldset; use a focusable group instead.
    <div
      ref={root}
      role="group"
      className="panel-workspace"
      tabIndex={-1}
      aria-label={tr("패널 작업 영역")}
      data-compact={resolved.compact}
      data-expanded={expanded ?? ""}
      data-controls-docked={!!floatingControls && !floatingGroup}
      onFocusCapture={(event) => {
        const host = event.target.closest<HTMLElement>("[data-panel-body]");
        const id = host?.dataset.panelBody as WorkspacePanel | undefined;
        if (id && latestLayout.current.focus !== id)
          change({ ...latestLayout.current, focus: id });
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && (dragging || expanded)) {
          event.preventDefault();
          finishDrag();
          if (expanded) {
            nextFocus.current = expanded;
            setExpanded(null);
          }
        }
      }}
    >
      <div
        className="pw-monitors"
        hidden={expanded === "html"}
        style={rectStyle(resolved.monitors)}
      >
        {monitors}
      </div>
      {resolved.groups.map((group) => (
        <Tabs
          key={group.id}
          value={group.active}
          onValueChange={(value) => select(group.id, value as WorkspacePanel)}
          className="pw-group-heading"
          style={{ ...rectStyle(group.rect), height: 34 }}
        >
          <TabsList
            variant="line"
            aria-label={tr("{{value0}} 패널 탭", {
              value0: groupNames[group.id],
            })}
            className="pw-tabs"
          >
            {group.panels.map((id) => (
              <TabsTrigger
                key={id}
                value={id}
                id={`${prefix}-tab-${id}`}
                aria-controls={`${prefix}-panel-${id}`}
                data-workspace-tab={id}
                title={label(id)}
                draggable
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/webcg-workspace-panel", id);
                  setDragging(id);
                }}
                onDragEnd={finishDrag}
              >
                {label(id)}
              </TabsTrigger>
            ))}
          </TabsList>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={`${label(group.active)} ${expanded ? "크기 복원" : "확대"}`}
            title={expanded ? tr("크기 복원") : tr("작업 영역 확대")}
            onClick={() => {
              nextFocus.current = group.active;
              setExpanded(expanded ? null : group.active);
            }}
          >
            {expanded ? (
              <Shrink aria-hidden="true" />
            ) : (
              <Maximize2 aria-hidden="true" />
            )}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={tr("{{value0}} 패널 메뉴", {
                  value0: label(group.active),
                })}
              >
                <MoreHorizontal aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                requestAnimationFrame(() =>
                  focusTab(latestLayout.current.focus),
                );
              }}
            >
              <DropdownMenuLabel>{label(group.active)}</DropdownMenuLabel>
              <DropdownMenuItem
                onSelect={() =>
                  move(
                    group.active,
                    group.id === "main"
                      ? "secondary"
                      : group.id === "right"
                        ? "rightLower"
                        : "main",
                  )
                }
              >
                <Columns2 aria-hidden="true" />
                {tr(" 나란히 보기")}
              </DropdownMenuItem>
              {groupIds
                .filter((id) => canPlacePanel(group.active, id))
                .map((id) => (
                  <DropdownMenuItem
                    key={id}
                    onSelect={() => move(group.active, id)}
                  >
                    {tr("{{value0}}로 이동", { value0: groupNames[id] })}
                  </DropdownMenuItem>
                ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() =>
                  change({
                    ...layout,
                    order: [
                      group.active,
                      ...layout.order.filter((id) => id !== group.active),
                    ],
                  })
                }
              >
                {tr("탭을 맨 앞으로")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => move(group.active, "hidden")}>
                <PanelLeftClose aria-hidden="true" />
                {tr(" 패널 숨기기")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </Tabs>
      ))}
      {panelIds
        .filter((id) => panels[id] !== undefined)
        .map((id) => {
          const group = visible.get(id);
          return (
            <div
              key={id}
              id={`${prefix}-panel-${id}`}
              role="tabpanel"
              aria-labelledby={`${prefix}-tab-${id}`}
              // biome-ignore lint/a11y/noNoninteractiveTabindex: APG tab panels need keyboard access to their scrollable content.
              tabIndex={0}
              className="pw-panel-body"
              data-panel-body={id}
              data-floating-controls={
                !!floatingControls && floatingGroup?.active === id
              }
              hidden={!group}
              style={
                group
                  ? rectStyle({
                      ...group.rect,
                      y: group.rect.y + 34,
                      height: group.rect.height - 34,
                    })
                  : undefined
              }
            >
              {panels[id]}
            </div>
          );
        })}
      {floatingControls && (
        <div
          className="pw-floating-controls"
          style={{
            left: floatingGroup?.rect.x ?? 0,
            width: floatingGroup?.rect.width ?? size.width,
            top: floatingGroup
              ? floatingGroup.rect.y + floatingGroup.rect.height - 28
              : size.height + 44,
          }}
        >
          {floatingControls.content}
        </div>
      )}
      {!expanded &&
        resolved.bottomHeight > 0 &&
        separator(
          "horizontal",
          { x: 0, y: resolved.upperHeight, width: size.width, height: 6 },
          resizeLabel,
          "y",
          resolved.bottomHeight,
          Math.min(240, Math.max(1, size.height - 156)),
          Math.max(240, size.height - (splitSide ? 306 : 156)),
          (n) => resize("bottom", n / size.height),
          true,
        )}
      {resolved.splitWidth !== null &&
        separator(
          "work-split",
          {
            x: resolved.splitWidth,
            y: resolved.upperHeight + 6,
            width: 6,
            height: resolved.bottomHeight,
          },
          "하단 패널 분할 조절",
          "x",
          resolved.splitWidth,
          minimumWidth("main"),
          size.width - minimumWidth("secondary") - 6,
          (n) => resize("split", n / size.width),
        )}
      {resolved.leftWidth > 0 &&
        separator(
          "left-width",
          {
            x: resolved.leftWidth,
            y: 0,
            width: 6,
            height: resolved.upperHeight,
          },
          "왼쪽 패널 너비 조절",
          "x",
          resolved.leftWidth,
          Math.max(minimumWidth("left"), minimumWidth("leftLower")),
          Math.min(
            440,
            size.width -
              resolved.rightWidth -
              (resolved.rightWidth ? 6 : 0) -
              566,
          ),
          (n) => resize("left", n),
        )}
      {resolved.rightWidth > 0 &&
        separator(
          "right-width",
          {
            x: size.width - resolved.rightWidth - 6,
            y: 0,
            width: 6,
            height: resolved.upperHeight,
          },
          "오른쪽 패널 너비 조절",
          "x",
          resolved.rightWidth,
          Math.max(minimumWidth("right"), minimumWidth("rightLower"), 280),
          Math.min(
            560,
            size.width -
              resolved.leftWidth -
              (resolved.leftWidth ? 6 : 0) -
              566,
          ),
          (n) => resize("right", n),
          true,
        )}
      {(["left", "right"] as const).map((side) => {
        const first = resolved.groups.find((group) => group.id === side);
        const last = resolved.groups.find(
          (group) => group.id === `${side}Lower`,
        );
        return first && last
          ? separator(
              `${side}-split`,
              {
                x: first.rect.x,
                y: first.rect.height,
                width: first.rect.width,
                height: 6,
              },
              `${side === "left" ? "왼쪽" : "오른쪽"} 패널 높이 분할 조절`,
              "y",
              first.rect.height,
              140,
              resolved.upperHeight - 146,
              (n) =>
                resize(
                  side === "left" ? "leftSplit" : "rightSplit",
                  n / resolved.upperHeight,
                ),
            )
          : null;
      })}
      {dragging && (
        <fieldset className="pw-drop-targets" aria-label={tr("패널 이동 위치")}>
          {groupIds
            .filter((id) => canPlacePanel(dragging, id))
            .map((id) => (
              <button
                type="button"
                key={id}
                style={{ gridArea: id }}
                className="pw-drop-target"
                data-over={over === id}
                onClick={() => {
                  move(dragging, id);
                  finishDrag();
                }}
                onDragOver={(event) => {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  setOver(id);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  if (
                    event.dataTransfer.getData("text/webcg-workspace-panel") ===
                    dragging
                  )
                    move(dragging, id);
                  finishDrag();
                }}
              >
                {tr(groupNames[id])}
              </button>
            ))}
        </fieldset>
      )}
      {resolved.groups.length === 0 && (
        <div className="pw-empty-workspace">
          {tr("상단 ‘화면 구성’에서 표시할 패널을 선택하세요.")}
        </div>
      )}
    </div>
  );
}
