import * as vscode from 'vscode';
import type { Activity } from './chat/core';

const RANK: Record<Activity, number> = { working: 4, waiting: 3, connected: 2, idle: 1, offline: 0 };
const LOOK: Record<Activity, { text: string; tip: string }> = {
  working: { text: '$(sync~spin) DevAgentForce', tip: 'DevAgentForce: an agent is working' },
  waiting: { text: '$(watch) DevAgentForce', tip: 'DevAgentForce: a chat is waiting' },
  connected: { text: '$(check) DevAgentForce', tip: 'DevAgentForce: connected' },
  idle: { text: '$(check) DevAgentForce', tip: 'DevAgentForce: connected' },
  offline: { text: '$(circle-slash) DevAgentForce', tip: 'DevAgentForce: offline' },
};

/** One status bar entry summarizing every open chat. */
export class StatusBar implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem('devagentforce.status', vscode.StatusBarAlignment.Right, 100);
  private readonly states = new Map<number, Activity>();

  constructor() {
    this.item.name = 'DevAgentForce';
    this.item.command = 'devagentforce.openChat';
    this.render();
    this.item.show();
  }

  report(id: number, activity: Activity): void {
    this.states.set(id, activity);
    this.render();
  }

  forget(id: number): void {
    this.states.delete(id);
    this.render();
  }

  private render(): void {
    let best: Activity = 'offline';
    for (const a of this.states.values()) if (RANK[a] > RANK[best]) best = a;
    const look = LOOK[best];
    this.item.text = look.text;
    this.item.tooltip = look.tip;
    this.item.accessibilityInformation = { label: look.tip, role: 'button' };
  }

  dispose(): void {
    this.item.dispose();
  }
}
