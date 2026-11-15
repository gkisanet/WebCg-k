import { Archive, ArchiveRestore, Copy, Ellipsis, Pencil } from "lucide-react";
import { useRef } from "react";
import { Button } from "../../components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { tr, useLocale } from "../../i18n";
import type { Item } from "../../model";
import type { ManagementAction } from "./collection-management";

export type ManageHandler = (
  action: ManagementAction,
  item: Item,
  opener: HTMLButtonElement | null,
) => void;

export function CollectionActions({
  item,
  onEdit,
  onManage,
  archiveReason,
}: {
  item: Item;
  onEdit: (item: Item, opener: HTMLButtonElement | null) => void;
  onManage?: ManageHandler;
  archiveReason?: string | null;
}) {
  useLocale();
  const trigger = useRef<HTMLButtonElement>(null);
  const openingDialog = useRef(false);
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) openingDialog.current = false;
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          ref={trigger}
          variant="ghost"
          size="icon"
          aria-label={tr("{{value0}} 더보기", { value0: item.title })}
          title={tr("더보기")}
          data-edit-id={item.id}
        >
          <Ellipsis size={18} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(event) => {
          if (openingDialog.current) event.preventDefault();
        }}
      >
        {!item.archivedAt && (
          <DropdownMenuItem
            onSelect={() => {
              openingDialog.current = true;
              onEdit(item, trigger.current);
            }}
          >
            <Pencil size={14} />
            {tr("기본 정보 수정")}
          </DropdownMenuItem>
        )}
        {onManage && (
          <>
            <DropdownMenuItem
              onSelect={() => {
                openingDialog.current = true;
                onManage("duplicate", item, trigger.current);
              }}
            >
              <Copy size={14} />
              {tr("복제해서 새로 만들기")}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!!archiveReason && !item.archivedAt}
              onSelect={() => {
                openingDialog.current = true;
                onManage(
                  item.archivedAt ? "restore" : "archive",
                  item,
                  trigger.current,
                );
              }}
            >
              {item.archivedAt ? (
                <ArchiveRestore size={14} />
              ) : (
                <Archive size={14} />
              )}
              {item.archivedAt ? tr("복원") : tr("보관")}
            </DropdownMenuItem>
            {archiveReason && !item.archivedAt && (
              <p className="archive-menu-note">{archiveReason}</p>
            )}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
