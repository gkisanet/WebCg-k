# WebCg-k

**English** · [한국어 문서 (README.ko.md)](README.ko.md)

**Free, open-source live broadcast graphics studio for OBS Studio and web streams.**

Draw reusable broadcast graphics like **Figma**, stack and customize text in a **Cue Sheet**, run your show on an **Adobe Premiere–like live timeline**, and drop the transparent output straight into **OBS Studio** — no green screen and no exporting dozens of PNG files.

Want to go even faster? Connect your AI assistant (via **MCP**) or use **AI Live Quick Studio** to turn scripts, notes, or design references into ready-to-air graphics automatically.

Licensed under **Apache-2.0**. Bundled fonts and third-party components retain their original licenses ([LICENSE](LICENSE) · [Third-Party Notices](THIRD_PARTY_NOTICES.md)).

![WebCg-k Creator Live Graphics Workflow](docs/assets/workflow-overview.gif)

---

## See What You Can Do — Step by Step

Imagine you run a **science, history, or explainer channel** and want clean pop-up tip cards during your live stream. Here is how one design powers your entire episode:

### 1. Plan Your Screen Layout (Safe-Area Grid)

Mark where your graphics should appear on a `1920×1080` screen so pop-up cards sit neatly in open space and never cover your face.

![WebCG Layout Grid Designer](docs/assets/ui-grid-editor-en.webp)

### 2. Draw One Reusable Graphic (Figma-Like Editor)

Design your **Physics Fact Tip Card** visually — shapes, accent bars, typography, shadows — just like Figma. Pick which text boxes should be editable (Badge, Concept Title, Explanation, Footer) and publish it **once**.

![WebCG Figma-Like Graphic Editor](docs/assets/ui-graphic-editor-en.webp)

### 3. Reuse That Same Graphic With Different Text (Cue Sheet)

Pull that **exact same template** into your Cue Sheet as many times as you need. Type different content for each cue (**Tip 01 Event Horizon**, **Tip 02 Time Dilation**, **Tip 03 Hawking Radiation**, **Tip 04 Gravitational Lensing**) and preview every card instantly — zero redesigning.

![WebCG Cue Sheet Reusing One Template Four Times](docs/assets/ui-cuesheet-en.webp)

### 4. Control Your Live Show (Adobe-Style Timeline Playout)

Place your camera feed behind the dual **Preview (PVW)** and **On-Air (PGM)** monitors so you can check how the next tip looks before showing it to viewers. Keep **Tip 01 (Event Horizon)** live while **Tip 02 (Time Dilation)** waits in Preview, then press `Space` to switch cleanly.

![WebCG Adobe-Style Playout Console](docs/assets/ui-playout-console-en.webp)

### 5. Send Straight to OBS Studio (Transparent Output Link)

Copy the transparent output link once and paste it into an **OBS Studio Browser Source** above your camera. Every graphic appears cleanly over your live video with full transparency — no chroma key needed.

![WebCG Final Transparent Renderer Output in OBS Studio](docs/assets/ui-obs-renderer-en.webp)

---

## Go Even Faster With AI & MCP

You can use WebCg-k completely by hand — or let AI handle the heavy lifting whenever you want:

- **Automate with Your AI Assistant (MCP):** Hand Claude, Antigravity, or another MCP-compatible AI a reference design image and your episode notes. It can generate custom HTML graphics, fill out the entire Cue Sheet, and build your Playout timeline automatically.
- **1–2 Person Live Quick Studio:** Paste a script, viewer Q&A, or live notes during a stream to get instant caption suggestions, approve only what you want, and layer up to **3 live graphics at once** (Top Chapter + Side Fact Card + Lower-Third) directly in OBS.

![WebCG AI Live Quick Studio](docs/assets/ui-live-studio-en.webp)

---

## Ready-to-Use Styles for Any Channel

WebCg-k works for **any live format** — explainers, sports broadcasts, talk shows, news, podcasts, or gaming streams. Built-in showcases and standalone HTML packages ([examples/broadcast](examples/broadcast/README.md)) are included out of the box:

### 5-Sport Live Scoreboard Package (Table Tennis · Baseball · Football · Basketball · Volleyball)

Includes live scorebugs, stats/line-score straps, and sport-specific controls (serve indicators, baseball base diamond & B-S-O count, soccer match clock, basketball `+1/+2/+3` & 24-second shot clock, volleyball timeouts & sets).

![WebCg-k 5-Sport Broadcast Scoreboard Package](docs/assets/sports-scoreboard-package.webp)

### Live Talk & News Debate Package (4-Step Overlays)

Includes LIVE/location bugs, speaker name straps, right-third data cards, editorial pull-quotes, and viewer Q&A straps — plus built-in news tickers, charts, and photo templates.

![WebCg-k Live Debate Broadcast Graphics Package](docs/assets/broadcast-package-onair.webp)

*Note: Studio presenter photos in `docs/assets/studio-ref/` are synthetic documentation images. WebCg-k is verified for browser/OBS transparent live overlays; physical broadcast SDI hardware output is outside this release's scope.*

---

## Getting Started (Easy Installation)

> **Not comfortable with terminal commands?** No problem!
> Just open this project folder with your AI coding assistant (**Antigravity**, **Claude Code**, **Cursor**, etc.) and say:
>
> **“Please install and start WebCg-k for me.”**
>
> Your AI assistant will check prerequisites, install dependencies, and start the studio for you automatically.

### Manual Setup (If You Prefer Running It Yourself)

Requires **Node.js 22**, **pnpm (via Corepack)**, and **Docker Desktop / Docker Engine**.

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm exec playwright install chromium
corepack pnpm dev
```

Once started, open **WebCG Studio** in your browser at <http://127.0.0.1:5278/login/> (your auto-generated local login account is saved in `.local/v2/login.txt`). You can switch the UI between English and Korean anytime from the language menu.

To connect your AI assistant via **WebCG MCP**, run:

```sh
bash scripts/setup-mcp.sh --local-dev
```

Press `Ctrl+C` to stop the app without losing your work. To stop Docker containers run `corepack pnpm local:stop`, or run `./reset-local.sh --confirm WebCg-k` to start fresh.

---

## For Developers & Contributors

Technical architecture, API contracts, local output caching, and test suites live in the developer documentation:

- [한국어 README](README.ko.md) · [Architecture Guide](docs/ARCHITECTURE.md) · [Detailed Setup & Ports](docs/SETUP.md) · [MCP Server Guide](apps/mcp/README.md)
- [Broadcast HTML Examples](examples/broadcast/README.md) · [Local Output Client](apps/output-client/README.md) · [Service Manager](scripts/README-SERVICES.md)
- [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Validation Scope](docs/VALIDATION.md) · [Creator Live Hub ADR](docs/CREATOR-LIVE-ADR.md)
