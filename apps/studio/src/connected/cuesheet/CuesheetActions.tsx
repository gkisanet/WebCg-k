import { Download, MoreHorizontal, RefreshCw, Upload } from "lucide-react";
import { type ReactNode, useCallback, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { tr, useLocale } from "../../i18n";
import type { CuesheetRecord } from "../../services/api";
import { CuesheetExport, CuesheetImport } from "./CuesheetExchange";

export function CuesheetActions({
  record,
  sectionId,
  dirty,
  canEdit,
  importDisabled,
  refreshDisabled,
  refresh,
  save,
  recovery,
}: {
  record: CuesheetRecord;
  sectionId?: string;
  dirty: boolean;
  canEdit: boolean;
  importDisabled: boolean;
  refreshDisabled: boolean;
  refresh: () => void;
  save: (record: CuesheetRecord, selected: string) => Promise<boolean>;
  recovery?: ReactNode;
}) {
  useLocale();
  const returnFocusRef = useRef<HTMLButtonElement>(null);
  const [fileDialog, setFileDialog] = useState<"export" | "import" | null>(
    null,
  );
  const exportOpenChange = useCallback((open: boolean) => {
    setFileDialog(open ? "export" : null);
  }, []);
  const importOpenChange = useCallback((open: boolean) => {
    setFileDialog(open ? "import" : null);
  }, []);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            ref={returnFocusRef}
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={tr("큐시트 더보기")}
            title={tr("큐시트 더보기")}
          >
            <MoreHorizontal size={17} aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem disabled={refreshDisabled} onSelect={refresh}>
            <RefreshCw aria-hidden="true" />
            {tr(" 저장본 다시 확인")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {canEdit && (
            <DropdownMenuItem
              disabled={importDisabled}
              onSelect={() => setFileDialog("import")}
            >
              <Upload aria-hidden="true" />
              {tr(" 가져오기…")}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={() => setFileDialog("export")}>
            <Download aria-hidden="true" />
            {tr(" 내보내기…")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <CuesheetExport
        record={record}
        sectionId={sectionId}
        dirty={dirty}
        dialog={{
          open: fileDialog === "export",
          onOpenChange: exportOpenChange,
          returnFocusRef,
        }}
      />
      {canEdit && (
        <CuesheetImport
          record={record}
          disabled={importDisabled}
          save={save}
          recovery={recovery}
          dialog={{
            open: fileDialog === "import",
            onOpenChange: importOpenChange,
            returnFocusRef,
          }}
        />
      )}
    </>
  );
}
