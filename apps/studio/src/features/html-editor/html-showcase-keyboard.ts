import type { KeyboardEvent } from "react";

/** Portals bubble to the workbench, and browser Undo can also reach the last
 * edited input behind a dialog. Only the focused editor may use native Undo. */
export function htmlShowcaseKeyboard(event: KeyboardEvent<HTMLElement>) {
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "z")
    return;
  event.stopPropagation();
  const target = event.target;
  const editing =
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target instanceof HTMLTextAreaElement ||
      (target instanceof HTMLInputElement &&
        [
          "text",
          "number",
          "search",
          "email",
          "url",
          "tel",
          "password",
        ].includes(target.type)));
  if (!editing) event.preventDefault();
}
