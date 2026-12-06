# WebCg-k

**English** · [한국어 문서 (README.ko.md)](README.ko.md)

Open-source **web broadcast graphics studio & live playout platform** (**Apache-2.0**). Design broadcast safe-area grids, author templates in a **Figma-like visual graphic editor** (or interactive HTML/CSS/JS), organize rundowns in **Cue Sheets**, and operate an **Adobe Premiere/After Effects–like timeline Playout Console** connected directly to **OBS Studio** via a transparent Alpha renderer.

On top of the complete manual studio workflow, plug in **MCP (Model Context Protocol)** or **AI Live Quick Studio** to automate HTML graphic creation, sandbox validation, cue sheet binding, and playout project generation from a reference image and raw data.

Licensed under **Apache-2.0**. Bundled third-party fonts and components retain their original licenses. [LICENSE](LICENSE) · [Third-Party Notices](THIRD_PARTY_NOTICES.md)

![WebCg-k Broadcast Graphics Studio & MCP Automation Workflow](docs/assets/workflow-overview.gif)

---

## Core Platform: From Grid & Graphic Design to Live OBS Playout

WebCg-k is a general-purpose live broadcast graphics production system—not locked to a single show format. Even without AI or MCP, teams and solo broadcasters can run an entire live broadcast end to end:

| Stage | Studio Workspace | What You Do |
| --- | --- | --- |
| **1. Layout Grids** | `/grids/` | Define `1920×1080` (HD) or `3840×2160` (UHD) Title-Safe broadcast zones and reusable screen pockets so overlays never cover faces or action. |
| **2. Visual & HTML Editors** | `/graphics/` · `/html-graphics/` | Author vector/text/photo templates in a **Figma-like native canvas editor**, or build interactive **HTML/CSS/JS** motion graphics (scoreboards, tickers, charts, lower-thirds) with typed `data-field` inputs and immutable versioned publications (`r1`, `r2`, …). |
| **3. Editorial Cue Sheets** | `/cuesheets/` | Assemble show rundowns, swap text/photos per row, and proofread copy safely separated from the live execution timeline. |
| **4. Timeline Playout → OBS** | `/playout/` → `apps/renderer` | Operate an **Adobe-style multi-track timeline console** with dual `PVW`/`PGM` monitors, local studio camera backdrops, `TAKE` / `NEXT` / `OUT` / `CUT` controls, and a transparent **OBS Browser Source** (`1920×1080` Alpha) without chroma keying. |

| Editorial Cue Sheet (Connected English UI) | Adobe-Style Timeline Playout Console (Connected English UI) |
| :---: | :---: |
| ![WebCG Studio Cue Sheet Workspace in English UI](docs/assets/ui-cuesheet-en.webp) | ![WebCG Studio Playout Console in English UI](docs/assets/ui-playout-console-en.webp) |
| *Organize broadcast items, edit per-row text/data inputs, and preview graphics before air.* | *Dual `PVW`/`PGM` monitors with local camera backdrops, multi-track sequence timeline, and live standalone renderer connection for OBS.* |

| HTML Graphic Editor & Live Sandbox Preview (Connected English UI) |
| :---: |
| ![WebCG Studio HTML Graphic Editor in English UI](docs/assets/ui-html-editor-en.webp) |
| *Design or customize interactive HTML/CSS/JS broadcast graphics over live camera/video reference backdrops (`camera-a.webp`) with typed `data-field` inputs and operator controls.* |

> **Verification Scope Notice:** Software automated checks and browser/OBS transparent overlay tests are tracked separately from physical broadcast equipment verification. CasparCG/DeckLink hardware mapping and physical SDI Key/Fill output are not claimed as completed features in this public release.

---

## Supercharged with MCP & AI Automation

Because grids, graphics, cue sheets, and playout timelines all share strict typed schemas, connecting **WebCG MCP (`apps/mcp`)** or using **AI Live Quick Studio (`/live-studio/`)** turns repetitive broadcast prep into a fast automated pipeline—while keeping humans in control of live air:

### 1. Hands-Free Broadcast Prep via WebCG MCP (`apps/mcp`)

Give your MCP client (Claude, Antigravity, or any stdio MCP host) a **reference design image + broadcast data**:

1. **Inspect Workspace Grid (`webcg_list_grids`, `webcg_get_grid_context`):** Reads exact safe-area coordinates and revision from your workspace.
2. **Generate, Sandbox-Validate & Publish (`webcg_start_graphics_workflow` / `webcg_validate_html_draft`):** Builds data-bound HTML/CSS/JS graphics, verifies them inside an isolated opaque-origin browser sandbox (`sandbox="allow-scripts"`), and freezes an immutable revision (`r1`).
3. **Auto-Create Both Cue Sheet & Playout Project (Clearly Separated):**
   - **Cue Sheet (Editorial Rundown):** Maps every input row onto typed `data-field` keys so producers can still proofread or edit copy.
   - **Playout Project (Execution Timeline):** Compiles ordered timeline blocks, step transitions, and a scheduled repeat plan (`sequence.time-plan`), returning both `studioPath` and `rendererUrl`.
