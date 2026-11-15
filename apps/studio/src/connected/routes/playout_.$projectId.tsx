import { createFileRoute, useParams } from "@tanstack/react-router";
import { ProjectWorkspace } from "../../features/playout/ProjectWorkspace";
import { useWorkspaceApi } from "../context";
import { connectedSearch } from "../shell/route-search";

function PlayoutWork() {
  const api = useWorkspaceApi(),
    params = useParams({ strict: false }) as { projectId: string };
  return (
    <ProjectWorkspace key={params.projectId} api={api} id={params.projectId} />
  );
}
export const Route = createFileRoute("/playout_/$projectId")({
  validateSearch: connectedSearch,
  component: PlayoutWork,
});
