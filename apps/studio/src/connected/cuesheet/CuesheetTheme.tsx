import { useCallback } from "react";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import type { CuesheetRecord, GraphicApi } from "../../services/api";
import { ProgramCueTheme } from "../program/ProgramCueTheme";
import { readDesignCatalog, useProgramRead } from "../program/program-api";
import "../../features/program/programs.css";

export function CuesheetTheme({
  api,
  record,
  disabled,
  onApplied,
}: {
  api: GraphicApi;
  record: CuesheetRecord;
  disabled: boolean;
  onApplied: (record: CuesheetRecord) => void;
}) {
  useLocale();
  const programId = record.cuesheet.programId;
  const read = useCallback(
    async (signal: AbortSignal) =>
      programId
        ? readDesignCatalog(
            await api.request(
              `/programs/${encodeURIComponent(programId)}/designs`,
              { signal },
            ),
            programId,
          )
        : null,
    [api, programId],
  );
  const catalog = useProgramRead(api, `cue-design-catalog:${programId}`, read);
  if (!programId)
    return (
      <span className="cue-theme-control">
        {tr("디자인 테마 · 프로그램 미지정")}
      </span>
    );
  if (!catalog.value)
    return (
      <div className="cue-theme-control">
        <span role={catalog.error ? "alert" : "status"}>
          {catalog.error || tr("디자인 테마 확인 중…")}
        </span>
        {catalog.error && (
          <Button variant="outline" size="sm" onClick={catalog.refresh}>
            {tr("테마 다시 확인")}
          </Button>
        )}
      </div>
    );
  return (
    <ProgramCueTheme
      api={api}
      cue={record.cuesheet}
      currentRecord={record}
      programId={programId}
      catalog={catalog.value}
      disabled={disabled}
      onApplied={onApplied}
    />
  );
}
