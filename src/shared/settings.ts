export interface Inspected<T> {
  defaultValue?: T;
  globalValue?: T;
  workspaceValue?: T;
  workspaceFolderValue?: T;
}

/**
 * Reads a machine-scoped setting from the user's own settings only. A value
 * a workspace sets (a cloned repository's `.vscode/settings.json`) is
 * ignored, so a repository cannot point the extension at another server or
 * make it run another program.
 */
export function machineValue<T>(inspected: Inspected<T> | undefined, fallback: T): T {
  if (!inspected) return fallback;
  if (inspected.globalValue !== undefined) return inspected.globalValue;
  if (inspected.defaultValue !== undefined) return inspected.defaultValue;
  return fallback;
}
