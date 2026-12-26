# Security

## Reporting a vulnerability

Please report security problems privately through GitHub's **Report a vulnerability** button on the repository's Security tab, not in a public issue. We aim to answer within five working days.

## How the extension protects you

- **Local only.** It contacts DevAgentForce only at a loopback address (`127.0.0.1`, `localhost`, `::1`) and refuses anything else. Requests never follow redirects, so the token cannot be carried off the machine.
- **Settings a repository cannot change.** `devagentforce.url` and `devagentforce.launcherPath` are machine settings. Values from a workspace's `.vscode/settings.json` are ignored.
- **Token handling.** The editor token is obtained by pairing (a random verifier and its SHA-256 challenge), stored only in VS Code's secret storage, tied to the address that issued it, and removed by **Disconnect**.
- **Isolated panel.** The chat panel runs under a strict content security policy with a per-load nonce, loads no remote content, makes no network requests and never receives the token. Every message it sends is validated by the extension host.
- **Untrusted output.** Agent output is rendered as Markdown without raw HTML and sanitized. Links open only for `http` and `https`. Commands and file names in agent output are shown as text and never run.
- **Paths.** Only files inside the bound repository can be attached or opened from the chat. Git-ignored files are never attached automatically.
- **Workspace trust.** In an untrusted workspace, sending messages and starting DevAgentForce are disabled.
- **Starting DevAgentForce.** The launcher runs detached with fixed arguments and no shell. The extension never downloads or runs an installer.
- **No telemetry.** Logs never include tokens, prompts or file contents.
