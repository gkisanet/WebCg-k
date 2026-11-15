import type { HtmlControl } from "../../../../../../packages/contracts/src/html-controls";
import {
  createHtmlDocument,
  type HtmlDocument,
  type HtmlField,
} from "../html-graphic-document";

export const field = (
  key: string,
  label: string,
  type: HtmlField["type"] = "text",
  options?: string[],
): HtmlField => ({
  id: key,
  key,
  label,
  type,
  ...(options ? { options } : {}),
});
export const choice = (fieldId: string, label: string): HtmlControl => ({
  id: `${fieldId}-choice`,
  label,
  kind: "choice",
  fieldId,
});
export const toggle = (fieldId: string, label: string): HtmlControl => ({
  id: `${fieldId}-toggle`,
  label,
  kind: "toggle",
  fieldId,
});
export const set = (
  id: string,
  label: string,
  values: Record<string, string | number | boolean>,
): HtmlControl => ({
  id,
  label,
  kind: "action",
  effects: Object.entries(values).map(([fieldId, value]) => ({
    op: "set",
    fieldId,
    value,
  })),
});
export const increment = (
  fieldId: string,
  label: string,
  amount: number,
  min = 0,
  max = 99,
): HtmlControl => ({
  id: `${fieldId}-${amount}`,
  label,
  kind: "action",
  effects: [{ op: "increment", fieldId, amount, min, max }],
});

/** Showcases deliberately start with a fresh 1920×1080 full canvas. Their
 * selection never inherits a clipped region from the document being edited. */
export function showcaseDocument(
  content: Pick<
    HtmlDocument,
    "html" | "css" | "js" | "fields" | "values" | "controls" | "steps"
  > &
    Pick<HtmlDocument, "inputRules">,
): HtmlDocument {
  const base = createHtmlDocument();
  // Personal rehearsal values are keyed by field ID across undo history. A new
  // example must not inherit (or erase) unrelated inputs with the same key.
  const ids = new Map(
    content.fields.map((item) => [item.id, `${base.revision}:${item.id}`]),
  );
  const reference = (id: string) => ids.get(id) ?? id;
  return {
    ...base,
    ...content,
    fields: content.fields.map((item) => ({
      ...item,
      id: reference(item.id),
      ...(item.optionsFrom
        ? {
            optionsFrom: {
              ...item.optionsFrom,
              fieldId: reference(item.optionsFrom.fieldId),
            },
          }
        : {}),
    })),
    ...(content.inputRules
      ? {
          inputRules: content.inputRules.map((rule) => ({
            ...rule,
            fieldIds: rule.fieldIds.map(reference),
          })),
        }
      : {}),
    controls: content.controls?.map((control) =>
      control.kind === "timer-group"
        ? {
            ...control,
            selectionFieldId: reference(control.selectionFieldId),
            runningFieldId: reference(control.runningFieldId),
            startedAtFieldId: reference(control.startedAtFieldId),
            channels: control.channels.map((ch) => ({
              ...ch,
              elapsedFieldId: reference(ch.elapsedFieldId),
              durationFieldId: reference(ch.durationFieldId),
            })),
            adjustment: control.adjustment
              ? {
                  ...control.adjustment,
                  fieldId: reference(control.adjustment.fieldId),
                }
              : null,
          }
        : control.kind === "timer"
          ? {
              ...control,
              runningFieldId: reference(control.runningFieldId),
              elapsedFieldId: reference(control.elapsedFieldId),
              startedAtFieldId: reference(control.startedAtFieldId),
            }
          : control.kind === "action"
            ? {
                ...control,
                effects: control.effects.map((effect) => ({
                  ...effect,
                  fieldId: reference(effect.fieldId),
                })),
              }
            : { ...control, fieldId: reference(control.fieldId) },
    ),
    playoutMotion: { in: true, out: true },
  };
}

export const broadcastCss = `
:host{display:block;width:100%;height:100%;font-family:"WebCG Preview",sans-serif;color:#f8f8f1;font-variant-numeric:tabular-nums}
*{box-sizing:border-box}p,h1,h2,h3{margin:0}svg{display:block}img{max-width:100%}
.broadcast{position:relative;width:100%;height:100%;overflow:hidden;isolation:isolate}
.kicker{font-size:19px;font-weight:700;letter-spacing:.22em;text-transform:uppercase}
.label{font-size:18px;letter-spacing:.12em;text-transform:uppercase}
.topline,.bottomline{position:absolute;left:88px;right:88px;display:flex;align-items:center;justify-content:space-between;z-index:8}
.topline{top:58px}.bottomline{bottom:46px;font-size:16px;letter-spacing:.16em}
.brand{display:flex;align-items:center;gap:16px;font-size:24px;font-weight:800;letter-spacing:.08em}
.brand-mark{display:inline-block;width:34px;height:34px;border:3px solid currentColor;transform:rotate(-12deg);box-shadow:8px -5px 0 -4px currentColor}
.air-tag{display:flex;align-items:center;gap:10px;font-size:17px;letter-spacing:.16em}
.air-tag::before{content:"";width:7px;height:7px;border-radius:50%;background:currentColor}
.hairline{height:1px;background:currentColor;opacity:.2}
[data-reveal]{will-change:transform,opacity}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}}
`;

/** Included in every document so exported/imported examples remain standalone.
 * Only finite Web Animations are awaited; cancellation always settles hooks. */
export const motionJs = `
  const roots = graphic.targets.map(target => target.root);
  const all = selector => roots.flatMap(root => [...root.querySelectorAll(selector)]);
  const motion = new Set();
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const stopMotion = () => { for (const animation of motion) animation.cancel(); motion.clear(); };
  const animate = async (selector, frames, duration, stagger, signal) => {
    if (reduced() || signal?.aborted) return;
    const current = all(selector).filter(node => !node.closest('[hidden]')).map((node, index) => {
      const animation = node.animate(frames, { duration, delay: index * stagger, easing: 'cubic-bezier(.16,1,.3,1)', fill: 'both' });
      motion.add(animation); return animation;
    });
    const cancel = () => current.forEach(animation => animation.cancel());
    signal?.addEventListener('abort', cancel, { once: true });
    try { await Promise.all(current.map(animation => animation.finished.catch(() => {}))); }
    finally { signal?.removeEventListener('abort', cancel); }
  };
  const enter = signal => Promise.all([
    animate('.broadcast', [{ opacity: 0 }, { opacity: 1 }], 260, 0, signal),
    animate('[data-reveal]', [{ opacity: 0, transform: 'translateY(46px)' }, { opacity: 1, transform: 'translateY(0)' }], 740, 65, signal),
    animate('[data-hero]', [{ opacity: 0, transform: 'translateX(-55px) scale(1.035)' }, { opacity: 1, transform: 'translateX(0) scale(1)' }], 1050, 0, signal)
  ]);
  const leave = signal => animate('.broadcast', [{ opacity: 1, transform: 'translateY(0)' }, { opacity: 0, transform: 'translateY(-24px)' }], 330, 0, signal);
  const text = (selector, value) => all(selector).forEach(node => { node.textContent = String(value); });
  const safeColor = (value, fallback) => /^#[0-9a-f]{6}$/i.test(String(value)) ? value : fallback;
`;
