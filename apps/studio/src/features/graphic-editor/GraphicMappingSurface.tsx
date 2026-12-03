import type { ProgramSlotField } from "@webcg/contracts";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { DetailHint } from "../../components/DetailPanel";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";

export type GraphicMappingProgram = {
  id: string;
  title: string;
  slots: { id: string; name: string; fields?: ProgramSlotField[] }[];
};
export type GraphicMappingTheme = {
  id: string;
  programId: string;
  name: string;
  bindings: Record<string, { graphicId: string; revision: number | null }>;
};
export type GraphicMappingRecovery = {
  kind: "link" | "unlink";
  themeId: string;
  slotId: string;
  label: string;
  busy: boolean;
  run: () => void | Promise<void>;
};
export type GraphicMappingSurfaceProps = {
  graphic: {
    id: string;
    programId: string;
    publications: readonly { revision: number }[];
  };
  programs: readonly GraphicMappingProgram[];
  themes: readonly GraphicMappingTheme[];
  canDesign: boolean;
  inUse: boolean;
  disabled?: boolean;
  preferredTheme?: string;
  preferredSlot?: string;
  notice?: string;
  noticeRole?: "status" | "alert";
  emptyNotice?: string;
  programChangedNotice?: string;
  recovery?: GraphicMappingRecovery;
  renderProgramLink: (programId: string, themeId?: string) => ReactNode;
  onProgramChange: (
    programId: string,
  ) => void | boolean | Promise<void> | Promise<boolean>;
  onLink: (
    themeId: string,
    slotId: string,
    revision: number | null,
  ) => void | boolean | Promise<void> | Promise<boolean>;
  onUnlink: (
    themeId: string,
    slotId: string,
  ) => void | boolean | Promise<void> | Promise<boolean>;
};

