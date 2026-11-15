import { useBlocker } from "@tanstack/react-router";
import { cuesheetScheduleSchema, isCuesheetSection } from "@webcg/contracts";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { tr, useLocale } from "../../i18n";
import {
  type CuesheetRecord,
  cuesheetMessageFor,
  type Program,
} from "../../services/api";
import { CuesheetWrite } from "../../services/cuesheet-write";
import { useWorkspaceApi } from "../context";
import { libraryPages } from "../library/library-api";

/** New cues choose their design explicitly in the cue detail. */
export function CuesheetCreate({
  open,
  close,
  created,
  restoreFocus,
  initialProgram,
}: {
  open: boolean;
  close: () => void;
  created: (record: CuesheetRecord) => void;
  restoreFocus: () => void;
  initialProgram?: string;
}) {
  useLocale();
  const api = useWorkspaceApi();
  useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const submittedId = useRef<string | null>(null);
  const writer = useMemo(
    () =>
      new CuesheetWrite(api, cuesheetMessageFor, (record) => {
        if (
          record.cuesheet.id !== submittedId.current ||
          record.cuesheet.workspaceId !== api.workspace ||
          record.items.length !== 1 ||
          !record.items.every(isCuesheetSection)
        )
          throw new Error("cuesheet_create_response_mismatch");
        return record;
      }),
    [api],
  );
  const write = useSyncExternalStore(writer.subscribe, writer.snapshot);
  const allowed = api.allowed("cuesheet.edit");
  const pending = !!write.pending;
  const [title, setTitle] = useState("");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [program, setProgram] = useState<string | undefined>(initialProgram);
  const [programs, setPrograms] = useState<Program[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<CuesheetRecord | null>(null);
  const lifetime = useRef(true);
  useEffect(() => {
    lifetime.current = true;
    return () => {
      lifetime.current = false;
    };
  }, []);
  const selectedProgram = program ?? programs[0]?.id ?? "";
  useEffect(() => {
    void attempt;
    if (!open || !allowed || pending) return;
    const abort = new AbortController();
    setLoading(true);
    setError("");
    void libraryPages<Program>(api, "/programs", abort.signal, 100)
      .then((items) => {
        if (
          items.some(
            (p) => p.workspaceId !== api.workspace || !p.id || !p.title,
          )
        )
          throw new Error("프로그램 정보를 확인하지 못했습니다.");
        if (!abort.signal.aborted) setPrograms(items);
      })
      .catch((cause) => {
        if (!abort.signal.aborted) setError(cuesheetMessageFor(cause));
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [api, open, allowed, pending, attempt]);
  const changed = !!(title || date || time);
  useBlocker({
    shouldBlockFn: () =>
      (pending || (open && changed)) &&
      !window.confirm(
        pending
          ? "큐시트 생성 결과를 아직 확인하지 못했습니다. 화면을 떠나시겠습니까?"
          : "입력한 새 큐시트 정보가 있습니다. 화면을 떠나시겠습니까?",
      ),
    enableBeforeUnload: pending || (open && changed),
  });
  // Keep a late successful result behind reauthentication; it never starts another creation.
  useEffect(() => {
    if (!result || !allowed) return;
    created(result);
    setResult(null);
    setTitle("");
    setDate("");
    setTime("");
    setProgram(initialProgram);
    submittedId.current = null;
    close();
  }, [result, allowed, created, close, initialProgram]);
  const accept = (record: CuesheetRecord | null) => {
    if (!record || !lifetime.current) return;
    setResult(record);
  };
  const missingProgram =
    !!selectedProgram && !programs.some((p) => p.id === selectedProgram);
  const schedule = cuesheetScheduleSchema.safeParse({
    airDate: date || null,
    airTime: time || null,
  });
  const locked = !allowed || pending || loading || !!result;
  const ready =
    !locked &&
    !!title.trim() &&
    title.trim().length <= 160 &&
    schedule.success &&
    !error &&
    !missingProgram;
  return (
    <Dialog
      open={open && allowed}
      onOpenChange={(value) => {
        if (!value && !writer.snapshot().pending) close();
      }}
    >
      <DialogContent
        showCloseButton={!pending}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{tr("새 큐시트")}</DialogTitle>
          <DialogDescription>
            {tr("프로그램과 방송 일자를 지정해 새 큐시트를 만듭니다.")}
          </DialogDescription>
        </DialogHeader>
        <form
          className="create-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!ready || writer.snapshot().pending) return;
            submittedId.current = crypto.randomUUID();
            void writer
              .execute(
                "/cuesheets",
                "POST",
                {
                  id: submittedId.current,
                  title: title.trim(),
                  programId: selectedProgram || null,
                  airDate: date || null,
                  airTime: time || null,
                },
                "cuesheet.create",
              )
              .then(accept);
          }}
        >
          <label htmlFor="new-title">{tr("이름")}</label>
          <Input
            id="new-title"
            value={title}
            required
            maxLength={160}
            disabled={locked}
            onChange={(e) => {
              setTitle(e.target.value);
              writer.clearError();
            }}
            placeholder={tr("예: 10.05 월요일 본방송")}
          />
          <label htmlFor="new-program">{tr("프로그램")}</label>
          <select
            id="new-program"
            value={selectedProgram}
            disabled={locked}
            onChange={(e) => {
              setProgram(e.target.value);
              writer.clearError();
            }}
          >
            <option value="">{tr("미지정")}</option>
            {programs.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
          <label htmlFor="new-cue-date">{tr("방송 일자")}</label>
          <Input
            id="new-cue-date"
            type="date"
            min="0001-01-01"
            max="9999-12-31"
            value={date}
            disabled={locked}
            onChange={(e) => {
              setDate(e.target.value);
              if (!e.target.value) setTime("");
              writer.clearError();
            }}
          />
          <label htmlFor="new-cue-time">{tr("방송 시간")}</label>
          <Input
            id="new-cue-time"
            type="time"
            value={time}
            disabled={locked || !date}
            onChange={(e) => {
              setTime(e.target.value);
              writer.clearError();
            }}
          />
          <p>
            {tr(
              "방송 일자만 지정할 수 있습니다. 비워 두면 일자 미정으로 추가합니다.",
            )}
          </p>
          {!schedule.success && (
            <p role="alert">{tr("방송 일자와 시간을 확인하세요.")}</p>
          )}
          {missingProgram && (
            <p role="alert">
              {tr(
                "선택한 프로그램을 찾을 수 없습니다. 프로그램을 다시 선택하세요.",
              )}
            </p>
          )}
          {(error || write.error) && <p role="alert">{error || write.error}</p>}
          {error && !pending && (
            <Button
              type="button"
              variant="outline"
              disabled={loading || !allowed}
              onClick={() => retry((n) => n + 1)}
            >
              {tr("프로그램 다시 확인")}
            </Button>
          )}
          {loading && <p role="status">{tr("프로그램 목록을 확인하는 중…")}</p>}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={close}
            >
              {tr("취소")}
            </Button>
            {pending ? (
              <>
                <Button
                  type="button"
                  disabled={write.busy || !allowed}
                  onClick={() => void writer.recover().then(accept)}
                >
                  {tr("결과 확인")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={write.busy || !allowed}
                  onClick={() => void writer.retry().then(accept)}
                >
                  {tr("같은 요청 재시도")}
                </Button>
              </>
            ) : (
              <Button type="submit" disabled={!ready}>
                {tr("목록에 추가")}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
