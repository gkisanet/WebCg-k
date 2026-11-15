import { createContext, type ReactNode, useContext, useState } from "react";
import { useMock } from "../../state";
import { type Cue, usePrograms } from "../program/program-data";
import { type CueCommand, changeCue, workPermissions } from "./cue-work";

type Frame = { before: Cue; after: Cue; content: boolean; selection: string };
type History = { past: Frame[]; future: Frame[]; expected: string };
const histories = new Map<string, History>();
const fingerprint = (cue: Cue) => JSON.stringify(cue);
const EditContext = createContext<{
  commit: (command: CueCommand) => boolean;
  travel: (direction: "undo" | "redo") => string | null;
  canUndo: boolean;
  canRedo: boolean;
  conflict: boolean;
  version: number;
} | null>(null);

// Histories belong to a person/workspace/document. A changed shared document invalidates old history.
export function CueEditing({
  cue,
  children,
}: {
  cue: Cue;
  children: ReactNode;
}) {
  const { person, workspace } = useMock();
  const { data, update } = usePrograms();
  const key = `${workspace.id}:${person.id}:${cue.id}`;
  const [history, setHistory] = useState<History>(
    () =>
      histories.get(key) ?? {
        past: [],
        future: [],
        expected: fingerprint(cue),
      },
  );
  const [version, setVersion] = useState(0);
  const stamp = fingerprint(cue);
  const conflict =
    history.expected !== stamp &&
    !!(history.past.length || history.future.length);
  const permission = workPermissions(cue, person);
  const saveHistory = (next: History) => {
    histories.set(key, next);
    setHistory(next);
  };
  const replace = (next: Cue) =>
    update((draft) => {
      const index = draft.cues.findIndex((item) => item.id === cue.id);
      const current = draft.cues[index];
      // Do not overwrite a newer shared edit if another action was queued before this update.
      if (current && fingerprint(current) === stamp)
        draft.cues[index] = structuredClone(next);
    });
  const allowed = (frame: Frame | undefined) =>
    !!frame &&
    !conflict &&
    (frame.content ? permission.content : permission.graphics);
  const commit = (command: CueCommand) => {
    const next = structuredClone(cue);
    const working = {
      ...data,
      cues: data.cues.map((item) => (item.id === cue.id ? next : item)),
    };
    if (
      !changeCue(working, cue.id, person, command) ||
      fingerprint(next) === stamp
    )
      return false;
    const content =
      (command.type === "add-bundle" && !!command.section) ||
      [
        "add-section",
        "section",
        "move-section",
        "remove-section",
        "duplicate-section",
      ].includes(command.type) ||
      (command.type === "reorder" &&
        !!cue.sections?.some((item) => item.id === command.id));
    saveHistory({
      past: [
        ...(conflict ? [] : history.past),
        {
          before: structuredClone(cue),
          after: next,
          content,
          selection: "id" in command ? command.id : command.section.id,
        },
      ].slice(-30),
      future: [],
      expected: fingerprint(next),
    });
    replace(next);
    if (command.type === "usage" || command.type === "proofread")
      setVersion((current) => current + 1);
    return true;
  };
  const travel = (direction: "undo" | "redo") => {
    const source = direction === "undo" ? history.past : history.future;
    const frame = source.at(-1);
    if (!frame || !allowed(frame)) return null;
    const next = direction === "undo" ? frame.before : frame.after;
    saveHistory({
      past:
        direction === "undo" ? source.slice(0, -1) : [...history.past, frame],
      future:
        direction === "redo" ? source.slice(0, -1) : [...history.future, frame],
      expected: fingerprint(next),
    });
    replace(next);
    setVersion((current) => current + 1);
    return frame.selection;
  };
  return (
    <EditContext.Provider
      value={{
        commit,
        travel,
        canUndo: allowed(history.past.at(-1)),
        canRedo: allowed(history.future.at(-1)),
        conflict,
        version,
      }}
    >
      {children}
    </EditContext.Provider>
  );
}

export function useCueEditing() {
  const context = useContext(EditContext);
  if (!context) throw new Error("CueEditing required");
  return context;
}