/** The promoted mockup panel; data and persistence belong to its adapter. */
export function GraphicMappingSurface({
  graphic,
  programs,
  themes: allThemes,
  canDesign,
  inUse,
  disabled = false,
  preferredTheme = "",
  preferredSlot = "",
  notice: externalNotice = "",
  noticeRole = "status",
  emptyNotice,
  programChangedNotice = tr("프로그램 연결을 목업에 반영했습니다."),
  recovery,
  renderProgramLink,
  onProgramChange,
  onLink,
  onUnlink,
}: GraphicMappingSurfaceProps) {
  useLocale();
  const [themeId, setThemeId] = useState(preferredTheme);
  const [slotId, setSlotId] = useState(preferredSlot);
  const [revision, setRevision] = useState<number | null>(
    graphic.publications.at(-1)?.revision ?? null,
  );
  const latestRevision = graphic.publications.at(-1)?.revision;
  useEffect(() => {
    setRevision(latestRevision ?? null);
  }, [latestRevision]);
  const [notice, setNotice] = useState("");
  const [working, setWorking] = useState(false);
  const active = useRef(false);
  const blocked = disabled || working || !!recovery;
  const program = programs.find((p) => p.id === graphic.programId);
  const themes = allThemes.filter((t) => t.programId === program?.id);
  const theme = themes.find((t) => t.id === themeId);
  const links = themes.flatMap((t) =>
    Object.entries(t.bindings)
      .filter(([, ref]) => ref.graphicId === graphic.id)
      .map(([slot, ref]) => ({ theme: t, slot, ref })),
  );
  const recoveryInRow =
    recovery?.kind === "unlink" &&
    links.some(
      (link) =>
        link.theme.id === recovery.themeId && link.slot === recovery.slotId,
    );
  async function perform(
    action: () => void | boolean | Promise<void> | Promise<boolean>,
    success?: () => void,
  ) {
    if (active.current || blocked || !canDesign) return;
    active.current = true;
    setWorking(true);
    setNotice("");
    try {
      if ((await action()) !== false) success?.();
    } catch {
      setNotice("연결을 저장하지 못했습니다. 입력을 유지하고 다시 시도하세요.");
    } finally {
      active.current = false;
      setWorking(false);
    }
  }
  const displayedNotice = externalNotice || notice;
  return (
    <section className="graphic-mapping" aria-label={tr("프로그램·테마 매핑")}>
      <h2>{tr("연결")}</h2>
      <label htmlFor="graphic-program">
        {tr("프로그램")}
        {inUse && (
          <DetailHint label={tr("프로그램 변경 안내")}>
            {tr(
              "테마에 사용 중인 원본입니다. 다른 프로그램에는 새 그래픽으로 연결해 주세요.",
            )}
          </DetailHint>
        )}
      </label>
      <select
        id="graphic-program"
        aria-label={tr("프로그램")}
        value={graphic.programId}
        disabled={!canDesign || inUse || blocked}
        onChange={(e) => {
          const id = e.target.value;
          void perform(
            () => onProgramChange(id),
            () => {
              setThemeId("");
              setSlotId("");
              setNotice(programChangedNotice);
            },
          );
        }}
      >
        <option value="">{tr("미지정 · 공용 그래픽")}</option>
        {programs.map((p) => (
          <option key={p.id} value={p.id}>
            {p.title}
          </option>
        ))}
      </select>
      {program &&
        renderProgramLink(program.id, theme?.id ?? links[0]?.theme.id)}
      <div className="graphic-theme-links">
        {links.length ? (
          links.map((link) => {
            const recover =
              recovery?.kind === "unlink" &&
              recovery.themeId === link.theme.id &&
              recovery.slotId === link.slot
                ? recovery
                : null;
            return (
              <div key={`${link.theme.id}:${link.slot}`}>
                <div>
                  <strong>{link.theme.name}</strong>
                  <p>
                    {program?.slots.find((s) => s.id === link.slot)?.name} ·{" "}
                    {link.ref.revision
                      ? `r${link.ref.revision}`
                      : tr("게시 대기")}
                  </p>
                </div>
                {canDesign && (
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={
                      recover
                        ? recover.label
                        : tr("{{value0}} {{value1}} 초안 연결 해제", {
                            value0: link.theme.name,
                            value1: program?.slots.find(
                              (s) => s.id === link.slot,
                            )?.name,
                          })
                    }
                    disabled={recover ? recover.busy : blocked}
                    onClick={() => {
                      if (recover) void recover.run();
                      else
                        void perform(() => onUnlink(link.theme.id, link.slot));
                    }}
                  >
                    {recover?.label ?? tr("연결 해제")}
                  </Button>
                )}
              </div>
            );
          })
        ) : (
          <span className="detail-label">
            {tr("테마 미연결")}{" "}
            <DetailHint label={tr("테마 연결 안내")}>
              {emptyNotice ??
                tr(
                  "프로그램만 지정해도 사용할 수 있습니다. 필요한 경우 테마 초안에 연결하세요.",
                )}
            </DetailHint>
          </span>
        )}
      </div>
      {canDesign && (
        <>
          <label htmlFor="graphic-theme">{tr("디자인 테마")}</label>
          <select
            id="graphic-theme"
            value={theme?.id ?? ""}
            disabled={blocked}
            onChange={(e) => {
              setThemeId(e.target.value);
              setNotice("");
            }}
          >
            <option value="">{tr("테마 선택")}</option>
            {themes.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          <label htmlFor="graphic-slot">
            {tr("그래픽 용도")}{" "}
            {theme?.bindings[slotId] && (
              <DetailHint label={tr("연결 변경 안내")}>
                {tr(
                  "이 용도의 기존 초안 연결을 바꿉니다. 이미 게시된 테마는 유지됩니다.",
                )}
              </DetailHint>
            )}
          </label>
          <select
            id="graphic-slot"
            aria-label={tr("그래픽 용도")}
            disabled={!theme || blocked}
            value={slotId}
            onChange={(e) => setSlotId(e.target.value)}
          >
            <option value="">{tr("용도 선택")}</option>
            {program?.slots.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <label htmlFor="graphic-publication">{tr("게시본")}</label>
          <select
            id="graphic-publication"
            value={revision ?? ""}
            disabled={blocked}
            onChange={(e) =>
              setRevision(e.target.value ? Number(e.target.value) : null)
            }
          >
            <option value="">{tr("다음 게시 대기")}</option>
            {graphic.publications.map((p) => (
              <option key={p.revision} value={p.revision}>
                r{p.revision}
              </option>
            ))}
          </select>
          <Button
            variant="quiet"
            size="sm"
            className="ga-inspector-action"
            disabled={
              recovery && !recoveryInRow
                ? recovery.busy
                : blocked ||
                  !theme ||
                  !program?.slots.some((s) => s.id === slotId)
            }
            onClick={() => {
              if (recovery && !recoveryInRow) {
                void recovery.run();
                return;
              }
              if (!theme) return;
              void perform(
                () => onLink(theme.id, slotId, revision),
                () => {
                  setNotice(
                    "테마 초안에 연결했습니다. 프로그램에서 테마 게시본을 만들 수 있습니다.",
                  );
                },
              );
            }}
          >
            {recovery && !recoveryInRow
              ? recovery.label
              : tr("테마 초안에 연결")}
          </Button>
        </>
      )}
      {displayedNotice && (
        <p
          role={externalNotice ? noticeRole : "status"}
          className="theme-notice"
        >
          {displayedNotice}
        </p>
      )}
    </section>
  );
}
