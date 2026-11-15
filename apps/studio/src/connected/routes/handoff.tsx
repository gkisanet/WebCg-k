import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useWorkspaceApi } from "../context";
import { connectedSearch } from "../shell/route-search";

export const Route = createFileRoute("/handoff")({
  validateSearch: connectedSearch,
  component: () => (
    <Navigate
      to="/communication/"
      search={{ workspace: useWorkspaceApi().workspace, tab: "tasks" }}
      replace
    />
  ),
});
