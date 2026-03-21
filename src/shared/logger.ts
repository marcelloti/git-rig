import { window } from 'vscode';

class Logger {
  private readonly channel = window.createOutputChannel('GitRig');
  appendLine(msg: string): void { this.channel.appendLine(msg); }
}

export const logger = new Logger();
