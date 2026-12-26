# Building and installing

## Requirements

- Node.js 22 or newer and npm
- Git
- VS Code 1.106 or newer (desktop)

## Build the `.vsix`

```bash
git clone https://github.com/sergiovision/DevAgentForce-vscode.git
cd DevAgentForce-vscode
npm ci
npm run package
```

`npm run package` makes a production build (minified, no source maps), packs it with `vsce` into `devagentforce.vsix` in the repository root, and then runs `scripts/check-vsix.mjs`. That script fails the build if the package contains source maps, sources, tests or anything that looks like a secret.

To run every check first:

```bash
npm run lint
npm run typecheck
npm test                  # unit tests
npm run test:integration  # runs inside VS Code against the mock server; downloads VS Code once
```

To run the integration tests against another VS Code version, set `VSCODE_TEST_VERSION`, for example `VSCODE_TEST_VERSION=1.106.0`. On Linux without a display, use `xvfb-run -a npm run test:integration`.

## Install the `.vsix` in VS Code

Use any one of these:

- **Command line**

  ```bash
  code --install-extension devagentforce.vsix
  ```

  Use `code-insiders` for VS Code Insiders. If `code` is missing on macOS, run **Shell Command: Install 'code' command in PATH** from the Command Palette.

- **Extensions view:** open Extensions (Ctrl+Shift+X, or Cmd+Shift+X on macOS), click the **…** menu, choose **Install from VSIX…**, and pick `devagentforce.vsix`.

- **Explorer:** right-click `devagentforce.vsix` in VS Code's Explorer and choose **Install Extension VSIX**.

Reload the window if VS Code asks you to. The **DevAgentForce** chat then appears in the secondary side bar. If it is hidden, run **DevAgentForce: Open Chat**.

To update, install the new `.vsix` the same way. To remove the extension, run `code --uninstall-extension capitaltools.devagentforce` or uninstall it from the Extensions view. Uninstalling does not stop or remove DevAgentForce itself. Run **DevAgentForce: Disconnect** first if you also want to delete the stored token.

## Run from source (development)

Open the folder in VS Code and press F5. The **Run Extension** configuration builds `dist/` and starts an Extension Development Host with the extension loaded. Run `npm run watch` in a terminal to rebuild on every change.

Without DevAgentForce installed, use the mock server:

```bash
npm run mock-server -- --port 3200 --auto-approve --repo /path/to/a/git/repo
```

## Publishing

See [publishing.md](publishing.md).