4. **Operate or Auto-Rehearse:** Take manual control in the Playout Console (`studioPath`) or open `rendererUrl` for automated `TAKE → NEXT → OUT` rehearsal.

### 2. AI-First Live Quick Studio (`/live-studio/`)

For 1–2 person live streams, panel talks, or live commentary, **Live Quick Studio** pairs directly with **OBS Browser Source**:

- Paste scripts, YouTube Q&A, live data, or mic STT → **AI Proposal Inbox** → **Human Confirm Gate** → **Simultaneous 3-layer ON AIR playout** (`Top` Bug + `Side` OTS Data + `Bottom` Lower-Third) with draggable safe zones, `/catalog/grid` sync, and webcam/video reference backdrops.

| AI-First Live Quick Studio (Connected English UI) |
| :---: |
| ![WebCG Studio Live Quick Studio in English UI](docs/assets/ui-live-studio-en.webp) |
| *Live Quick Studio (`/live-studio/`): studio camera reference backdrop, editable safe-area & speaker-protection masks, live issued OBS relay URL, and simultaneous 3-layer ON AIR playout verified in standalone `apps/renderer` over HTTP Long-Poll.* |

---

## What You Can Build: Example Broadcast Packages

WebCg-k's visual editor, HTML runtime, and MCP workflow support **any live broadcast genre**—news, sports, talk shows, esports, town halls, elections, or creator streams. Below are two included production-ready HTML package families (available inside Studio's Showcase Picker and `examples/broadcast/`), rendered directly by standalone `apps/renderer` at `1920×1080` transparent Alpha:

### A. 5-Sport Live Scoreboard Package (Table Tennis · Baseball · Football · Basketball · Volleyball)

Broadcast-grade corner scorebugs and Step 2 stats/line-score straps with sport-specific operator controls (WTT serve ball & match point, MLB/KBO SVG base diamond & B-S-O count, FIFA/EPL synchronized match clock & stoppage, NBA/FIBA `+1/+2/+3` scoring & 24s shot clock, FIVB/VNL timeout pips & set summary).

![WebCg-k 5-Sport Broadcast Scoreboard HTML Package](docs/assets/sports-scoreboard-package.webp)

### B. Live News & Studio Debate Package (BBC / CNN Style)

A 4-step transparent overlay package synchronized to camera cuts: **LIVE/Location Bug + Speaker Name Strap (Aston)**, **Right-Third Background Context OTS**, **Two-Shot Editorial Pull-Quote**, and **Viewer Q&A Live Strap**—plus built-in Studio showcases for scrolling news tickers, election bar graphs, photo stories, and football tactics.

![Global AI and Energy Live Debate Broadcast Caption Package](docs/assets/broadcast-package-onair.webp)

*Note: All broadcast graphics above were rendered directly by standalone `apps/renderer` (`@webcg/scene` sandbox) from `examples/broadcast/`. Studio backdrop photos in `docs/assets/studio-ref/` are original synthetic documentation images.*

---

## Repository Structure & Architecture

| Path | Role & Key Architectural Rationale |
| --- | --- |
| `apps/studio` | Web authoring & operator UI: Safe-area Grid Designer, Figma-like Native Graphic Editor, HTML/CSS/JS Motion Editor, Cue Sheets, Adobe-style Timeline Playout Console, and AI Live Quick Studio (`/live-studio/`). Instant Korean/English UI switching (`webcg:locale:v1`). |
| `apps/api` | Central Fastify API backed by PostgreSQL — single source of truth for auth/RBAC, immutable graphic revisions, asset provenance, playout command ledgers, and HTTP Long-Poll OBS relay. |
| `apps/renderer` | Standalone vanilla-TS HTML/Scene output renderer (`1920×1080` / `3840×2160` transparent Alpha for OBS Browser Source, including `?output=live-studio`), isolated from Studio UI dependencies to keep playout bundles minimal. |
| `apps/output-client` | Optional local playout-PC sync daemon that verifies asset SHA-256 hashes and caches files + SQLite locally so prepared `TAKE` commands execute on loopback while recording results centrally. |
| `apps/mcp` | Authenticated stdio MCP server operating strictly within the logged-in account's RBAC capabilities and allowed workspaces (`WEBCG_MCP_TOOLSET=read|basic|full`). |
| `packages/contracts`, `packages/scene` | Shared Zod/OpenAPI data contracts and `@webcg/scene/html-runtime` opaque-origin iframe sandbox for safely running custom and AI/MCP-generated HTML graphics. |

