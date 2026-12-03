---
name: WebCG Studio
description: Broadcast graphics authoring and live playout workspace with calm daylight authoring and high-contrast dark control room surfaces.
colors:
  canvas-bg: "#f3f5f3"
  surface-card: "#ffffff"
  surface-subtle: "#fafbf8"
  surface-muted: "#f0f3f0"
  surface-sidebar: "#eef2ec"
  ink-primary: "#253a40"
  ink-muted: "#687970"
  border-hairline: "#dbe2db"
  border-strong: "#c3ceca"
  brand-pine: "#176a56"
  brand-pine-tint: "#e8f1e9"
  brand-pine-dark: "#9bd6b5"
  tally-live-text: "#ae3e37"
  tally-live-bg: "#faeaea"
  tally-positive-text: "#326446"
  tally-positive-bg: "#eaf3eb"
  status-warning-text: "#855e15"
  status-warning-bg: "#fbf2df"
  dark-canvas-bg: "#192320"
  dark-surface-card: "#222e28"
  dark-surface-subtle: "#28372e"
  dark-ink-primary: "#e4ece6"
  dark-ink-muted: "#abbcaf"
  dark-border-hairline: "#3b4a40"
typography:
  display:
    fontFamily: "SUIT, sans-serif"
    fontSize: "2rem"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.025em"
  headline:
    fontFamily: "SUIT, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: "-0.02em"
  title:
    fontFamily: "SUIT, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 700
    lineHeight: 1.35
    letterSpacing: "-0.01em"
  body:
    fontFamily: "SUIT, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "0em"
  label:
    fontFamily: "SUIT, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "0em"
  code:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace"
    fontSize: "0.75rem"
    fontWeight: 400
    lineHeight: 1.45
    letterSpacing: "0em"
rounded:
  sm: "4px"
  md: "6px"
  lg: "8px"
  xl: "12px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
components:
  button-primary:
    backgroundColor: "{colors.brand-pine}"
    textColor: "{colors.surface-card}"
    rounded: "{rounded.md}"
    padding: "8px 14px"
  button-outline:
    backgroundColor: "{colors.surface-card}"
    textColor: "{colors.ink-primary}"
    rounded: "{rounded.md}"
    padding: "8px 14px"
  surface-panel:
    backgroundColor: "{colors.surface-card}"
    textColor: "{colors.ink-primary}"
    rounded: "{rounded.lg}"
    padding: "16px"
---

# Design System: WebCG Studio

## Overview

**Creative North Star: "The Daylight Broadcast Desk"**

WebCG Studio pairs the quiet precision of an architectural drafting desk (cool mineral paper `#f3f5f3`, pine-teal focus `#176a56`, crisp `1px` hairline divisions) with the unambiguous tally discipline of a live television control room (`#ae3e37` ON AIR / PGM, `#326446` PVW / Ready). Every screen prioritizes fast scanning, stable numeric alignment, and zero decorative clutter so operators and creators stay focused on live broadcast content rather than chrome.

**Key Characteristics:**
- **Dual-Surface Token Architecture:** Calm sage-neutral daylight mode for authoring and cuesheets, paired with low-glare forest-charcoal dark surfaces (`#192320` / `#222e28`) for playout consoles and dark-mode preference.
- **Anti-Cage Hierarchy:** Group related controls with background tonal shifts (`--subtle`, `--muted`), whitespace, and `1px` hairline dividers instead of nesting bordered cards inside cards.
- **Tabular Broadcast Numerals:** All timecodes, durations, step numbers, queue counters, and coordinates use `font-variant-numeric: tabular-nums`.
- **No Side-Tab Slop:** Never use one-sided left accent stripes (`border-left` / `inset 2px 0` bars) to indicate selection or hierarchy; use background tint (`--accent`), crisp full border, or a leading badge/icon instead.

## Colors

A restrained mineral-sage neutral palette anchored by a single Pine-Teal primary action color and strictly reserved broadcast tally semantics.

### Primary
- **Broadcast Pine** (`#176a56` light / `#9bd6b5` dark, `--primary`): Primary actions (`TAKE`, `저장`, `로그인`, active segment states, focus rings).
- **Pine Tint** (`#e8f1e9` light / `#314d3e` dark, `--accent`): Selected row/track fill, active navigation item, and focused segment highlight.

### Semantic Tally & Status
- **Live Crimson** (`#ae3e37` text on `#faeaea` light; `#f2b0a9` on `#50302f` dark, `--live-text` / `--live-bg`): Strictly reserved for ON AIR / PGM tally, CUT, destructive actions, and blocking errors.
- **Ready Sage** (`#326446` text on `#eaf3eb` light; `#b1d7b5` on `#2b4534` dark, `--positive-text` / `--positive-bg`): Ready/published state and PVW confirmation.
- **Cue Amber** (`#855e15` text on `#fbf2df` light; `#e7c880` on `#463b26` dark, `--warning-text` / `--warning-bg`): Pending sync, caution notices, and non-blocking warnings.

### Neutrals
- **Mineral Canvas** (`#f3f5f3` / `#192320`, `--background`): App viewport canvas behind elevated workspace surfaces.
- **Clean Paper** (`#ffffff` / `#222e28`, `--card`): Primary work panes, tables, dialogs, and input fields.
- **Drafting Subtle** (`#fafbf8` / `#28372e`, `--subtle`): Toolbar strips, inspector shelves, table headers, and secondary surfaces.
- **Slate Ink** (`#253a40` / `#e4ece6`, `--foreground`) and **Muted Sage** (`#687970` / `#abbcaf`, `--muted-foreground`).

