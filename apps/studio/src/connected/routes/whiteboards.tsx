import { createFileRoute } from "@tanstack/react-router";
import { WhiteboardPanel } from "../../features/whiteboards/WhiteboardPanel";
import { useWorkspaceApi } from "../context";
import { connectedSearch } from "../shell/route-search";

export const Route = createFileRoute("/whiteboards")({
  validateSearch: connectedSearch,
  component: Whiteboards,
});

function Whiteboards() {
  const search = Route.useSearch();
  return (
    <WhiteboardPanel
      api={useWorkspaceApi()}
      list
      initialId={search.selection}
    />
  );
}
