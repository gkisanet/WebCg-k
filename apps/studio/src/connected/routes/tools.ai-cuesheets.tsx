import { createFileRoute } from "@tanstack/react-router";
import { CuesheetAiDraft } from "../cuesheet/CuesheetAiDraft";
import { connectedSearch } from "../shell/route-search";

export const Route = createFileRoute("/tools/ai-cuesheets")({
  validateSearch: connectedSearch,
  component: CuesheetAiDraft,
});
