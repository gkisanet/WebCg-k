import {
  canonicalJson,
  type PlayoutEdit,
  type PlayoutPlacement,
  type PlayoutProject,
} from "@webcg/contracts";
import { useEffect, useRef, useState } from "react";
import { timelinePlacements } from "./timeline-editing";

type Entry = {
  sequenceId: string;
  before: PlayoutPlacement[];
  after: PlayoutPlacement[];
  operationKey?: string;
};
export function useTimelineHistory(
  project: PlayoutProject | undefined,
  apply: (edit: PlayoutEdit["edit"]) => void,
) {
  const [undo, setUndo] = useState<Entry[]>([]),
    [redo, setRedo] = useState<Entry[]>([]);
  const basis = useRef<number | null>(null);
  const restoring = useRef<"undo" | "redo" | null>(null);
  useEffect(() => {
    if (project && basis.current !== project.revision) {
      basis.current = project.revision;
      setUndo([]);
      setRedo([]);
      restoring.current = null;
    }
  }, [project]);
  const accept = (
    before: PlayoutProject | undefined,
    after: PlayoutProject,
    edit: PlayoutEdit["edit"],
    key: string,
  ) => {
    basis.current = after.revision;
    const oldSequence = before?.sequences.find(
      (sequence) => sequence.id === edit.sequenceId,
    );
    const sequence = after.sequences.find(
      (sequence) => sequence.id === edit.sequenceId,
    );
    if (!oldSequence || !sequence) {
      setUndo([]);
      setRedo([]);
      restoring.current = null;
      return;
    }
    if (
      restoring.current &&
      (edit.kind === "blocks.place" || edit.kind === "blocks.revert")
    ) {
      const direction = restoring.current;
      const entry = (direction === "undo" ? undo : redo).at(-1);
      if (
        entry &&
        (edit.kind === "blocks.revert"
          ? edit.operationKey === entry.operationKey
          : canonicalJson(edit.placements) ===
            canonicalJson(direction === "undo" ? entry.before : entry.after))
      ) {
        const inverse =
          edit.kind === "blocks.revert"
            ? { ...entry, operationKey: key }
            : entry;
        if (direction === "undo") {
          setUndo((items) => items.slice(0, -1));
          setRedo((items) => [...items, inverse]);
        } else {
          setRedo((items) => items.slice(0, -1));
          setUndo((items) => [...items, inverse]);
        }
        restoring.current = null;
        return;
      }
    }
    restoring.current = null;
    if (
      edit.kind === "blocks.duplicate" ||
      edit.kind === "blocks.delete" ||
      (edit.kind === "blocks.place" && edit.cutAdjacent) ||
      edit.kind === "block.step-boundaries"
    ) {
      setUndo((items) => [
        ...items.slice(-29),
        { sequenceId: sequence.id, before: [], after: [], operationKey: key },
      ]);
      setRedo([]);
      return;
    }
    if (["track.add", "track.lock", "track.visibility"].includes(edit.kind))
      return;
    if (!["block.place", "blocks.place", "block.swap"].includes(edit.kind)) {
      setUndo([]);
      setRedo([]);
      return;
    }
    const old = timelinePlacements(oldSequence),
      next = timelinePlacements(sequence);
    const changed = next.filter(
      (item) =>
        canonicalJson(item) !==
        canonicalJson(old.find((value) => value.blockId === item.blockId)),
    );
    if (!changed.length) return;
    setUndo((items) => [
      ...items.slice(-29),
      {
        sequenceId: sequence.id,
        before: old.filter((item) =>
          changed.some((value) => value.blockId === item.blockId),
        ),
        after: changed,
      },
    ]);
    setRedo([]);
  };
  const restore = (direction: "undo" | "redo") => {
    const entry = (direction === "undo" ? undo : redo).at(-1);
    if (!entry || basis.current !== project?.revision) return;
    restoring.current = direction;
    if (entry.operationKey) {
      apply({
        kind: "blocks.revert",
        sequenceId: entry.sequenceId,
        operationKey: entry.operationKey,
      });
      return;
    }
    apply({
      kind: "blocks.place",
      sequenceId: entry.sequenceId,
      placements: direction === "undo" ? entry.before : entry.after,
    });
  };
  return {
    canUndo: !!undo.length,
    canRedo: !!redo.length,
    accept,
    undo: () => restore("undo"),
    redo: () => restore("redo"),
  };
}
