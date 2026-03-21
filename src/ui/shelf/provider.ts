import * as vscode from 'vscode';
import { AnyShelfNode, ShelfRepoNode, ShelfNode, ShelfFileNode, buildShelfTreeItem } from './nodes';
import { ShelfStorage } from '../../storage/shelf-storage';
import { RepoConfig } from '../../shared/types';

export class ShelfProvider implements vscode.TreeDataProvider<AnyShelfNode> {
  private readonly _onChange = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this._onChange.event;

  constructor(
    private readonly repos: RepoConfig[],
    private readonly getWsPath: (name: string) => string | undefined,
  ) {}

  get isMultiRoot(): boolean { return this.repos.length > 1; }

  refresh(): void { this._onChange.fire(); }

  getTreeItem(node: AnyShelfNode): vscode.TreeItem { return buildShelfTreeItem(node); }

  getChildren(node?: AnyShelfNode): AnyShelfNode[] {
    if (!node) {
      if (this.isMultiRoot) {
        return this.repos.map(r => new ShelfRepoNode(r.name, this.getWsPath(r.name) ?? ''));
      }
      const repo = this.repos[0];
      const wsPath = repo ? (this.getWsPath(repo.name) ?? '') : '';
      return wsPath ? ShelfStorage.list(wsPath, repo.name).map(e => new ShelfNode(e, wsPath)) : [];
    }

    if (node instanceof ShelfRepoNode) {
      return ShelfStorage.list(node.wsPath, node.name).map(e => new ShelfNode(e, node.wsPath));
    }

    if (node instanceof ShelfNode) {
      return [
        ...node.entry.trackedFiles,
        ...node.entry.untrackedFiles,
      ].map(f => new ShelfFileNode(f, node.wsPath, node.entry));
    }

    return [];
  }
}
