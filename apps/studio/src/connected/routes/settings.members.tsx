import { createFileRoute } from "@tanstack/react-router";
import { MemberManagement } from "../members/MemberManagement";
import { connectedSearch } from "../shell/route-search";

export const Route = createFileRoute("/settings/members")({
  validateSearch: connectedSearch,
  component: MemberManagement,
});
