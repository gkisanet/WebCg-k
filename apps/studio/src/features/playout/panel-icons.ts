import {
  BellRing,
  Flag,
  History,
  ListVideo,
  type LucideIcon,
  PanelRight,
} from "lucide-react";
import type { PanelId } from "./layout";

export const panelIcons: Record<PanelId, LucideIcon> = {
  outline: ListVideo,
  inspector: PanelRight,
  changes: BellRing,
  history: History,
  markers: Flag,
};