## Typography

Single self-hosted typeface **`SUIT`** (`400` regular, `600`/`700` bold), scaled dynamically with `calc(Npx * var(--ui-font-scale))` (default `--ui-font-scale: 1.15`).

- **Display / Page H1:** `20px–28px`, bold (`700`), tight tracking (`-0.02em`), no redundant eyebrow/kicker above the heading.
- **Section / Panel Heading:** `13px–14px`, bold (`700`), paired with at most one concise count pill or right-aligned action.
- **Body & Control Labels:** `12px–13px`, medium/regular (`400`–`600`), comfortable line height `1.45–1.5`.
- **Meta & Timecodes:** `10px–11px`, `tabular-nums`, muted ink (`--muted-foreground`). Monospace is strictly reserved for code, JSON/MCP payloads, and URLs.

## Layout

- **Desktop-First Pro Workstation (Binding):** Optimize unapologetically for wide desktop screens (`1440px–2560px`, secondary `1024px+` tablets). Never dilute multi-pane desktop spatial architecture, precision toolbars, timeline density, or studio visual craft to mimic mobile card stacks.
- **Full-Viewport Work Surfaces** (`.graphic-editor-page`, `.live-studio-page`, `.playout-workspace`): Edge-to-edge `100dvh` multi-pane studio desks separated by `1px solid var(--border)` hairline splits, each scrolling independently (`overscroll-behavior: contain`).
- **Landing & Auth Surface** (`.connected-login`): Full-bleed desktop editorial split showcasing a crisp live broadcast monitor & product stage on the left (`62%`) paired with a calm, ultra-focused sign-in surface on the right (`38%`), entering the active workspace immediately on sign-in.
- **Management & Collection Pages** (Dashboard, Cuesheets, Library, Workspaces): Generous wide desktop canvas (`max-width: 1440px`), dense scannable tables and crisp spatial rhythm (`24px` between sections, `12px–16px` within groups).

## Elevation & Depth

Tonal layering and `1px` borders carry hierarchy on normal work surfaces. Ambient shadows are reserved strictly for floating overlays (dialogs, dropdown menus, popovers) with soft offset blur—never zero-offset colored glows or hard block shadows.

## Shapes

- Controls & inputs: `6px` (`--radius-md`).
- Panels, cards & monitor frames: `8px`–`12px` (`--radius-lg` / `--radius-xl`).
- Status badges & compact toggles: full pill (`999px`) only for small inline chips, never oversized pill cards.

## Components

- **4-Tier Button Intent System:**
  - **Tier 1 · Commit (`default` / `destructive`):** Solid fill strictly limited to 1–2 primary/on-air decisions per view (`TAKE`, `CUT`, `저장`/`게시`, `적용`).
  - **Tier 2 · Mode Rail (`.ui-segmented`):** Borderless `--muted` track with elevated `--card` active tab for mutually exclusive modes (`PGM|PVW`, `새 단계로|현재 단계에 함께`, `등장|변경|퇴장`). Never nest boxes inside boxes.
  - **Tier 3 · Quiet Tool (`variant="quiet"`):** Borderless, transparent surface (`--muted-foreground` resting, `--accent` surface wash on hover, `--primary` tint when `aria-pressed="true"`). Default for 80% of studio toolbar, header, inspector, and transport actions.
  - **Tier 4 · Contextual / Hover-Reveal:** Selection-dependent actions (alignment, boolean, group, duplicate, quick motion add) render strictly inside the right inspector only when valid targets are selected; row secondary utilities reveal on hover/selection.
- **Dialogs:** Sticky `[data-slot="dialog-header"]` and footer (`flex-shrink: 0`) with independently scrolling body.
- **Timelines & Tracks:** Unified single-line transport bar, clear left track headers (`minmax(180px, 240px)`), right time-scaled rail with unambiguous ruler ticks, and non-stacking inspector strip.

## Do's and Don'ts

- **Do** use semantic CSS variables (`--background`, `--card`, `--subtle`, `--accent`, `--primary`, `--live-bg`, `--live-text`, `--border`) across every component so light/dark and playout modes stay cohesive.
- **Do** declare explicit CSS transitions (`transition: background-color 140ms ease, border-color 140ms ease`) and respect `prefers-reduced-motion`.
- **Do** localize every user-facing string with `tr(...)` and synchronize `src/i18n/en.json`.
- **Don't** use `variant="outline"` inside toolbars, panel headers, inspectors, or list cards (reserve `outline` strictly for modal footer secondary actions such as Cancel).
- **Don't** place bordered control boxes inside other bordered boxes (box-in-box clutter) or keep permanent rows of disabled selection buttons visible when nothing is selected.
- **Don't** place one-sided accent stripes (`border-left` / `inset 2px 0` box-shadow) on cards, rows, or banners.
- **Don't** add decorative two-axis CSS grid backgrounds outside actual graphic/grid design canvases.
- **Don't** nest bordered cards inside bordered cards or place eyebrow kickers above headings.
- **Don't** expose internal IDs (`g_...`) as primary UI labels or persist `#key=` tokens in browser storage.
