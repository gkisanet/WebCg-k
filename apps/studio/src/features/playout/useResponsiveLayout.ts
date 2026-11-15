import { type Dispatch, type SetStateAction, useEffect, useState } from "react";
import {
  adjustedLayout,
  responsiveLayout,
  type WorkspaceLayout,
} from "./layout";

export function useResponsiveLayout(initial: () => WorkspaceLayout) {
  const [stored, setStored] = useState(initial);
  const [viewport, setViewport] = useState(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  useEffect(() => {
    const resize = () =>
      setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  const layout = responsiveLayout(stored, viewport.width, viewport.height);
  const change: Dispatch<SetStateAction<WorkspaceLayout>> = (action) =>
    setStored((previous) => {
      if (typeof action !== "function") return action;
      const current = responsiveLayout(
        previous,
        viewport.width,
        viewport.height,
      );
      return adjustedLayout(current, action(current));
    });
  return [layout, change, stored] as const;
}
