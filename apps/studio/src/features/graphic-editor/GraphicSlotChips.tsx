import type { ProgramSlotField } from "@webcg/contracts";
import { Image as ImageIcon, Link2, Plus, Type } from "lucide-react";
import { tr, useLocale } from "../../i18n";
import {
  type GraphicDocument,
  type GraphicElement,
  newGraphicElement,
} from "./graphic-document";
import { nodeIsLocked } from "./graphic-groups";
import { nextGraphicName } from "./graphic-names";
import "./graphic-slot-chips.css";

export type GraphicSlotContext = {
  slotId: string;
  slotName: string;
  fields: readonly ProgramSlotField[];
};

export function GraphicSlotChips({
  doc,
  slotContext,
  selectedNodes,
  editable,
  onChange,
  onSelect,
  onNotice,
}: {
  doc: GraphicDocument;
  slotContext?: GraphicSlotContext;
  selectedNodes: readonly GraphicElement[];
  editable: boolean;
  onChange: (doc: GraphicDocument) => void;
  onSelect: (id: string) => void;
  onNotice: (message: string) => void;
}) {
  useLocale();
  const schemaFields = slotContext?.fields ?? [];
  const docFields = doc.fields ?? [];
  if (!schemaFields.length && !docFields.length) return null;

  const singleSelected =
    selectedNodes.length === 1 ? selectedNodes[0] : undefined;
  const targetNode =
    singleSelected && !nodeIsLocked(doc, singleSelected)
      ? singleSelected
      : undefined;

  const syncWithSlotSchema = (elements: GraphicElement[]): GraphicDocument => {
    const existingById = new Map((doc.fields ?? []).map((f) => [f.id, f]));
    const nextFields = schemaFields.map((sf) => {
      const prev = existingById.get(sf.key);
      return {
        ...(prev ?? {}),
        id: sf.key,
        label: sf.label,
        type: sf.type,
        required: Boolean(sf.required),
      };
    });
    const extraFields = (doc.fields ?? []).filter(
      (f) => !schemaFields.some((sf) => sf.key === f.id),
    );
    return {
      ...doc,
      fields: [...nextFields, ...extraFields],
      elements,
    };
  };

  const handleSchemaChipClick = (field: ProgramSlotField) => {
    const firstBound = doc.elements.find((n) => n.fieldId === field.key);
    if (firstBound) {
      onSelect(firstBound.id);
      return;
    }
    if (!editable) return;

    // 1. If a compatible unlocked node is selected, bind it to this slot field in 1 click.
    if (targetNode && !targetNode.vector && targetNode.type === field.type) {
      const elements = doc.elements.map((n) =>
        n.id === targetNode.id
          ? { ...n, fieldId: field.key, contentDefault: undefined }
          : n,
      );
      onChange(syncWithSlotSchema(elements));
      onNotice(
        tr("‘{{value0}}’ 레이어를 ‘{{value1}}’ 슬롯에 연결했습니다.", {
          value0: targetNode.name,
          value1: field.label,
        }),
      );
      return;
    }

    // 2. Otherwise create a fresh node pre-bound to this slot field so designers never get stuck.
    if (doc.elements.length >= 100) {
      onNotice(tr("요소는 최대 100개까지 만들 수 있습니다."));
      return;
    }
    const created = newGraphicElement(field.type, doc.elements.length % 8);
    created.name = nextGraphicName(doc, field.label);
    created.fieldId = field.key;
    if (field.type === "text") created.text = field.label;
    onChange(syncWithSlotSchema([...doc.elements, created]));
    onSelect(created.id);
    onNotice(
      tr("‘{{value0}}’ 슬롯용 요소를 추가했습니다.", { value0: field.label }),
    );
  };

  if (schemaFields.length > 0) {
    const boundCount = schemaFields.filter((sf) =>
      doc.elements.some((n) => n.fieldId === sf.key),
    ).length;
    return (
      <section className="ga-slot-chips" aria-label={tr("용도 입력 슬롯")}>
        <div className="ga-slot-chips-head">
          <span>
            <Link2 size={12} aria-hidden="true" />
            {slotContext?.slotName}
          </span>
          <small>
            {boundCount}/{schemaFields.length}
          </small>
        </div>
        <div className="ga-slot-chips-list">
          {schemaFields.map((field) => {
            const boundNodes = doc.elements.filter(
              (n) => n.fieldId === field.key,
            );
            const bound = boundNodes.length > 0;
            const canBindSelected =
              !bound &&
              editable &&
              !!targetNode &&
              !targetNode.vector &&
              targetNode.type === field.type;
            return (
              <button
                key={field.key}
                type="button"
                className="ga-slot-chip"
                data-bound={bound}
                data-bind-ready={canBindSelected}
                disabled={!bound && !editable}
                title={
                  bound
                    ? tr("연결된 요소 선택 ({{value0}})", {
                        value0: boundNodes.map((n) => n.name).join(", "),
                      })
                    : canBindSelected
                      ? tr("선택한 ‘{{value0}}’ 요소에 연결", {
                          value0: targetNode.name,
                        })
                      : tr("클릭하여 ‘{{value0}}’ 요소 추가 및 연결", {
                          value0: field.label,
                        })
                }
                onClick={() => handleSchemaChipClick(field)}
              >
                <span className="ga-slot-dot" aria-hidden="true" />
                {field.type === "image" ? (
                  <ImageIcon size={12} aria-hidden="true" />
                ) : (
                  <Type size={12} aria-hidden="true" />
                )}
                <span className="ga-slot-chip-label">{field.label}</span>
                {!bound && (
                  <small className="ga-slot-chip-state">
                    {canBindSelected ? (
                      tr("연결")
                    ) : (
                      <>
                        <Plus size={10} aria-hidden="true" />
                        {tr("미연결")}
                      </>
                    )}
                  </small>
                )}
              </button>
            );
          })}
        </div>
      </section>
    );
  }

  return (
    <section className="ga-slot-chips" aria-label={tr("큐시트 입력 항목")}>
      <div className="ga-slot-chips-head">
        <span>
          <Link2 size={12} aria-hidden="true" />
          {tr("큐시트 입력")}
        </span>
        <small>{docFields.length}</small>
      </div>
      <div className="ga-slot-chips-list">
        {docFields.map((field) => {
          const boundNodes = doc.elements.filter((n) => n.fieldId === field.id);
          const bound = boundNodes.length > 0;
          return (
            <button
              key={field.id}
              type="button"
              className="ga-slot-chip"
              data-bound={bound}
              disabled={!bound}
              title={
                bound
                  ? tr("연결된 요소 선택 ({{value0}})", {
                      value0: boundNodes.map((n) => n.name).join(", "),
                    })
                  : tr("연결된 요소가 없습니다")
              }
              onClick={() => {
                if (boundNodes[0]) onSelect(boundNodes[0].id);
              }}
            >
              <span className="ga-slot-dot" aria-hidden="true" />
              {field.type === "image" ? (
                <ImageIcon size={12} aria-hidden="true" />
              ) : (
                <Type size={12} aria-hidden="true" />
              )}
              <span className="ga-slot-chip-label">{field.label}</span>
              {!bound && (
                <small className="ga-slot-chip-state">{tr("미연결")}</small>
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
}
