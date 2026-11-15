import { createFileRoute } from "@tanstack/react-router";
import { tr } from "../../i18n";
import { PendingPage } from "../shell/NavigationPages";
import { connectedSearch } from "../shell/route-search";

export const Route = createFileRoute("/tools/tagging")({
  validateSearch: connectedSearch,
  component: () => <PendingPage title={tr("그래픽 태깅")} />,
});