The central API and PostgreSQL remain required for authorization and state logging. See [Architecture Guide](docs/ARCHITECTURE.md) for details.

---

## Quick Start

Prerequisites: **Node >= 22.23.4 < 23**, **Corepack / pnpm 10.34.9**, **Docker Engine + Compose v2** (Linux/WSL2).

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm exec playwright install chromium
corepack pnpm dev
```

`dev` provisions a clean local development database and auth stack, then starts API, Studio, and Renderer together. On Linux, if Chromium needs system libraries, run `corepack pnpm exec playwright install --with-deps chromium`.

- **Studio:** <http://127.0.0.1:5278/login/> (switch UI to English from the language selector or preferences)
- **API:** <http://127.0.0.1:4280>
- **Renderer (OBS Browser Source):** <http://127.0.0.1:5277/>
- **Generated Local Credentials:** `.local/v2/login.txt` (randomized password per installation, excluded from Git)

By default, `dev` starts with an empty local workspace. To load the starter News7 & Nuri rocket HTML demo workspace, use `./start-seed.sh` below.

Pressing `Ctrl+C` stops the app servers while preserving local DB/Auth data. Run `corepack pnpm local:stop` to stop the Docker containers. See [Setup Guide](docs/SETUP.md) for ports, builds, and external auth options.

For background service management and health checks, use `./start-dev.sh` and `./scripts/check-services.sh` ([Service Management Guide](scripts/README-SERVICES.md)).

---

## Connecting WebCG MCP

After starting API/Auth per [Setup Guide](docs/SETUP.md), run from the repository root:

```sh
bash scripts/setup-mcp.sh --local-dev
```

This signs in via terminal, verifies API reachability, and generates local MCP configuration (`.agents/mcp_config.json`, `.local/mcp/`, ignored by Git) along with WebCG workflow skills (`webcg-query`, `webcg-author`, `webcg-rehearse`, plus workspace craft guide `webcg-broadcast-craft`). See [MCP Setup](apps/mcp/README.md) for toolset modes (`read`, `basic`, `full`) and custom MCP host configuration.

---

## Local Output Client

Central rendering is the default path. To use local asset caching and loopback `TAKE` execution on the same PC, register an output client, issue a key, and assign a project ([Output Client Setup](apps/output-client/README.md)). This release targets **same-PC browser and local client connections** and does not guarantee CasparCG/DeckLink mapping or physical SDI output.

---

## Demo Seed Environment (News7 & Nuri Rocket)

Install the starter workspace containing KBS News7 reference graphics, lower-left 3D CSS logo, and the Nuri rocket launch HTML graphic via [start-seed](infra/start-seed/README.md). CNN/BBC workspaces and sensitive real-world disaster examples are excluded.

```sh
./start-seed.sh
./scripts/check-services.sh
```

Check `.local/v2/login.txt` for demo login accounts. To preview or wipe local development data (keeping source code, seeds, and examples intact):

```sh
./reset-local.sh                     # Dry-run preview
./reset-local.sh --confirm WebCg-k   # Reset local DB, accounts, and runtime assets
```

---

## Development & Verification

```sh
corepack pnpm check             # Public file hygiene, TypeScript, Biome, OpenAPI contract checks
corepack pnpm test              # Unit tests (Vitest)
corepack pnpm build             # Production build for Studio and Renderer
corepack pnpm test:db:up        # Start isolated test DB
corepack pnpm test:api          # API integration tests
corepack pnpm test:db:stop
```

With the dev server running, `corepack pnpm smoke:local` verifies local login, dashboard refresh, standalone renderer, and API proxying (artifacts saved in Git-ignored `.local/public-smoke/`). Python 3.10+ is also required for service/MCP setup utilities.

To regenerate all Connected English UI screenshots, the real standalone renderer broadcast package sheet, and the animated workflow GIF in `docs/assets/` against the isolated PostgreSQL test container:

```sh
corepack pnpm test:db:up
WEBCG_V2_TEST_DATABASE_URL=postgresql://webcg_v2:local-v2-fixtures-only@127.0.0.1:56437/webcg_v2_test node scripts/generate-readme-visuals.mjs
corepack pnpm test:db:stop
```

### Documentation Links

- [한국어 README](README.ko.md) · [Architecture](docs/ARCHITECTURE.md) · [Setup](docs/SETUP.md) · [MCP Server](apps/mcp/README.md) · [API Contract](apps/api/README.md)
- [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Validation Scope](docs/VALIDATION.md) · [Source Manifest](docs/SOURCE.json)
- [Editor & Workflow ADR](docs/EDITOR-WORKFLOW-ADR.md) · [Creator Live Hub ADR](docs/CREATOR-LIVE-ADR.md) · [Broadcast HTML Examples](examples/broadcast/README.md)
