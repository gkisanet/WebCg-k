import { createRootRoute } from "@tanstack/react-router";
import { tr } from "../../i18n";
import { ConnectedRoot } from "../ConnectedRoot";

export const Route = createRootRoute({
  component: ConnectedRoot,
  notFoundComponent: () => (
    <section className="page">
      <h1>{tr("화면을 찾을 수 없습니다.")}</h1>
      <p>{tr("이 주소는 현재 제품 화면에 연결되지 않았습니다.")}</p>
    </section>
  ),
});
