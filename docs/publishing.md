# Publishing

The release workflow builds the `.vsix` on every version tag. Nothing here publishes automatically.

> **Currently disabled:** the `marketplace` and `openvsx` jobs were removed from `release.yml` until the publisher and tokens below are set up. The workflow only builds the `.vsix` and attaches it to a draft GitHub release. To publish to the marketplaces again, add those jobs back and create both environments with required reviewers.

## 1. Create the `capitaltools` publisher (once)

1. Sign in to the [Visual Studio Marketplace publisher management page](https://marketplace.visualstudio.com/manage) with the Microsoft account that should own the publisher.
2. Click **Create publisher**. ID: `capitaltools` (it must match `publisher` in `package.json`). Name: `Capital Tools`.
3. Add the people who may publish as members of the publisher.

## 2. VS Code Marketplace with Microsoft Entra ID (no personal access token)

`vsce` can publish with a Microsoft Entra ID token from the Azure CLI, so no long-lived personal access token is needed.

### Azure setup (once)

1. In the Microsoft Entra admin centre, create an app registration, for example `devagentforce-vscode-release`.
2. Under **Certificates & secrets → Federated credentials**, add a **GitHub Actions** credential:
   - Organization: `sergiovision`, repository: `DevAgentForce-vscode`
   - Entity type: **Environment**, name: `marketplace`
3. Note the **Application (client) ID** and the **Directory (tenant) ID**. You also need a subscription ID the app can log in to (it needs no role on it), or use `allow-no-subscriptions`.
4. Add the app's service principal as a member of the `capitaltools` publisher with the **Contributor** role. On the publisher's **Members** page, add it by the service principal's object ID.

### GitHub setup (once)

1. In the repository settings, create the environment `marketplace` and add **Required reviewers**. This is the manual approval.
2. Add environment secrets: `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`.

### Publishing manually

```bash
az login                              # an account that is a publisher member
npx vsce publish --azure-credential --packagePath devagentforce.vsix
```

In CI the workflow runs `azure/login` with OpenID Connect, then the same `vsce publish --azure-credential` command.

## 3. Open VSX

1. Sign in at [open-vsx.org](https://open-vsx.org) with GitHub and sign the Eclipse publisher agreement.
2. Create the namespace once: `npx ovsx create-namespace capitaltools -p <token>`. Ask for namespace verification through the Open VSX issue tracker so the extension shows as verified.
3. Create an access token in your Open VSX settings and store it as the `OVSX_PAT` secret of the `openvsx` environment in GitHub. Give that environment required reviewers too.

Manual publish:

```bash
npx ovsx publish devagentforce.vsix -p "$OVSX_PAT"
```

## 4. Releasing

1. Update `version` in `package.json` and the `CHANGELOG.md` entry.
2. Run the checks: `npm run lint && npm run typecheck && npm test && npm run package`.
3. Tag and push: `git tag v0.1.0 && git push origin v0.1.0`.
4. The **Release** workflow builds and checks the `.vsix`, attaches it to a draft GitHub release. Publish the draft with `gh release edit vX.Y.Z --draft=false`.
5. Once the marketplace jobs are added back, approve each environment in the workflow run to publish.

## Marketplace readiness checklist

Checked before the first release:

- [x] `publisher` is `capitaltools` and `name` is `devagentforce`, so the ID is `capitaltools.devagentforce`. `displayName`, `description`, `version`, `license` (MIT), `repository`, `bugs`, `homepage`, `pricing: Free` and `galleryBanner` are all set.
- [x] `engines.vscode` is `^1.106.0`, and the integration suite passes on VS Code 1.106.0 and 1.151.1.
- [x] The icon is a 128×128 PNG (`media/icon.png`). The Marketplace does not accept SVG icons.
- [x] Categories (`AI`, `Chat`) and keywords come from the allowed set; there are at most 30 keywords.
- [x] README, CHANGELOG, LICENSE and SECURITY are in the package. The README has no relative images; its relative links are rewritten by `vsce` to point at the GitHub repository.
- [x] `extensionKind: ["ui"]`, plus `capabilities.untrustedWorkspaces` and `virtualWorkspaces` are declared.
- [x] No telemetry, and no proposed APIs (`enabledApiProposals`), which the Marketplace would reject.
- [x] The package is bundled and minified, with no `node_modules`, source maps, sources, tests or secrets (`scripts/check-vsix.mjs`).
- [x] `vsce package` produces no warnings.
- [ ] The `capitaltools` publisher exists and has the release identity as a member (step 1 above).
- [ ] The repository is public on GitHub at `sergiovision/DevAgentForce-vscode`, because the README and `repository` link there.
