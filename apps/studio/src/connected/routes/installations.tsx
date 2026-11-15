import { createFileRoute } from "@tanstack/react-router";
import { tr } from "../../i18n";
import { PendingPage } from "../shell/NavigationPages";
import { connectedSearch } from "../shell/route-search";

export const Route = createFileRoute("/installations")({
  validateSearch: connectedSearch,
  component: () => <PendingPage title={tr("설치 관리")} />,
});
