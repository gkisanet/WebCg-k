---
name: webcg-broadcast-craft
description: Design, plan, and review broadcast-grade HTML/SVG lower-thirds, bugs, OTS context plates, sports scorebugs, and multi-layer live graphics packages in WebCG. Use when planning graphic packages from reference images or scripts, eliminating generic SaaS/AI-slop styling, or verifying Rec. 709 readability and Title-Safe framing.
---

# WebCG Broadcast Craft & Art Direction

WebCG overlays live **directly over live camera feeds and program video** (`1920x1080` or vertical/square formats, transparent alpha stage). A graphic that looks like a rounded SaaS dashboard card or floating glass chip destroys editorial authority on television. Design like BBC News, CNN, Bloomberg TV, and FIFA World Feed broadcast art directors.

## 1. Transparent Alpha Stage & Rec. 709 Plate Architecture

Every broadcast overlay MUST obey these visual invariants unless explicitly asked for a full-screen slate:

1. **Zero Opacity Full-Canvas Backgrounds:** Keep `html, body { margin: 0; width: 100%; height: 100%; background: transparent; }` at all times. Only the graphic plate occupies pixels inside its assigned safe area.
2. **Sharp Architectural Plates (`0px`–`2px` corners):** Never use `border-radius > 4px`, floating rounded pills, neon glowing strokes, or decorative SaaS badges. Anchor every lower-third or OTS card with a sharp `4px`–`8px` vertical/horizontal signal bar (`#c8102e` crimson, `#1d4ed8` cobalt, `#0284c7` cyan, `#d97706` amber).
3. **High-Contrast Two-Tier Hierarchy (`>= 7:1` contrast):**
   - Primary tier: deep matte obsidian `rgba(11, 15, 23, 0.95)` or `#0f172a` with crisp white `#f8fafc` bold title/headline.
   - Secondary tier (credentials / context / timestamp): warm broadcast paper `#f4f1ea` with `#111827` slate ink, OR elevated dark slate `rgba(22, 30, 44, 0.94)` separated by a `1px` crisp hairline (`rgba(255, 255, 255, 0.14)`).
4. **Broadcast Safe Margins & Tabular Numbers:**
   - Respect **90% Title-Safe** (`x >= 0.05`, `x + width <= 0.95`, `y >= 0.05`, `y + height <= 0.92`) and **93% Action-Safe** boundaries for essential text.
   - Always apply `font-variant-numeric: tabular-nums;` to scores, clocks, percentages, monetary deltas, and rundown counters so live updates never jitter horizontally.
   - Use WebCG's offline bundled typography (`'WebCG Preview', sans-serif`) with tight editorial tracking (`-0.02em` headlines, `+0.08em` uppercase category tabs) and `word-break: keep-all`.

## 2. Genre Broadcast Package Taxonomy

When asked to prepare graphics from raw topic material or reference screenshots, map content into a **coherent multi-layer package** rather than one flat template:

| Broadcast Genre | Top Bug (`top`) | Side / OTS (`side`) | Lower Thirds (`lower`) |
| :--- | :--- | :--- | :--- |
| **Live News & Studio Debate** (BBC / CNN / Sky style) | `LIVE · LOCATION` or active segment topic header (compact single strip, tabular clock optional) | **OTS Context / Data Plate**: 2–3 key figures with units + source attribution line (`tabular-nums`) | 1. **Speaker Aston**: Name + crisp 1-line title/affiliation<br>2. **Pull-Quote Strap**: Verbatim quote + attribution<br>3. **Viewer Q&A**: Moderated author + concise question |
| **Live Sports Match** (FIFA / Premier League style) | **Top-Left Compact Scorebug**: 3-letter team codes, `4px` vertical kit stripes, central high-contrast score block, match clock + stoppage (`+3'`) | **Substitution / Caution Slide-Out**: Player number/name + in/out wing or discipline bar | **Match Comparison Strap**: Possession, shots on target, xG comparison bar with center axis |
| **Financial & Tech Briefing** (Bloomberg / CNBC style) | **Market Session / Segment Bug**: Exchange status or chapter tag | **Metric Delta Rail**: Benchmark vs. forecast rows with directional delta arrows and units | **Analyst Aston & Source Ticker**: Economist name/firm + single crisp takeaway |

