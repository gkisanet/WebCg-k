import { createFileRoute } from "@tanstack/react-router";
import { tr } from "../../i18n";
import { PendingPage } from "../shell/NavigationPages";
import { connectedSearch } from "../shell/route-search";

export const Route = createFileRoute("/mobile-remote")({
  validateSearch: connectedSearch,
  component: () => <PendingPage title={tr("모바일 원격")} />,
});
