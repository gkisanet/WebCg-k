import { createFileRoute } from "@tanstack/react-router";
import { tr } from "../../i18n";
import { PendingPage } from "../shell/NavigationPages";
import { connectedSearch } from "../shell/route-search";

export const Route = createFileRoute("/settings/datasources")({
  validateSearch: connectedSearch,
  component: () => <PendingPage title={tr("데이터 소스")} />,
});
