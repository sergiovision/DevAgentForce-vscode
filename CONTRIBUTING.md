# Contributing

Thank you for helping. Bug reports and pull requests are welcome.

## Setup

```bash
npm ci
npm run build        # bundles dist/extension.js and dist/webview/
npm run watch        # rebuilds on change
```

Press F5 in VS Code to start the **Run Extension** configuration.

You do not need DevAgentForce to work on the extension. The mock server implements the editor API contract, including streaming, reconnects, errors, and Free and Pro answers:

```bash
npm run mock-server -- --port 3200 --edition free --auto-approve --repo /path/to/a/git/repo
```

Control routes for manual testing: `POST /__mock/approve`, `/__mock/deny`, `/__mock/drop` (drop all streams), `/__mock/revoke` (401 on the next call), `/__mock/edition` `{"edition":"pro"}`.

See [docs/building.md](docs/building.md) to build the `.vsix` and install it.

## Checks

```bash
npm run lint
npm run typecheck
npm test                  # Vitest unit tests
npm run test:integration  # VS Code + mock server (downloads VS Code once)
npm run package           # builds devagentforce.vsix and checks its contents
```

CI runs all of them on macOS, Windows and Linux.

## Layout

| Path | |
|---|---|
| `src/extension.ts` | Activation, commands, status bar |
| `src/api/` | Editor API client, SSE parser, reconnecting stream, types |
| `src/backend/` | Finding and starting DevAgentForce |
| `src/pairing/` | Pairing flow and token storage |
| `src/repo/` | Git root, remote, repository binding, path checks |
| `src/chat/` | Chat core (no VS Code dependency), panel hosts, VS Code glue |
| `src/shared/` | Typed messages between host and panel, with validation |
| `webview/` | The React panel |
| `test/unit/` | Vitest tests |
| `test/integration/` | Tests that run inside VS Code |
| `test/mock-server/` | Mock DevAgentForce |

## Rules

- TypeScript only, strict. Keep runtime dependencies few.
- The panel makes no network requests and never receives the token. Validate every panel message in `src/shared/protocol.ts`.
- Treat agent output and file names as untrusted. Never run a command found in them.
- Never log tokens, prompts or file contents.
- Write everything yourself. Do not copy code, styles or assets from DevAgentForce or from other vendors' extensions.
