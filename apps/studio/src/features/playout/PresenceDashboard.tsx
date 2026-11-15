import { ArrowRightLeft, ShieldCheck } from "lucide-react";
import { useState } from "react";
import {
  Avatar,
  AvatarBadge,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
} from "../../components/ui/avatar";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { tr, useLocale } from "../../i18n";
import { groupParticipants, type Participant } from "./presence-groups";
import type { PlayoutExecution } from "./usePlayoutExecution";

export function PresenceDashboard({
  execution,
}: {
  execution: PlayoutExecution;
}) {
  useLocale();
  const [selected, setSelected] = useState<Participant | null>(null);
  const presence = execution.presence;
  const groups = groupParticipants(presence?.participants ?? []);
  const handoffAvailable = groups.operators.some(
    (person) => !person.main && person.actorId !== execution.owner,
  );
  const current =
    selected &&
    [...groups.operators, ...groups.viewers].find(
      (p) => p.actorId === selected.actorId,
    );
  const main = execution.role === "main";
  const canTransfer =
    !!current &&
    current.qualified &&
    !current.main &&
    current.actorId !== execution.owner &&
    main &&
    execution.eligible &&
    !execution.busy &&
    !execution.uncertain &&
    presence?.status === "connected";
  const role = (person: Participant) =>
    person.main ? "현재 조작자" : person.qualified ? "인계 가능" : "조회 참여";
  const label = (person: Participant) =>
    `${person.label}${person.actorId === execution.owner ? " · 나" : ""} · ${role(person)}`;
  const group = (title: string, people: Participant[]) => (
    <fieldset className="playout-presence-group" aria-label={title}>
      <span className="playout-presence-label">{title}</span>
      <AvatarGroup>
        {people.slice(0, 4).map((person) => (
          <button
            type="button"
            key={person.actorId}
            className="playout-person-avatar"
            aria-label={label(person)}
            title={label(person)}
            onClick={() => setSelected(person)}
          >
            <Avatar size="sm" data-operator={person.main}>
              <AvatarFallback>
                {Array.from(person.label.trim())[0]?.toUpperCase() || "?"}
              </AvatarFallback>
              {person.main && (
                <AvatarBadge className="playout-operator-badge">
                  <ShieldCheck aria-hidden="true" />
                </AvatarBadge>
              )}
            </Avatar>
          </button>
        ))}
        {people.length > 4 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="playout-person-avatar"
                aria-label={tr("{{value0}} {{value1}}명 더 보기", {
                  value0: title,
                  value1: people.length - 4,
                })}
              >
                <AvatarGroupCount>+{people.length - 4}</AvatarGroupCount>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {people.slice(4).map((person) => (
                <DropdownMenuItem
                  key={person.actorId}
                  onSelect={() => setSelected(person)}
                >
                  {label(person)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </AvatarGroup>
      {!people.length && (
        <span className="playout-presence-empty">{tr("없음")}</span>
      )}
    </fieldset>
  );
  return (
    <>
      <div className="playout-presence">
        {presence?.status === "connected" ? (
          <>
            {group("송출 담당", groups.operators)}
            <span
              className="playout-handoff-availability"
              data-available={handoffAvailable}
            >
              <ArrowRightLeft aria-hidden="true" />
              {handoffAvailable ? tr("인계 가능") : tr("인계 가능자 없음")}
            </span>
            {groups.viewers.length > 0 && group("조회 참여", groups.viewers)}
          </>
        ) : (
          <span role="status">
            {presence?.status === "error"
              ? tr("접속 현황 확인 불가")
              : tr("접속 현황 확인 중")}
          </span>
        )}
      </div>
      <Dialog
        open={!!selected}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
      >
        <DialogContent className="playout-participant-dialog">
          <DialogHeader>
            <DialogTitle>{selected?.label}</DialogTitle>
            <DialogDescription>
              {current
                ? tr("{{value0}} · 접속 창 {{value1}}개", {
                    value0: role(current),
                    value1: current.windows,
                  })
                : tr("현재 접속을 확인할 수 없습니다.")}
            </DialogDescription>
          </DialogHeader>
          {selected?.qualified &&
            selected.actorId !== execution.owner &&
            !selected.main && (
              <Button
                disabled={!canTransfer}
                onClick={async () => {
                  if (!canTransfer || !current) return;
                  await execution.lease("transfer", current.controllerId);
                  setSelected(null);
                }}
              >
                {tr("{{value0}}님에게 조작권 넘기기", {
                  value0: selected.label,
                })}
              </Button>
            )}
          <p className="playout-muted">
            {tr("개인 PVW 위치는 각자 유지됩니다.")}
          </p>
        </DialogContent>
      </Dialog>
    </>
  );
}
