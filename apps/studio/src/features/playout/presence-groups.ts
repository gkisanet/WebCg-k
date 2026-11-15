import type { PlayoutPresence } from "@webcg/contracts";

export type Participant = {
  actorId: string;
  label: string;
  qualified: boolean;
  main: boolean;
  windows: number;
  controllerId: string;
};

export function groupParticipants(windows: PlayoutPresence["participants"]) {
  const people = new Map<string, Participant>();
  for (const window of windows) {
    const previous = people.get(window.actorId);
    if (!previous) {
      people.set(window.actorId, {
        actorId: window.actorId,
        label: window.label,
        qualified: window.qualified,
        main: window.role === "main",
        windows: 1,
        controllerId: window.controllerId,
      });
    } else {
      previous.windows++;
      if (window.role === "main" || (!previous.qualified && window.qualified))
        previous.controllerId = window.controllerId;
      previous.main ||= window.role === "main";
      previous.qualified ||= window.qualified;
    }
  }
  const participants = [...people.values()].sort(
    (a, b) =>
      Number(b.main) - Number(a.main) ||
      a.label.localeCompare(b.label) ||
      a.actorId.localeCompare(b.actorId),
  );
  return {
    operators: participants.filter((p) => p.qualified),
    viewers: participants.filter((p) => !p.qualified),
  };
}
