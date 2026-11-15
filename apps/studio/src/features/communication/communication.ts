import { useState } from "react";
import { useMock } from "../../state";
import { usePrograms } from "../program/program-data";
import {
  type CommunicationCommand,
  changeCommunication,
  communicationData,
  myTurn,
  taskVisible,
  visibleEvents,
} from "./communication-model";

export function useCommunication() {
  const { data, update } = usePrograms();
  const { person, workspace } = useMock();
  const [error, setError] = useState("");
  const state = communicationData(data, workspace.id);
  const events = visibleEvents(data, state, person);
  const read = state.read[person.id] ?? [];
  const tasks = state.tasks.filter((t) => taskVisible(data, person, t));
  const execute = (command: CommunicationCommand) => {
    const id = crypto.randomUUID(),
      at = new Date().toISOString();
    try {
      const next = structuredClone(data);
      changeCommunication(next, workspace.id, person, command, id, at);
      const expected = JSON.stringify(data);
      update((draft) => {
        if (JSON.stringify(draft) !== expected) return;
        draft.communication = next.communication;
        draft.cues = next.cues;
      });
      setError("");
      return id;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "처리하지 못했습니다.");
      return null;
    }
  };
  return {
    state,
    tasks,
    events,
    read,
    unread: events.filter((e) => !read.includes(e.id)).length,
    mine: tasks.filter((t) =>
      myTurn(
        t,
        person,
        data.cues.find((c) => c.id === t.cueId),
      ),
    ),
    execute,
    error,
  };
}
