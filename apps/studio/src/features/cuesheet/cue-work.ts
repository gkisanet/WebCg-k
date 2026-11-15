import type { Person } from "../../model";
import type { ProofreadChange } from "../ai/ai-proofread";
import {
  applyUsageSession,
  type UsageSession,
  validUsageImageSource,
} from "../graphic-editor/graphic-usage";
import type { HtmlValue } from "../html-editor/html-graphic-document";
import { htmlEntryHeadline } from "../html-editor/html-publication";
import type { Cue, CueSection, ProgramData } from "../program/program-data";
import {
  instantiateCueBundle,
  libraryGraphics,
  validateCueEntry,
} from "./cue-library";
import { applyCueProofread, type CueProofreadText } from "./cue-proofread";
import {
  cueBranch,
  cueSiblings,
  indentCueBranch,
  orderedCueEntries,
  placeCueBranch,
  validateCueTree,
} from "./cue-tree";

export type CueEntry = Cue["entries"][number];
export function workPermissions(cue: Cue, person: Person) {
  const content =
    !cue.archivedAt &&
    person.roles.some((role) =>
      ["production", "editorial", "admin"].includes(role),
    );
  const graphics =
    !cue.archivedAt &&
    (content ||
      person.roles.some((role) => ["design", "admin"].includes(role)));
  return { content, graphics, input: graphics };
}
export function cueLibrary(data: ProgramData, cue: Cue) {
  const program = data.programs.find((item) => item.id === cue.programId);
  const theme = data.themes.find((item) => item.id === cue.theme?.themeId);
  const bindings =
    theme?.publications.find((item) => item.revision === cue.theme?.revision)
      ?.bindings ?? {};
  return (program?.slots ?? []).flatMap((slot) => {
    const ref = bindings[slot.id];
    const graphic = data.graphics.find(
      (item) => item.id === ref?.graphicId && item.programId === cue.programId,
    );
    const publication = graphic?.publications.find(
      (item) => item.revision === ref?.revision,
    );
    return ref &&
      graphic &&
      publication &&
      (publication.document ||
        ["headline", "image"].every((field) =>
          publication.fields.includes(field),
        ))
      ? [{ slot, ref, graphic, publication }]
      : [];
  });
}
export type CueCommand =
  | {
      type: "proofread";
      id: string;
      baseline: CueProofreadText[];
      changes: ProofreadChange[];
    }
  | {
      type: "html-input";
      id: string;
      inputs: Record<string, HtmlValue>;
      step: string;
    }
  | { type: "add-library"; id: string; libraryId: string; sectionId: string }
  | {
      type: "add-bundle";
      id: string;
      bundleId: string;
      revision: number;
      sectionId: string;
      ids: string[];
      section?: CueSection;
    }
  | { type: "usage"; id: string; session: UsageSession }
  | { type: "add-section"; section: CueSection }
  | {
      type: "section";
      id: string;
      title: string;
      task: string;
      notes: string;
      requestId: string;
    }
  | { type: "move-section"; id: string; offset: -1 | 1 }
  | { type: "remove-section"; id: string }
  | { type: "add-graphic"; id: string; sectionId: string; slotId: string }
  | {
      type: "entry";
      id: string;
      headline: string;
      image: string;
      imageSource?: string;
    }
  | {
      type: "duplicate-section";
      id: string;
      copyId: string;
      title: string;
      entryIds: Record<string, string>;
      requestId: string;
    }
  | {
      type: "duplicate-entry";
      id: string;
      copyId: string;
      sectionId: string;
      entryIds?: Record<string, string>;
    }
  | { type: "indent-entry" | "outdent-entry"; id: string }
  | {
      type: "reorder";
      id: string;
      targetId: string;
      placement: "before" | "after" | "inside";
    }
  | { type: "move-entry"; id: string; offset: -1 | 1 }
  | { type: "place-entry"; id: string; sectionId: string }
  | { type: "remove-entry"; id: string };

