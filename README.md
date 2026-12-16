<p align="center">
  <img src="packages/editor/public/icon-192.png" alt="Vector logo" width="84" />
</p>

<h1 align="center">Vector</h1>

<p align="center">
  <strong>Local-first vector graphics editor with real-time AI collaboration (MCP), parametric templates (<code>.vctt</code>), and self-hosted offline-first sync.</strong>
</p>

<p align="center">
  <strong>English</strong> · <a href="README.es.md">Español</a>
</p>

---

## Why Vector

Vector is a precision vector graphics editor built from scratch in TypeScript (React + HTML5 Canvas + Node.js) for print-ready packaging and box design on **Linux and macOS**. It works entirely in **millimeters**, supports **RGB and CMYK** workflows, lets AI assistants edit your open canvas live via **Model Context Protocol (MCP)** with full undo/redo, and syncs projects, global templates, and fonts across machines through a **self-hosted personal cloud** that stays 100% functional offline.

---

## Key Features

### Visual Editor (`@vector/editor`)
- **Vector drawing & path editing:** Select, Direct Selection / Nodes (`A`) with live corner rounding on rectangles, continuous Bézier Pen (`P`), shapes (Rectangle, Ellipse, Line), Artboard/Page resize, and Convert to Path.
- **Typography & embedded fonts:** On-canvas text editing, system font scanning on Linux (`fontconfig`) and macOS (native directory scanner with disk cache), user font upload (`.ttf`/`.otf`), and automatic font embedding inside saved documents.
- **Parametric variables:** Define document variables (text, color, number, image) and bind them to object properties or `{{variable}}` text placeholders for rapid template variations.
- **Layout & precision:** Millimeter rulers, draggable guides, configurable grid and snapping, alignment & distribution tools, clipping masks, drag-and-drop layer/group reordering with thumbnails and color tags, collapsible/resizable panels, and scrubbing numeric inputs.
- **Import & export:** Drop or import PNG/JPG images and multipage PDFs as locked tracing reference layers; export print-ready **PDF**, **SVG**, and **PNG**.
- **Native shortcuts:** Full keyboard shortcut system with automatic `Ctrl` (Linux/Windows) and `⌘`/`⌥`/`⇧` (macOS) labels.

### AI Collaboration via MCP (`@vector/mcp`)
- **28 MCP tools** covering document lifecycle, node geometry, text, variables, clipping masks, history (`undo`/`redo`), live PNG preview rendering, PDF/SVG/PNG export, and cloud/template management.
- **Live & undoable edits:** The server's `Workspace` is the single authority over open documents—edits made by Claude or any MCP client appear live on your canvas and can be undone with a single `Ctrl/⌘+Z`.
- **Two transports:**
  - **Local `stdio`** (`pnpm vector-mcp`) for zero-latency local and offline work.
  - **Remote Streamable HTTP** (`/api/cloud/mcp`) on your Linux cloud server, authenticated and strictly sandboxed to `--cloud-dir`.

### Self-Hosted Vector Cloud & Global Templates (`.vctt`)
- **Local-first & offline-ready:** Every machine runs its own local `vector serve` instance for zero-latency editing. Cloud projects are cached locally; saving offline queues changes automatically and detects concurrent edits (`409 CLOUD_CONFLICT` via `SHA-256` optimistic concurrency) with 3-way conflict resolution (*Overwrite cloud*, *Pull cloud*, *Save as copy*).
- **Global templates (`.vctt`):** Same self-contained ZIP format as `.vct` (`document.json` + embedded `assets/` + `preview.png`), mirrored automatically to every connected machine for offline use. Opening a `.vctt` creates a new document by default to prevent accidental overwrites.
- **Zero-config pairing:** Automatic discovery over **Tailscale** and **LAN** (UDP multicast beacon). Supports **1-click Tailscale Serve** authentication (`Tailscale-User-Login`) and **short-lived 6-digit pairing codes** over Wi-Fi—no manual URL/token copy-pasting required.
- **Strict network isolation:** When hosting Vector Cloud on Linux (`--host 0.0.0.0`), remote peers can only access `/health` and authenticated `/api/cloud/*` endpoints; the local editor, filesystem browser, and WebSocket hub remain locked to `127.0.0.1`.

---

## Architecture

```text
packages/
├── core/     Pure document model, immutable command history, Bézier geometry,
│             text layout, variables, .vct/.vctt ZIP codec, Canvas/SVG/PDF export
├── server/   Workspace authority (atomic saves, autosave recovery, cross-process locks),
│             HTTP/WebSocket hub, font indexing (Linux & macOS), CloudStorage & CloudSyncManager
├── editor/   React + Vite + Canvas 2D visual editor, menus, dialogs, cloud galleries
└── mcp/      28 MCP tools over stdio (local) and sandboxed Streamable HTTP (/api/cloud/mcp)
```

---

## Quick Start

### Prerequisites
- Node.js 22+
- [pnpm](https://pnpm.io/)

### Install & Run Locally

```bash
git clone https://github.com/GonzaBena/Vector.git
cd Vector
pnpm install
pnpm editor:build
pnpm vector serve
```

Open **`http://127.0.0.1:7431`** in Chromium / Chrome / Safari.

For editor development with live rebuilds:
```bash
pnpm --filter @vector/editor dev
```

### Run Tests & Typecheck

```bash
pnpm typecheck
pnpm test
pnpm --filter @vector/editor e2e   # Playwright E2E with system Chromium
```

---

## Setting Up Vector Cloud (Linux Host + macOS Client)

Full step-by-step instructions (including `systemd --user` and `tailscale serve`) are in [`docs/vector-cloud-linux.md`](docs/vector-cloud-linux.md).

1. **On your Linux host:**
   ```bash
   pnpm vector serve --host 0.0.0.0 --cloud-dir ~/VectorCloud
   tailscale serve --bg 7431
   ```
2. **On your MacBook (or second PC):**
   ```bash
   pnpm vector serve
   ```
   Open `http://127.0.0.1:7431` → **Configuración › Nube…** — your Linux host is discovered automatically for **1-click Tailscale** or **6-digit LAN** pairing.

---

## Connecting Claude / MCP

- **Local stdio (works offline, from any directory):**
  ```bash
  claude mcp add --scope user vector -- pnpm --dir /absolute/path/to/Vector vector-mcp
  ```
- **Remote Streamable HTTP (no local Vector installation needed):**
  ```bash
  claude mcp add --transport http vector https://<your-linux-host>.ts.net/api/cloud/mcp
  ```

---

## Documentation

- [`ROADMAP.md`](ROADMAP.md) — Project milestones and completed plans
- [`docs/superpowers/specs/2026-12-13-vector-mvp-design.md`](docs/superpowers/specs/2026-12-13-vector-mvp-design.md) — Core & MVP design specification
- [`docs/superpowers/specs/2026-12-16-vector-cloud-design.md`](docs/superpowers/specs/2026-12-16-vector-cloud-design.md) — Vector Cloud & `.vctt` global templates specification
- [`docs/vector-cloud-linux.md`](docs/vector-cloud-linux.md) — Self-hosting guide (`systemd` + Tailscale + MCP)
