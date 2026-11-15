import { createFileRoute } from "@tanstack/react-router";
import { ProjectList } from "../../features/playout/ProjectList";
import { useWorkspaceApi } from "../context";
import { connectedSearch } from "../shell/route-search";

export const Route = createFileRoute("/playout")({
  validateSearch: connectedSearch,
  component: () => <ProjectList api={useWorkspaceApi()} />,
});