function orderEntries(cue: Cue) {
  cue.entries = orderedCueEntries(cue);
}

// All mutations stay within this cue. Projects retain their previously captured entries.
export function changeCue(
  data: ProgramData,
  cueId: string,
  person: Person,
  command: CueCommand,
) {
  const cue = data.cues.find((item) => item.id === cueId);
  if (!cue) return false;
  try {
    validateCueTree(cue);
  } catch {
    return false;
  }
  const permission = workPermissions(cue, person);
  const structural = [
    "add-section",
    "section",
    "move-section",
    "remove-section",
    "duplicate-section",
  ].includes(command.type);
  const movingSection =
    command.type === "reorder" &&
    cue.sections?.some((item) => item.id === command.id);
  if (structural || movingSection ? !permission.content : !permission.graphics)
    return false;
  const sections = cue.sections ?? [];
  const section =
    "id" in command
      ? sections.find((item) => item.id === command.id)
      : undefined;
  const entry =
    "id" in command
      ? cue.entries.find((item) => item.id === command.id)
      : undefined;
  switch (command.type) {
    case "proofread":
      try {
        applyCueProofread(
          data,
          cue,
          command.baseline,
          command.changes,
          person.name,
        );
      } catch {
        return false;
      }
      break;
    case "add-library": {
      const source = libraryGraphics(data, cue, true).find(
        (g) => g.id === command.libraryId,
      );
      if (
        !source ||
        !command.id ||
        command.id.length > 160 ||
        !sections.some((s) => s.id === command.sectionId) ||
        [...sections, ...cue.entries].some((e) => e.id === command.id) ||
        cue.entries.length >= 500
      )
        return false;
      const added = {
        id: command.id,
        sectionId: command.sectionId,
        slotId: source.slotId,
        ref: { ...source.ref },
        headline: "",
        image: "",
      };
      try {
        validateCueEntry(data, added);
        if (added.ref.kind === "html")
          added.headline = htmlEntryHeadline(data, added);
      } catch {
        return false;
      }
      cue.entries.push(added);
      orderEntries(cue);
      break;
    }
    case "add-bundle": {
      const bundle = data.bundles?.find((b) => b.id === command.bundleId);
      const release = bundle?.releases.find(
        (r) => r.revision === command.revision,
      );
      if (
        !bundle ||
        !release ||
        release.entries.length !== command.ids.length ||
        command.ids[0] !== command.id
      )
        return false;
      if (
        command.section
          ? !permission.content ||
            sections.length >= 80 ||
            !command.section.title.trim() ||
            command.section.title.length > 160 ||
            command.section.id !== command.sectionId
          : !sections.some((s) => s.id === command.sectionId)
      )
        return false;
      const existing = new Set([...sections, ...cue.entries].map((e) => e.id));
      const freshIds = [
        ...command.ids,
        ...(command.section ? [command.section.id] : []),
      ];
      if (
        freshIds.some((id) => !id || id.length > 160 || existing.has(id)) ||
        new Set(freshIds).size !== freshIds.length ||
        cue.entries.length + release.entries.length > 500
      )
        return false;
      let i = 0;
      let entries: Cue["entries"];
      try {
        entries = instantiateCueBundle(
          data,
          cue,
          bundle,
          release,
          command.sectionId,
          () => command.ids[i++] ?? "",
        );
      } catch {
        return false;
      }
      if (command.section)
        cue.sections = [
          ...sections,
          { ...command.section, author: person.name, task: "", notes: "" },
        ];
      cue.entries.push(...entries);
      orderEntries(cue);
      break;
    }
    case "usage":
      cue.entries = applyUsageSession(data, cue, command.session, person);
      break;
    case "duplicate-section": {
      if (
        !section ||
        !command.title.trim() ||
        command.title.trim().length > 160 ||
        !command.requestId
      )
        return false;
      const children = cue.entries.filter(
        (item) => item.sectionId === section.id,
      );
      const ids = [
        command.copyId,
        ...children.map((item) => command.entryIds[item.id]),
      ];
      const existing = new Set(
        [...sections, ...cue.entries].map((item) => item.id),
      );
      if (
        ids.some((id) => !id || id.length > 160 || existing.has(id)) ||
        new Set(ids).size !== ids.length ||
        sections.length >= 80 ||
        cue.entries.length + children.length > 500 ||
        cue.workflow.requests.some((item) => item.id === command.requestId)
      )
        return false;
      const copy = {
        ...section,
        id: command.copyId,
        title: command.title.trim(),
        author: person.name,
      };
      sections.splice(sections.indexOf(section) + 1, 0, copy);
      cue.entries.push(
        ...children.map((item) => ({
          ...structuredClone(item),
          id: command.entryIds[item.id] as string,
          sectionId: copy.id,
          parentId: item.parentId
            ? command.entryIds[item.parentId]
            : item.parentId,
        })),
      );
      // Copied notes are a draft; sending a request is an explicit collaboration action.
      orderEntries(cue);
      break;
    }
    case "duplicate-entry": {
      if (!entry || !sections.some((s) => s.id === command.sectionId))
        return false;
      const branch = cueBranch(cue.entries, entry.id);
      const mapped = { ...command.entryIds, [entry.id]: command.copyId };
      const ids = branch.map((e) => mapped[e.id]);
      if (
        ids.some(
          (id) =>
            !id ||
            id.length > 160 ||
            [...sections, ...cue.entries].some((e) => e.id === id),
        ) ||
        new Set(ids).size !== ids.length ||
        cue.entries.length + branch.length > 500
      )
        return false;
      const same = entry.sectionId === command.sectionId;
      const copies = branch.map((e, index) => ({
        ...structuredClone(e),
        id: mapped[e.id] as string,
        sectionId: command.sectionId,
        parentId:
          index === 0 ? (same ? e.parentId : null) : mapped[e.parentId ?? ""],
      }));
      const position = same
        ? cue.entries.indexOf(entry) + branch.length
        : cue.entries.length;
      cue.entries.splice(position, 0, ...copies);
      orderEntries(cue);
      break;
    }
    case "indent-entry":
    case "outdent-entry": {
      const next = indentCueBranch(
        cue,
        command.id,
        command.type === "outdent-entry",
      );
      if (!next) return false;
      cue.entries = next;
      break;
    }
    case "reorder": {
      if (command.id === command.targetId) return false;
      const targetSection = sections.find(
        (item) => item.id === command.targetId,
      );
      if (section) {
        if (!targetSection || command.placement === "inside") return false;
        const rest = sections.filter((item) => item.id !== section.id);
        rest.splice(
          rest.indexOf(targetSection) + (command.placement === "after" ? 1 : 0),
          0,
          section,
        );
        if (rest.every((item, index) => item.id === sections[index]?.id))
          return false;
        cue.sections = rest;
      } else if (entry) {
        const result = placeCueBranch(
          cue,
          entry.id,
          command.targetId,
          command.placement,
        );
        if (!result) return false;
        cue.entries = result;
      } else return false;
      orderEntries(cue);
      break;
    }
    case "add-section":
      if (
        !command.section.title.trim() ||
        !command.section.id ||
        command.section.id.length > 160 ||
        command.section.title.trim().length > 160 ||
        sections.length >= 80 ||
        [...sections, ...cue.entries].some(
          (item) => item.id === command.section.id,
        )
      )
        return false;
      cue.sections = [
        ...sections,
        {
          ...command.section,
          title: command.section.title.trim(),
          author: person.name,
          task: "",
          notes: "",
        },
      ];
      break;
    case "section": {
      if (
        !section ||
        !command.title.trim() ||
        command.title.trim().length > 160 ||
        command.task.length > 2000 ||
        command.notes.length > 4000
      )
        return false;
      const task = command.task.trim();
      const notes = command.notes.trim();
      Object.assign(section, { title: command.title.trim(), task, notes });
      break;
    }
    case "move-section": {
      const from = sections.findIndex((item) => item.id === command.id);
      const to = from + command.offset;
      if (from < 0 || to < 0 || to >= sections.length) return false;
      const source = sections[from],
        target = sections[to];
      if (!source || !target) return false;
      [sections[from], sections[to]] = [target, source];
      orderEntries(cue);
      break;
    }
    case "remove-section":
      if (!section) return false;
      cue.sections = sections.filter((item) => item.id !== section.id);
      cue.entries = cue.entries.filter((item) => item.sectionId !== section.id);
      cue.workflow.requests = cue.workflow.requests.filter(
        (request) => request.sectionId !== section.id,
      );
      break;
    case "add-graphic": {
      const template = cueLibrary(data, cue).find(
        (item) => item.slot.id === command.slotId,
      );
      if (
        !sections.some((item) => item.id === command.sectionId) ||
        !template ||
        !command.id ||
        command.id.length > 160 ||
        cue.entries.length >= 500 ||
        [...sections, ...cue.entries].some((item) => item.id === command.id)
      )
        return false;
      cue.entries.push({
        id: command.id,
        sectionId: command.sectionId,
        slotId: command.slotId,
        ref: { ...template.ref },
        headline: "",
        image: "",
      });
      orderEntries(cue);
      break;
    }
    case "html-input": {
      if (entry?.ref.kind !== "html") return false;
      const next = {
        ...entry,
        htmlInputs: structuredClone(command.inputs),
        htmlStep: command.step,
      };
      try {
        validateCueEntry(data, next);
        next.headline = htmlEntryHeadline(data, next);
      } catch {
        return false;
      }
      Object.assign(entry, next, {
        modifiedAt: new Date().toISOString(),
        modifiedBy: person.name,
      });
      break;
    }
    case "entry":
      if (entry?.ref.kind === "html") return false;
      if (!entry || command.headline.length > 500 || command.image.length > 160)
        return false;
      if (
        command.imageSource !== undefined &&
        !validUsageImageSource(command.imageSource)
      )
        return false;
      if (
        entry.headline === command.headline &&
        entry.image === command.image &&
        (entry.imageSource ?? "") === (command.imageSource ?? "")
      )
        return false;
      entry.headline = command.headline;
      entry.image = command.image;
      if (command.imageSource) entry.imageSource = command.imageSource;
      else delete entry.imageSource;
      entry.modifiedAt = new Date().toISOString();
      entry.modifiedBy = person.name;
      break;
    case "place-entry": {
      if (!entry || !sections.some((s) => s.id === command.sectionId))
        return false;
      const next = placeCueBranch(cue, entry.id, command.sectionId, "inside");
      if (!next) return false;
      cue.entries = next;
      break;
    }
    case "move-entry": {
      if (!entry) return false;
      const siblings = cueSiblings(cue, entry.id);
      const target = siblings[siblings.indexOf(entry) + command.offset];
      const next =
        target &&
        placeCueBranch(
          cue,
          entry.id,
          target.id,
          command.offset < 0 ? "before" : "after",
        );
      if (!next) return false;
      cue.entries = next;
      break;
    }
    case "remove-entry": {
      const branch = new Set(
        cueBranch(cue.entries, command.id).map((e) => e.id),
      );
      if (!branch.size) return false;
      cue.entries = cue.entries.filter((e) => !branch.has(e.id));
      break;
    }
  }
  if (cue.workflow.design === "요청됨" && !cue.workflow.requests.length)
    cue.workflow.design = "대기";
  cue.workflow.content = "작성 중";
  if (!["송출 중", "방송 완료"].includes(cue.status))
    cue.status = cue.workflow.design === "요청됨" ? "디자인 요청" : "작성 중";
  cue.date = "방금";
  return true;
}
