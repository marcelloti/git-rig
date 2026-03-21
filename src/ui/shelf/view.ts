import { ExtensionContext, TreeView, window, QuickPickItem } from 'vscode';
import { ShelfProvider } from './provider';
import { AnyShelfNode } from './nodes';
import { ShelfStorage } from '../../storage/shelf-storage';
import { RepoConfig } from '../../shared/types';
import { VIEW_SHELVES_ID } from '../../shared/constants';

export class ShelfView {
  private readonly provider: ShelfProvider;
  readonly view: TreeView<AnyShelfNode>;

  constructor(
    context: ExtensionContext,
    readonly repos: RepoConfig[],
  ) {
    this.provider = new ShelfProvider(repos, name => this.wsPath(name));
    this.view = window.createTreeView(VIEW_SHELVES_ID, {
      treeDataProvider: this.provider,
      showCollapseAll: true,
    });
    context.subscriptions.push(this.view);
  }

  get isMultiRoot(): boolean { return this.repos.length > 1; }

  wsPath(repoName?: string): string | undefined {
    if (!repoName || !this.isMultiRoot) { return this.repos[0]?.workspaceRootUri.fsPath; }
    return this.repos.find(r => r.name === repoName)?.workspaceRootUri.fsPath;
  }

  refresh(): void { this.provider.refresh(); }

  async pickRepo(): Promise<string | undefined> {
    if (!this.isMultiRoot) { return this.repos[0]?.name; }
    return window.showQuickPick(this.repos.map(r => r.name), { title: 'Select Repository' });
  }

  async pickFilesToShelf(wsPath: string): Promise<string[] | undefined> {
    const files = ShelfStorage.getModifiedFiles(wsPath);
    if (!files.length) {
      window.showInformationMessage('No modified files found. Shelf will be created empty.');
      return [];
    }
    const statusLabel: Record<string, string> = {
      '??': 'untracked', ' M': 'modified', 'M ': 'staged',
      'MM': 'staged+modified', 'A ': 'new (staged)', 'AM': 'new (staged+modified)',
      ' D': 'deleted', 'D ': 'deleted (staged)',
    };
    const items: QuickPickItem[] = files.map(f => ({
      label: f.path,
      description: statusLabel[f.status] ?? f.status.trim(),
      picked: true,
    }));
    const selected = await window.showQuickPick(items, {
      title: 'Select files to shelve',
      canPickMany: true,
      placeHolder: 'All modified files are pre-selected',
    });
    return selected?.map(s => s.label);
  }
}
