# DevAgentForce for VS Code

**Autonomous multi-vendor coding agents inside VS Code — backed by a self-hosted harness where your build, tests, and linter decide what ships.**

[![CI](https://img.shields.io/github/actions/workflow/status/sergiovision/DevAgentForce-vscode/ci.yml?branch=main&label=CI%20(Linux%20%7C%20macOS%20%7C%20Windows))](.github/workflows/ci.yml)
[![VS Code](https://img.shields.io/badge/VS%20Code-%5E1.106.0-007ACC)](#out-of-the-box-setup)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6)](#engineering-highlights)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

Built by **Sergei Zhuravlev** ([@sergiovision](https://github.com/sergiovision)) · [Capital Tools](https://capitaltools.app/devagentforce) · [DevAgentForce Architecture](https://github.com/sergiovision/DevAgentForce/blob/main/docs/engineering/README.md)

---

Most AI editor plugins are thin prompt wrappers around a single model API. **DevAgentForce** is a self-hosted coding agent harness: it orchestrates multiple coding agents (**Claude Code**, **Codex**, **Antigravity**, and **Pi**), rotates profiles automatically when a provider hits rate limits, connects to your MCP servers, isolates runs, seals credentials in an encrypted vault, and verifies output against real compilers and test suites.

**`devagentforce-vscode`** is the open-source VS Code client for that harness. It holds no vendor API keys, enforces strict local-only trust boundaries, and turns your editor into a zero-config cockpit where agent edits land directly in your working tree for review in VS Code's native **Source Control** view.

---

## Why DevAgentForce + VS Code

- **Multi-vendor harness, one cockpit** — Use every model, rotation profile, and MCP server configured in DevAgentForce. Switch models per turn or let rotation profiles handle vendor failover.
- **Zero-config out of the box** — Open the panel and the extension discovers your local DevAgentForce runtime, starts it detached if needed (safe across multiple VS Code windows), pairs via PKCE in the browser without copying tokens, and binds your Git repository automatically.
- **Native IDE feedback loop** — Active files and selections attach automatically (while respecting `.gitignore` and repo boundaries). Dirty files auto-save before each turn. Changed files appear live in the transcript and open directly in VS Code's built-in Git diff view.
- **Minimalist by design** — No duplicated diff viewer, no custom undo stack, no hidden telemetry, and only **4 runtime dependencies** (`react`, `react-dom`, `markdown-it`, `dompurify`).

---

## Out-of-the-Box Setup

### 1. Install DevAgentForce (local engine)

If DevAgentForce is already installed on your machine, you can skip this step — the extension will find and start it automatically.

```bash
# macOS / Linux
curl -fsSL https://capitaltools.app/install.sh | bash
```

```powershell
# Windows (PowerShell)
irm https://capitaltools.app/install.ps1 | iex
```

> **No backend installed yet?** If DevAgentForce is missing, the panel displays a welcome screen with a direct **Install** link (it never downloads or executes installers behind your back). Contributors and reviewers can also run the bundled [contract mock server](#try-without-installing-devagentforce-mock-server) in one command.

### 2. Install the VS Code Extension

Install from a packaged `.vsix` (or build it from source in seconds):

```bash
git clone https://github.com/sergiovision/DevAgentForce-vscode.git
cd DevAgentForce-vscode
npm ci
npm run package
code --install-extension devagentforce.vsix
```

You can also install via **Extensions** (`Ctrl+Shift+X` / `Cmd+Shift+X`) → **`…`** → **Install from VSIX…**.

### 3. Open Any Git Repository and Start

1. Open a project folder in VS Code.
2. Open the **DevAgentForce** panel in the secondary sidebar (`DevAgentForce: Open Chat`).
3. **Auto-start & pair:** If DevAgentForce is stopped, the extension starts it in the background and shows progress. Click **Connect** — a pairing code appears and opens the approval page in your browser (no token copy-paste).
4. **Repository binding:** If DevAgentForce does not know the folder yet, click **Add this folder** and confirm.
5. **Send a task:** Type a prompt and press `Enter`. Agent edits land directly in your workspace so you can inspect every change in **Source Control**.

---

## Engineering Highlights

This repository is structured to be read as a production-grade TypeScript systems project — prioritizing **testability without mocks-of-everything**, **defense-in-depth security**, and **resilient streaming**.

### Architecture

```mermaid
flowchart LR
    subgraph Host["VS Code Extension Host (Node.js, privileged)"]
        EXT["src/extension.ts\nCommands · Status Bar"]
        CORE["src/chat/core.ts\nPure State Machine (ChatCore)"]
        BACK["src/backend/\nDiscovery · Cross-Window Lock · Detached Starter"]
        PAIR["src/pairing/\nPKCE Verifier/Challenge · SecretStorage"]
        REPO["src/repo/\nGit Root · Credential-Stripped Remote"]
        API["src/api/\nLoopback Client · Reconnecting SSE · Transcript"]
        IPC["src/shared/protocol.ts\nTyped Schema Validator"]
    end

    subgraph Panel["Webview Panel (Untrusted Sandbox)"]
        UI["webview/\nReact 19 · DOMPurify · markdown-it"]
    end

    subgraph Local["Local Machine Only (127.0.0.1 / localhost / ::1)"]
        DAF["DevAgentForce Engine\nAgents · Rotation Profiles · MCP · Vault"]
    end

    UI -- "postMessage (validated)" --> IPC
    IPC --> CORE
    CORE --> BACK & PAIR & REPO & API
    API -- "Bearer Token + SSE (redirect: error)" --> DAF
```

| Engineering Choice | Implementation in This Repo | Why It Matters |
|---|---|---|
| **VS Code-free domain core** | [`ChatCore`](src/chat/core.ts), [`Starter`](src/backend/starter.ts), [`bindFolder`](src/repo/binding.ts), [`ChatStream`](src/api/stream.ts), and [`Transcript`](src/chat/transcript.ts) depend only on narrow interfaces (`ChatEnv`, `DiscoveryEnv`, `StarterDeps`, `BindDeps`). | All orchestration, pairing, repo binding, and SSE recovery logic runs in fast Vitest unit tests without booting Electron. |
| **Strict host / webview trust boundary** | [`panelHtml`](src/chat/html.ts) enforces `default-src 'none'`, `connect-src 'none'`, and per-load nonces; [`parseWebviewMessage`](src/shared/protocol.ts) validates every message and strips unknown fields; tokens live exclusively in VS Code `SecretStorage`. | Even a compromised webview cannot read the editor token, make network requests, or pass unvalidated payloads to the host. |
| **Hostile-repo defense** | [`machineValue`](src/shared/settings.ts) ignores `workspaceValue` and `workspaceFolderValue` for `url` and `launcherPath`. [`loopbackOrigin`](src/api/loopback.ts) rejects non-loopback hosts and URL credentials; `fetch` sets `redirect: 'error'`. | A cloned repo's `.vscode/settings.json` cannot redirect your bearer token to an attacker's server or execute an arbitrary launcher binary. |
| **Untrusted agent output handling** | [`renderMarkdown`](webview/markdown.ts) disables raw HTML in `markdown-it`, removes remote image loads, and passes output through `DOMPurify` with an explicit tag/attribute allowlist. Commands in transcripts are display-only. | Prompt-injected Markdown or tool outputs cannot execute scripts in the panel or run shell commands on the host. |
| **Resilient SSE & idempotent sends** | [`ChatStream`](src/api/stream.ts) tracks `seq` / `Last-Event-ID`, detects 45s idle timeouts, reconnects with exponential backoff, and deduplicates replaced items by `id`. Messages carry a stable `client_message_id`. | Network drops, laptop sleep, or backend restarts never lose or duplicate transcript items. |
| **Cross-window safe launcher** | [`discover`](src/backend/discovery.ts) checks `GET /api/version`, `~/.devagentforce/run/launcher.json`, and OS runtime paths; [`Starter`](src/backend/starter.ts) uses an atomic lock file and spawns detached with `shell: false`. | Opening multiple VS Code windows simultaneously never double-starts the daemon or invites shell-injection bugs. |
| **Supply-chain VSIX gate** | [`check-vsix.mjs`](scripts/check-vsix.mjs) parses the `.vsix` ZIP central directory after every package build and fails if source maps, tests, `node_modules`, TypeScript sources, or token patterns are present. | Prevents accidental leakage of development artifacts or secrets into published marketplace packages. |

---

## Key Capabilities

- **Chat & Multi-Tab Cockpit** — Lives in the secondary sidebar (`DevAgentForce`) and opens as independent editor tabs (**Open in Editor Tab**). Keeps per-repo chat history with create, rename, reopen, and **Open in DevAgentForce**.
- **Live Transcript** — Streams incremental tokens, syntax-labeled code blocks with **Copy**, collapsible shell commands and tool calls, collapsed-by-default reasoning, clickable changed-file links (opening VS Code's Git diff), and turn metrics (duration, tokens, cost). Auto-scroll pauses when you scroll up.
- **Smart Composer & Context** — `Enter` sends (`Ctrl/Cmd+Enter` optional via settings), `Shift+Enter` adds a newline, `Escape` stops the active turn, and drafts survive window reloads. Auto-attaches the active file or selection, supports `@` repository file search, image paste/drag-and-drop, and **Add to DevAgentForce Chat** (`Ctrl+Alt+K` / `Cmd+Alt+K`).
- **Git-Aware Safety** — Resolves parent Git roots from subfolders, strips embedded credentials from `origin` remotes before matching, remembers workspace folder choices in multi-root workspaces, never auto-attaches `.gitignore`d files, and rejects paths outside the bound repository.
- **Free & Pro Transparency** — Reads capabilities from `GET /api/client/status` on focus and after limit responses. Shows Pro-gated features (subscription billing, parallel chats, live mid-turn steering, named profiles) with clear inline explanations and never blocks the UI with popups.

---

## Try Without Installing DevAgentForce (Mock Server)

This repository includes a full contract mock server ([`test/mock-server/`](test/mock-server/server.ts)) implementing pairing, SSE streaming, reconnect drops, Free/Pro gating, and real file edits in your test repo:

```bash
npm run mock-server -- --port 3200 --edition pro --auto-approve --repo /path/to/a/git/repo
```

Press `F5` in VS Code (`Run Extension` in [`.vscode/launch.json`](.vscode/launch.json)) to launch an Extension Development Host wired directly to the local workspace.

---

## Verification & Quality Gates

Every check runs across **Ubuntu**, **macOS**, and **Windows** in [GitHub Actions](.github/workflows/ci.yml):

```bash
npm run lint              # ESLint across extension host, webview, and tests
npm run typecheck         # Strict tsc across host, webview, and test tsconfigs
npm test                  # 110 Vitest unit tests (stream, SSE, pairing, security, UI, core)
npm run test:integration  # Real VS Code host + mock server end-to-end suite
npm run package           # Production esbuild bundle + vsce package + VSIX security check
```

---

## Commands & Settings

<details>
<summary>Commands (Command Palette &amp; Menus)</summary>

| Command | Purpose |
|---|---|
| `DevAgentForce: Open Chat` | Focus the chat panel in the secondary sidebar |
| `DevAgentForce: New Chat` | Start a fresh chat for the bound repository |
| `DevAgentForce: Open in Editor Tab` | Open the active chat in an editor tab |
| `DevAgentForce: Stop` | Interrupt the running turn |
| `Add to DevAgentForce Chat` | Attach current file or selection (`Ctrl+Alt+K` / `Cmd+Alt+K`) |
| `DevAgentForce: Connect` | Pair with local DevAgentForce via browser PKCE flow |
| `DevAgentForce: Disconnect` | Remove the stored editor token from VS Code SecretStorage |
| `DevAgentForce: Start DevAgentForce` | Discover and start the local DevAgentForce service |
| `DevAgentForce: Show Logs` | Open extension and launcher output logs |

</details>

<details>
<summary>Settings (<code>devagentforce.*</code>)</summary>

| Setting | Default | Scope | Description |
|---|---|---|---|
| `devagentforce.url` | `http://127.0.0.1:3200` | Machine | Loopback address (`127.0.0.1`, `localhost`, `::1`) of local DevAgentForce |
| `devagentforce.launcherPath` | `""` | Machine | Optional explicit launcher path (empty = auto-discover) |
| `devagentforce.autoStart` | `true` | User / Workspace | Start DevAgentForce automatically when opening chat or sending |
| `devagentforce.autoSave` | `true` | User / Workspace | Save dirty files in the bound repository before sending |
| `devagentforce.attachOpenFile` | `true` | User / Workspace | Automatically attach the active file or selection as a chip |
| `devagentforce.sendWithModifierEnter` | `false` | User / Workspace | Require `Ctrl+Enter` / `Cmd+Enter` to send (`Enter` inserts newline) |

</details>

---

## Repository Layout

```text
src/
  api/        # Loopback HTTP client, SSE parser, reconnecting ChatStream, API types
  backend/    # Launcher discovery, cross-window lock, detached process starter
  chat/       # Pure ChatCore state machine, transcript store, CSP HTML, VS Code hosts
  pairing/    # PKCE-style verifier/challenge pairing + SecretStorage wrapper
  repo/       # Git root resolution, remote credential stripping, path containment
  shared/     # Runtime-validated IPC protocol, machine-setting guard, log redactor
webview/      # React 19 UI, sanitized Markdown renderer, composer, virtualized transcript
test/
  unit/       # 13 Vitest suites covering protocol, security, streaming, UI, and core
  integration/# Real VS Code Extension Host tests via @vscode/test-electron
  mock-server/# Contract-compliant local mock server with fault-injection endpoints
scripts/      # esbuild bundler, test compiler, reproducible icon generator, VSIX verifier
docs/         # Build guide and Entra ID / Open VSX release pipeline docs
```

---

## Documentation & License

- [Building & Installing from Source](docs/building.md)
- [Publishing Guide (Entra ID OIDC & Open VSX)](docs/publishing.md)
- [Contributing](CONTRIBUTING.md) · [Security Policy](SECURITY.md) · [Changelog](CHANGELOG.md)
- **License:** [MIT](LICENSE) (`devagentforce-vscode` is open source; DevAgentForce itself is a separate proprietary service).
