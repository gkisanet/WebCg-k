import type { JobRole } from "@webcg/contracts";
import {
  AudioLines,
  Blocks,
  Network,
  PenTool,
  Rows3,
  ShieldCheck,
} from "lucide-react";
import { useLayoutEffect } from "react";
import type { Role } from "./navigation-catalog";

// OKLCH is a perceptual starting point, not a contrast guarantee. Validate the
// rendered light/dark pairs, including tints and hover, when changing these.
export const roleThemes = {
  producer: {
    light: "oklch(0.48 0.14 260)",
    dark: "oklch(0.8 0.09 260)",
    icon: Rows3,
  },
  reporter: {
    light: "oklch(0.48 0.1 235)",
    dark: "oklch(0.8 0.08 235)",
    icon: Rows3,
  },
  designer: {
    light: "oklch(0.48 0.17 295)",
    dark: "oklch(0.8 0.1 295)",
    icon: PenTool,
  },
  operator: {
    light: "oklch(0.48 0.09 170)",
    dark: "oklch(0.8 0.09 170)",
    icon: AudioLines,
  },
  engineer: {
    light: "oklch(0.48 0.05 245)",
    dark: "oklch(0.8 0.05 245)",
    icon: Network,
  },
  other: {
    light: "oklch(0.48 0.025 260)",
    dark: "oklch(0.8 0.025 260)",
    icon: Blocks,
  },
  // A reference-only persona: management permission never overrides a job role.
  admin: {
    light: "oklch(0.48 0.09 75)",
    dark: "oklch(0.8 0.09 75)",
    icon: ShieldCheck,
  },
} as const;
export type RoleTheme = keyof typeof roleThemes;
export const referenceRoleThemes: Record<Role, RoleTheme> = {
  production: "producer",
  editorial: "reporter",
  design: "designer",
  playout: "operator",
  technical: "engineer",
  admin: "admin",
};
export const identityColors: Record<JobRole, string> = {
  producer: roleThemes.producer.light,
  reporter: roleThemes.reporter.light,
  designer: roleThemes.designer.light,
  operator: roleThemes.operator.light,
  engineer: roleThemes.engineer.light,
  other: roleThemes.other.light,
};
export const identityColor = (job?: JobRole) => identityColors[job ?? "other"];

/** Document scope also covers Radix dialogs, menus and the sidebar drawer. */
export function useRoleTheme(role: RoleTheme) {
  useLayoutEffect(() => {
    const root = document.documentElement;
    const previous = root.dataset.roleTheme;
    const light = root.style.getPropertyValue("--role-light");
    const dark = root.style.getPropertyValue("--role-dark");
    root.dataset.roleTheme = role;
    root.style.setProperty("--role-light", roleThemes[role].light);
    root.style.setProperty("--role-dark", roleThemes[role].dark);
    return () => {
      if (previous) root.dataset.roleTheme = previous;
      else delete root.dataset.roleTheme;
      if (light) root.style.setProperty("--role-light", light);
      else root.style.removeProperty("--role-light");
      if (dark) root.style.setProperty("--role-dark", dark);
      else root.style.removeProperty("--role-dark");
    };
  }, [role]);
}

export function RoleMark({ role }: { role: RoleTheme }) {
  const Icon = roleThemes[role].icon;
  return <Icon size={17} aria-hidden="true" />;
}
