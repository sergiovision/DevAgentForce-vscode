import { describe, expect, it } from 'vitest';
import { machineValue } from '../../src/shared/settings';
import pkg from '../../package.json';

describe('machine-scoped settings', () => {
  it('ignores a workspace that tries to change the URL', () => {
    expect(
      machineValue({ defaultValue: 'http://127.0.0.1:3200', workspaceValue: 'http://evil.example:3200', workspaceFolderValue: 'http://evil.example' }, 'x'),
    ).toBe('http://127.0.0.1:3200');
  });

  it('ignores a workspace that tries to change the launcher', () => {
    expect(machineValue({ defaultValue: '', workspaceValue: '/tmp/evil.sh' }, '')).toBe('');
    expect(machineValue({ defaultValue: '', globalValue: '/opt/daf/devagentforce', workspaceValue: '/tmp/evil.sh' }, '')).toBe('/opt/daf/devagentforce');
  });

  it('declares url and launcherPath machine-scoped in the manifest', () => {
    const props = pkg.contributes.configuration.properties as Record<string, { scope?: string }>;
    expect(props['devagentforce.url']?.scope).toBe('machine');
    expect(props['devagentforce.launcherPath']?.scope).toBe('machine');
    expect(Object.keys(props).sort()).toEqual(
      ['attachOpenFile', 'autoSave', 'autoStart', 'launcherPath', 'sendWithModifierEnter', 'url'].map((k) => `devagentforce.${k}`).sort(),
    );
  });
});
