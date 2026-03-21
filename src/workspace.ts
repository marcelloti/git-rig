import { workspace, WorkspaceFolder, Uri, WorkspaceConfiguration } from 'vscode';

export class WorkspaceAdapter {
  static get folders(): readonly WorkspaceFolder[] | undefined {
    return workspace.workspaceFolders;
  }

  static get hasWorkspace(): boolean {
    return (workspace.workspaceFolders?.length ?? 0) > 0;
  }

  static get isTrusted(): boolean {
    return workspace.isTrusted;
  }

  static get rootUri(): Uri | undefined {
    return workspace.workspaceFolders?.[0]?.uri;
  }

  static get rootPath(): string | undefined {
    return workspace.workspaceFolders?.[0]?.uri.fsPath;
  }

  static get config(): WorkspaceConfiguration {
    return workspace.getConfiguration();
  }

  static get gitEnabled(): boolean {
    return (this.config.get<{ enabled?: boolean }>('git')?.enabled) ?? true;
  }
}
