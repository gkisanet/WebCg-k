import { createFileRoute } from "@tanstack/react-router";
import { ArchivePage } from "../library/Archive";
import { connectedSearch } from "../shell/route-search";
export const Route = createFileRoute("/archive")({
  validateSearch: connectedSearch,
  component: ArchivePage,
});
