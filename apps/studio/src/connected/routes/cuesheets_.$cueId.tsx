import { createFileRoute } from "@tanstack/react-router";
import { CuesheetWorkspace } from "../cuesheet/CuesheetWorkspace";
import { connectedSearch } from "../shell/route-search";

export const Route = createFileRoute("/cuesheets_/$cueId")({
  validateSearch: connectedSearch,
  component: CuesheetWorkspace,
});
