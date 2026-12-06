# WebCg-k

**English** · [한국어 문서 (README.ko.md)](README.ko.md)

Open-source web broadcast graphics system (**Apache-2.0**) for authoring HTML/Scene graphics, automating cue sheets and playout projects via **MCP (Model Context Protocol)**, and driving transparent broadcast overlays on an independent web renderer or synchronized local output client.

Licensed under **Apache-2.0**. Bundled third-party fonts and components retain their original licenses. [LICENSE](LICENSE) · [Third-Party Notices](THIRD_PARTY_NOTICES.md)

![WebCg-k Broadcast Graphics Automation Workflow](docs/assets/workflow-overview.gif)

---

## Real Broadcast Caption Package Example (Live Debate)

Instead of generic web-style badges, WebCg-k models real television broadcast grammar (inspired by BBC News Reith and CNN/Bloomberg live debate packages): **sharp 0px matte plates, Rec. 709 contrast, editorial serif/sans hierarchy, `tabular-nums` data, and strict 90% Title-Safe framing** that never obscures speakers' faces.

![Global AI and Energy Live Debate Broadcast Caption Package](docs/assets/broadcast-package-onair.webp)

*Note: All 4 broadcast panels above were rendered directly by the standalone `apps/renderer` (`@webcg/scene` sandbox) from the production `examples/broadcast/live-debate-package` HTML document and alpha-keyed onto synthetic studio reference cameras (`docs/assets/studio-ref/`).*

A single live debate broadcast uses **6 distinct caption roles**, synchronized to camera cuts and editorial beats:

| Broadcast Caption Role | Screen Zone & Duration | Purpose in a Live Debate |
| --- | --- | --- |
| **1. Live & Location Bug** | Top-left (`LIVE` + `LONDON · STUDIO A`), persistent | Anchors live broadcast status and studio/remote location inside Title-Safe bounds. |
| **2. Speaker Name Strap (Aston)** | Lower-third left, 5–7s cue per speaker | Editorial serif name (`Dr. Elena Vance`) paired with crisp sans role/affiliation (`Chief Energy Economist, Oxford Institute`). |
| **3. Topic Kicker & Headline Bar** | Bottom Title-Safe band + GMT clock | Tells viewers tuning in mid-discussion what is being debated (`SPECIAL DEBATE · Can National Power Grids Keep Up With 2030 AI Data Centers?`). |
| **4. Background Context / Fact OTS** | Right-third Over-The-Shoulder negative space | Supplies real-time background context (`IEA Forecast: 415 TWh → 945 TWh`, grid queue delays, source citation) without touching the speaker's face. |
| **5. Editorial Pull-Quote Graphic** | Full-width lower third on Two-Shot | Highlights a pivotal verbatim quote with attribution during panel exchanges. |
| **6. Viewer Q&A Live Strap** | Full-width lower third with crimson `VIEWER Q&A` block | Surfaces attributed audience questions (`M. Alvarez · Berlin, Germany`) in the exact same broadcast visual architecture. |

---

## End-to-End Workflow: From Template Image & Data to Broadcast Playout

WebCg-k separates **user input**, **MCP automated graphic authoring**, **cue sheet & playout project orchestration**, and **broadcast graphics playout** into clear, auditable stages so teams and AI agents can automate preparation without sacrificing live on-air safety.

### Stage 1 — Input: Desired Template Image + Broadcast Source Data

Provide your AI / MCP host (e.g., Claude, Antigravity, or any stdio MCP client) with:

- **Template Reference Image:** The visual design or layout you want (lower-third banner, telemetry card, full-screen briefing, etc.) matched to a `1920×1080` (HD) or `3840×2160` (UHD) broadcast safe-area grid.
- **Broadcast Source Data:** Structured broadcast items (headlines, subtitles, tables, multi-step beats, and repeat/timing parameters).

### Stage 2 — MCP Auto-Authoring: Grid → HTML Graphic → Sandbox Validation → Publish

Using the authenticated **WebCG MCP server (`apps/mcp`)**, the agent automatically turns your template image and data schema into a reusable broadcast graphic:

