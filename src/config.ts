import * as vscode from 'vscode';
import { DEFAULT_URL } from './backend/discovery';
import type { CoreSettings } from './chat/core';
import { machineValue } from './shared/settings';

export const SECTION = 'devagentforce';

export function machineSettings(): { url: string; launcherPath: string } {
  const cfg = vscode.workspace.getConfiguration(SECTION);
  const url = machineValue(cfg.inspect<string>('url'), DEFAULT_URL);
  const launcherPath = machineValue(cfg.inspect<string>('launcherPath'), '');
  return { url: typeof url === 'string' && url ? url : DEFAULT_URL, launcherPath: typeof launcherPath === 'string' ? launcherPath : '' };
}

export function coreSettings(): CoreSettings {
  const cfg = vscode.workspace.getConfiguration(SECTION);
  return {
    autoStart: cfg.get<boolean>('autoStart', true),
    autoSave: cfg.get<boolean>('autoSave', true),
    attachOpenFile: cfg.get<boolean>('attachOpenFile', true),
    sendWithModifierEnter: cfg.get<boolean>('sendWithModifierEnter', false),
  };
}
