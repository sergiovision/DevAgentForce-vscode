import * as vscode from 'vscode';
import { redact } from './shared/redact';

/**
 * The "DevAgentForce" output channel. Callers log events and outcomes only:
 * never tokens, prompts or file contents.
 */
export class Logger implements vscode.Disposable {
  readonly channel = vscode.window.createOutputChannel('DevAgentForce', { log: true });

  info(line: string): void {
    this.channel.info(redact(line));
  }
  warn(line: string): void {
    this.channel.warn(redact(line));
  }
  error(line: string): void {
    this.channel.error(redact(line));
  }
  show(): void {
    this.channel.show(true);
  }
  dispose(): void {
    this.channel.dispose();
  }
}
