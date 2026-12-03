import { useState } from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { tr, useLocale } from "../../i18n";
import { GraphicArtwork } from "./GraphicArtwork";
import type { GraphicDocument, GraphicInputs } from "./graphic-document";
import { resolveGraphic } from "./graphic-usage";

export function GraphicTrialCases({
  doc,
  values,
  editable,
  onChange,
  onApply,
}: {
  doc: GraphicDocument;
  values: GraphicInputs;
  editable: boolean;
  onChange: (doc: GraphicDocument) => void;
  onApply: (values: GraphicInputs) => void;
}) {
  useLocale();
  const [name, setName] = useState("");
  const [open, setOpen] = useState(false);
  const cases = doc.authoring?.trials ?? [];
  const fields = new Set(
    (doc.fields ?? []).filter((f) => f.type === "text").map((f) => f.id),
  );
  const retained = (input: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(input).filter(
        (entry): entry is [string, string] =>
          fields.has(entry[0]) && typeof entry[1] === "string",
      ),
    );
  const save = () => {
    if (!name.trim() || cases.length >= 12 || !editable) return;
    onChange({
      ...doc,
      authoring: {
        ...doc.authoring,
        trials: [
          ...cases,
          {
            id: crypto.randomUUID(),
            name: name.trim(),
            values: retained(values),
          },
        ],
      },
    });
    setName("");
  };
  return (
    <section className="ga-trial-cases" aria-label={tr("저장한 시험 사례")}>
      <h3>{tr("문구 시험 사례")}</h3>
      <label>
        {tr("시험 사례 이름")}
        <input
          aria-label={tr("시험 사례 이름")}
          value={name}
          maxLength={60}
          disabled={!editable}
          placeholder={tr("예: 긴 이름 · 두 줄 발언")}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <div className="ga-production-actions">
        <Button
          variant="quiet"
          size="sm"
          className="ga-inspector-action"
          disabled={!editable || !name.trim() || cases.length >= 12}
          onClick={save}
        >
          {tr("현재 시험 입력 저장")}
        </Button>
        <Button
          variant="quiet"
          size="sm"
          disabled={!cases.length}
          onClick={() => setOpen(true)}
        >
          {tr("사례 모아보기")}
        </Button>
      </div>
      <p className="ga-hint">
        {tr("텍스트 입력 사례 최대 12개 · 원본 저장 시 함께 보관")}
      </p>
      {cases.map((c) => (
        <div className="ga-production-actions" key={c.id}>
          <Button
            variant="quiet"
            size="sm"
            aria-label={tr("시험 사례 적용: {{value0}}", { value0: c.name })}
            onClick={() => onApply(retained(c.values))}
          >
            {c.name}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={!editable}
            aria-label={tr("시험 사례 삭제: {{value0}}", { value0: c.name })}
            onClick={() =>
              onChange({
                ...doc,
                authoring: {
                  ...doc.authoring,
                  trials: cases.filter((e) => e.id !== c.id),
                },
              })
            }
          >
            {tr("삭제")}
          </Button>
        </div>
      ))}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="ga-trial-compare">
          <DialogHeader>
            <DialogTitle>{tr("시험 사례 비교")}</DialogTitle>
            <DialogDescription>
              {tr("저장한 문구를 각각 적용한 제작 미리보기")}
            </DialogDescription>
          </DialogHeader>
          <div className="ga-trial-grid">
            {open &&
              cases.map((c) => (
                <figure key={c.id}>
                  <GraphicArtwork
                    document={resolveGraphic(
                      doc,
                      retained(c.values),
                      {},
                      { mode: "trial" },
                    )}
                    title={c.name}
                  />
                  <figcaption>{c.name}</figcaption>
                </figure>
              ))}
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
