import { createContext, useContext } from "react";
import type { GraphicApi } from "../services/api";
import type { StudioSession } from "../services/session";
export const ProductSession = createContext<{
  session: StudioSession | null;
  configError: boolean;
}>({ session: null, configError: false });
export const WorkspaceApi = createContext<GraphicApi | null>(null);
export function useWorkspaceApi() {
  const api = useContext(WorkspaceApi);
  if (!api) throw new Error("Workspace API missing");
  return api;
}