## 3. Reference Image → Grid & Package Extraction Workflow

When a user supplies a **template reference image** or **studio camera screenshot** alongside editorial source material:

1. **Inspect Geometry & Safe Masks First:**
   - Identify subject faces, eyes, jerseys, and active screen content in the frame. Define `speakerMasks` covering heads/shoulders so no graphic touches faces (`min clearance >= 2%` of frame).
   - Locate open studio pockets (top-left/top-center bug lane, left/right OTS shoulder pocket, lower 18%–22% title-safe band). Align or customize `/catalog/grid` or Live Studio zones to match those pockets.
2. **Extract Palette & Hierarchy Tokens:**
   - Record base plate dark (`#0b0f17`), secondary contrast plate (`#f4f1ea` or `#182234`), signal accent color (e.g. `#c8102e` crimson / `#1d4ed8` kit blue), corner radius (`0–2px`), and tier split (e.g. category tab → primary bold name/stat → secondary role/source).
3. **Define Clean `data-field` Bindings & Operator Controls:**
   - Bind every mutable string (`badge`, `author`, `headline`, `subtext`, scores, clocks, `round`, `finished`) using `data-field="..."` attributes — never hardcode story copy inside HTML tags.
   - Pair numeric score/counter controls as `-1` / `+1` steppers targeting the same `fieldId`, use `choice` (<= 6 concise labels) for halves/quarters/speakers, and place atomic multi-field resets at the end of `controls`.
4. **Separate Cue Sheet vs. Playout Project Output:**
   - **Cue Sheet (`cuesheet_*`):** Structured editorial rundown linking each story beat to template revisions and filled text/image inputs (`badge`, `headline`, `subtext`).
   - **Playout Project (`playout_*`):** Technical timeline slots bound to workspace grid areas (`top` / `side` / `lower`), simultaneous layer assignments, and rehearsal steps (`take` / `next` / `out` / `cut`).

## 4. Motion Choreography (`@webcg/scene` / WAAPI)

- **Mask Wipe Over Fade-Float:** Prefer directional `clipPath: ['inset(0 100% 0 0)', 'inset(0 0% 0 0)']` paired with subtle `translate3d` over slow centered float-in fades.
- **Timing Floor:** Entrance (`show`) completes cleanly within `260ms–420ms` (`cubic-bezier(0.16, 1, 0.3, 1)`). Exit (`out`) retracts smoothly within `200ms–260ms` (`cubic-bezier(0.4, 0, 1, 1)`).
- **Mandatory Hooks:** Always implement deterministic `settle` (immediate final state, no animation delay), `update` (live text refresh without restarting entrance motion), `out`, and `dispose` (canceling active WAAPI/intervals cleanly), while honoring `signal.aborted` and `prefers-reduced-motion: reduce`. Host owns `CUT` immediately — never delay `cut`.

## 5. Self-Check Anti-Slop Gate

Reject and revise any draft before finalizing if ANY of the following holds:
- [ ] Graphic covers the full `1920x1080` frame with a solid `#102b39` / gradient wall instead of transparent alpha.
- [ ] Plates use `border-radius > 4px` pills/cards, soft glow halos, or unstyled emoji icons.
- [ ] Any text overlaps a speaker's head/torso mask or sits outside Title-Safe (`x < 0.04` or `y + height > 0.94`).
- [ ] Numbers jump horizontally during score/clock updates (missing `tabular-nums`).
- [ ] External CDNs, `@import`, `<script>`, inline `on*=` attributes, or hardcoded non-field story text exist in template HTML.
