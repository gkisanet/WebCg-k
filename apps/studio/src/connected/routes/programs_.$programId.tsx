import { createFileRoute } from "@tanstack/react-router";
import { ConnectedProgramDetail } from "../program/ProgramDetail";
import { connectedSearch } from "../shell/route-search";

export const Route = createFileRoute("/programs_/$programId")({
  validateSearch: connectedSearch,
  component: ConnectedProgramDetail,
});