1. **Read Grid Coordinates (`webcg_list_grids`, `webcg_get_grid_context`):** Fetches the exact normalized safe-area coordinates and revision from your workspace grid.
2. **Generate Data-Bound HTML/CSS/JS (`webcg_start_graphics_workflow` or `webcg_save_html_draft`):** Builds a broadcast HTML graphic whose text/image elements bind cleanly to `data-field` keys and named animation `steps`.
3. **Isolated Sandbox Validation (`webcg_validate_html_draft`):** Runs the graphic inside an isolated opaque-origin headless browser sandbox (`sandbox="allow-scripts"`) to verify all fields, steps, and lifecycle hooks with zero runtime errors.
4. **Publish Immutable Revision:** Freezes the validated graphic as a versioned publication (`r1`, `r2`, …) so live rundowns never break mid-broadcast.

| HTML Graphic Editor (Connected English UI) |
| :---: |
| ![WebCG Studio HTML Graphic Editor in English UI](docs/assets/ui-html-editor-en.webp) |
| *Connected Studio English UI (`webcg:locale:v1 = "en"`, backed by PostgreSQL + API): published `live-debate-package` showcase, local studio camera reference backdrop (`camera-a.webp`), live isolated HTML preview, and typed `data-field` controls.* |

### Stage 3 — MCP Auto-Orchestration: Cue Sheet vs. Playout Project (Clearly Separated)

Once the graphic is published, **`webcg_start_graphics_workflow`** automatically builds **two distinct broadcast artifacts** in sequence:

| Artifact | Purpose & Responsibility | What MCP Automatically Creates |
| --- | --- | --- |
| **A. Cue Sheet (Editorial Rundown)** | **Content & data mapping** for producers and reporters | Binds each input row (`items`) onto the published graphic's `data-field` keys via a versioned recipe, creating ready-to-edit broadcast items you can review or proofread before air. |
| **B. Playout Project (Execution Timeline)** | **On-air sequencing & timing** for playout operators | Compiles cue sheet items into ordered timeline blocks (`sequences`), step transitions, and a scheduled repeat/timing plan (`sequence.time-plan`), returning both `studioPath` and `rendererUrl`. |

| A. Connected Cue Sheet (English UI) | B. Connected Playout Console (English UI) |
| :---: | :---: |
| ![WebCG Studio Cue Sheet Workspace in English UI](docs/assets/ui-cuesheet-en.webp) | ![WebCG Studio Playout Console in English UI](docs/assets/ui-playout-console-en.webp) |
| *Live PostgreSQL Cue Sheet with 4 `live-debate-package` HTML rows (`Aston`, `IEA OTS`, `Pull-Quote`, `Viewer Q&A`) and sandboxed preview.* | *Connected `PVW` / `PGM` Playout Console with local camera backdrops on both monitors (PVW cued on Step 2 IEA OTS while PGM holds Step 1 Aston ON AIR via standalone `apps/renderer`).* |

### Stage 4 — Broadcast Graphics Playout: Studio Console, Independent Renderer & Local Cache

Generated projects can go on air through two software playout paths, while strictly keeping human confirmation and explicit permissions in control:

- **Operator Playout Console (`studioPath`):** Open the generated Playout Project in **WebCG Studio** to verify `PVW` (Preview) and trigger `TAKE` (On-Air / `PGM`), `NEXT` (step advance), `OUT`, or `CUT`.
- **Automated Web Rehearsal (`rendererUrl`):** Open the returned `rendererUrl` on the same machine; once renderer readiness is confirmed, the MCP worker automatically executes the scheduled `TAKE → NEXT → OUT` cycles and releases control cleanly (`completed` + `outputEnded: true`).
- **Transparent Alpha Output (`apps/renderer` & `apps/output-client`):**
  - Default path renders transparent `1920×1080` (HD) or `3840×2160` (UHD) overlays in an independent browser renderer (ready for **OBS Studio Browser Source**).
  - Optional **Local Output Client (`apps/output-client`)** synchronizes manifests, graphics, fonts, and media with SHA-256 verification into local files + SQLite on the playout PC so prepared `TAKE` commands execute locally while recording results back to the central API.

