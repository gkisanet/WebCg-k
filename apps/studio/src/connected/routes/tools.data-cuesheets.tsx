import { createFileRoute } from "@tanstack/react-router";
import { CuesheetDataPage } from "../cuesheet/CuesheetExchange";
import { connectedSearch } from "../shell/route-search";

export const Route = createFileRoute("/tools/data-cuesheets")({
  validateSearch: connectedSearch,
  component: CuesheetDataPage,
});
