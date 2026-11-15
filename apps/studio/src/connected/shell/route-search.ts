import { parseSearchWith } from "@tanstack/react-router";

/** Preserve the product's existing search contract across list/detail routes. */
export const connectedSearch = (search: Record<string, unknown>) =>
  Object.fromEntries(
    [
      "workspace",
      "kind",
      "cue",
      "section",
      "tab",
      "item",
      "fromDashboard",
      "fromProject",
      "create",
      "program",
      "theme",
      "slot",
      "revision",
      "fromCueWork",
      "selection",
      "resourcePage",
      "resource",
      "source",
    ].flatMap((key) =>
      ["string", "number", "boolean"].includes(typeof search[key])
        ? [[key, String(search[key])]]
        : [],
    ),
  );

/** Match the router's JSON-aware URL encoding before reading plain values. */
export function connectedSearchParams(search: string) {
  return new URLSearchParams(
    connectedSearch(parseSearchWith(JSON.parse)(search)),
  );
}