> **Verification Scope Notice:** Software automated checks and browser/OBS transparent overlay tests are tracked separately from physical broadcast equipment verification. CasparCG/DeckLink hardware mapping and physical SDI Key/Fill output are not claimed as completed features in this public release.

---

## Three Workflows on One Open-Source Core

| Workflow Track | Best For | Pipeline Summary |
| --- | --- | --- |
| **1. MCP Automation (`apps/mcp`)** | Template image + structured data → hands-free rundown & rehearsal | `Template Image + Data` → `webcg_get_grid_context` → `webcg_start_graphics_workflow` (HTML + Validate + Publish + Cue Sheet + Playout Project) → `Studio / Renderer` |
| **2. Broadcast Pro Studio (`apps/studio`)** | Newsroom & multi-role production teams (Designer, PD, Operator) | `Program & Slot Schema` → `Native / HTML Graphic Editor` → `Theme-Safe Cue Sheet` → `Dual PVW/PGM Playout Console` |
| **3. AI-First Live Quick Studio (`/live-studio/`)** | 1–2 person live streams, panel talks & sports commentary | `Script / YouTube Q&A / Mic STT` → `AI Inbox` → `Confirm Gate` → `Editable Safe Zones + Webcam/Video Backdrop` → `Multi-Layer OBS Transparent Overlay` |

| AI-First Live Quick Studio (Connected English UI) |
| :---: |
| ![WebCG Studio Live Quick Studio in English UI](docs/assets/ui-live-studio-en.webp) |
| *Connected Live Quick Studio (`/live-studio/`): Two-Shot camera reference backdrop (`camera-b.webp`), editable safe-area & speaker-protection masks, live issued OBS relay URL, and simultaneous **3-layer ON AIR playout** (`Top` Chapter + `Side` IEA Data + `Bottom` Speaker Aston verified in standalone `apps/renderer` over HTTP Long-Poll).* |

---

## Repository Structure & Architecture Choices

| Path | Role & Key Architectural Rationale |
| --- | --- |
| `apps/studio` | Web authoring & operator UI (Native & HTML graphic editors, layout grids, cue sheets, playout console, Live Quick Studio `/live-studio/`). Supports instant Korean/English UI switching (`webcg:locale:v1`). |
| `apps/api` | Central Fastify API backed by PostgreSQL — single source of truth for auth/RBAC, immutable graphic revisions, asset provenance, playout command ledgers, and HTTP Long-Poll OBS relay. |
| `apps/renderer` | Standalone vanilla-TS HTML/Scene output renderer (`?output=live-studio` for Live Quick Studio transparent overlays), isolated from Studio UI dependencies to keep playout bundles minimal. |
| `apps/output-client` | Local playout-PC sync daemon that verifies asset SHA-256 hashes and stores metadata in local SQLite instead of browser `localStorage`. |
| `apps/mcp` | Authenticated stdio MCP server operating strictly within the logged-in account's RBAC capabilities and explicitly allowed workspaces (`WEBCG_MCP_TOOLSET=read|basic|full`). |
| `packages/contracts`, `packages/scene` | Shared Zod/OpenAPI data contracts and `@webcg/scene/html-runtime` opaque-origin iframe sandbox for safely running AI/MCP-generated HTML graphics. |

The central API and PostgreSQL remain required for authorization and state logging. Even when the local output client executes a prepared `TAKE` on the same PC, results are verified and recorded centrally. See [Architecture Guide](docs/ARCHITECTURE.md) for details.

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
- **Renderer:** <http://127.0.0.1:5277/>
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

This signs in via terminal, verifies API reachability, and generates local MCP configuration (`.agents/mcp_config.json`, `.local/mcp/`, ignored by Git) along with WebCG workflow skills (`webcg-query`, `webcg-author`, `webcg-rehearse`, plus workspace craft guide `webcg-broadcast-craft` for Rec. 709 matte plates and reference-image extraction). See [MCP Setup](apps/mcp/README.md) for toolset modes (`read`, `basic`, `full`) and custom MCP host configuration.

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
