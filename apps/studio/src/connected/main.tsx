import { createRouter, RouterProvider } from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { authConfig, createAuthClient } from "../services/client";
import { StudioSession } from "../services/session";
import { ProductSession } from "./context";
import { routeTree } from "./routeTree.gen";
import "../style.css";
import "../features/program/programs.css";
import "../shell/layouts.css";
import "../shell/work-settings.css";
import "../features/playout/playout.css";
import "./connected.css";
import "../features/playout/playout-pro.css";

const router = createRouter({
  routeTree,
  trailingSlash: "always",
  defaultPreload: "intent",
});
let session: StudioSession | null = null,
  configError = false;
try {
  const c = authConfig(
    import.meta.env.VITE_WEBCG_V2_AUTH_URL,
    import.meta.env.VITE_WEBCG_V2_AUTH_PUBLIC_KEY,
    import.meta.env.VITE_WEBCG_V2_ALLOW_LOCAL_AUTH === "1",
  );
  if (c) session = new StudioSession(createAuthClient(c));
} catch {
  configError = true;
}
const target = document.getElementById("root");
if (!target) throw new Error("Application root missing");
createRoot(target).render(
  <ProductSession.Provider value={{ session, configError }}>
    <RouterProvider router={router} />
  </ProductSession.Provider>,
);
if (import.meta.hot) import.meta.hot.dispose(() => session?.dispose());
