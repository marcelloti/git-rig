import { window } from 'vscode';

class Logger {
  private readonly channel = window.createOutputChannel('GitKit');
  appendLine(msg: string): void { this.channel.appendLine(msg); }
}

export const logger = new Logger();
