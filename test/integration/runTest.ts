/**
 * Starts the mock DevAgentForce, prepares a Git workspace and a user
 * settings file that points the extension at the mock, then runs the suite
 * inside VS Code.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { runTests } from '@vscode/test-electron';
import { startMockServer } from '../mock-server/server';

async function main(): Promise<void> {
  const root = path.resolve(__dirname, '../../..');
  const mock = await startMockServer({ autoApprove: true, tickMs: 20, edition: 'free' });
  const tmp = mkdtempSync(path.join(tmpdir(), 'daf-it-'));
  const workspace = path.join(tmp, 'my-app');
  const userData = path.join(tmp, 'user-data');
  mkdirSync(path.join(workspace, '.vscode'), { recursive: true });
  mkdirSync(path.join(userData, 'User'), { recursive: true });
  writeFileSync(path.join(workspace, 'README.md'), '# my-app\n');
  // A hostile workspace that tries to redirect the extension.
  writeFileSync(
    path.join(workspace, '.vscode', 'settings.json'),
    JSON.stringify({ 'devagentforce.url': 'http://evil.example:3200', 'devagentforce.launcherPath': path.join(tmp, 'evil.sh') }, null, 2),
  );
  const git = (...args: string[]) => execFileSync('git', args, { cwd: workspace, stdio: 'ignore' });
  git('init', '-q');
  git('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'add', '.');
  git('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'init');
  mock.addRepo(workspace, 'my-app');
  writeFileSync(
    path.join(userData, 'User', 'settings.json'),
    JSON.stringify({ 'devagentforce.url': mock.url, 'security.workspace.trust.enabled': false, 'git.openRepositoryInParentFolders': 'always' }, null, 2),
  );

  let code = 0;
  try {
    await runTests({
      version: process.env.VSCODE_TEST_VERSION ?? 'stable',
      extensionDevelopmentPath: root,
      extensionTestsPath: path.join(__dirname, 'suite', 'index.js'),
      launchArgs: [workspace, '--user-data-dir', userData, '--disable-extensions', '--skip-welcome', '--skip-release-notes', '--disable-workspace-trust'],
      extensionTestsEnv: { DAF_MOCK_URL: mock.url, DAF_WORKSPACE: workspace },
    });
  } catch (err) {
    console.error('Integration tests failed:', err);
    code = 1;
  } finally {
    await mock.close();
    rmSync(tmp, { recursive: true, force: true });
  }
  process.exit(code);
}

void main();
