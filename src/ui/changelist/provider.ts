import * as vscode from 'vscode';
import { ChangelistNode, buildTreeItem } from './nodes';
import { NO_FILES_PLACEHOLDER, VIEW_CHANGELISTS_ID } from '../../shared/constants';
import { TreeType } from '../../shared/types';
import { logger } from '../../shared/logger';

type ViewState = {
  tree: TreeType;
  nodes: Record<string, ChangelistNode | undefined>;
  isMultiRoot: boolean;
  getDefaultWsUri(): vscode.Uri | undefined;
  getRepoWorkspaceUri(name: string): vscode.Uri;
};

export class ChangelistProvider implements vscode.TreeDataProvider<ChangelistNode> {
  private readonly _onChange = new vscode.EventEmitter<any | undefined | null | void>();
  readonly onDidChangeTreeData = this._onChange.event;

  constructor(
    private readonly state: ViewState,
  ) {
    vscode.commands.registerCommand(`${VIEW_CHANGELISTS_ID}.openFile`, (uri: vscode.Uri) => {
      logger.appendLine(`openFile: ${uri.fsPath}`);
      vscode.window.showTextDocument(uri);
    });
  }

  refresh(): void { this._onChange.fire(undefined); }

  getTreeItem(node: ChangelistNode): vscode.TreeItem {
    const item = buildTreeItem(node.key, this.state.tree, this.state.isMultiRoot, node.uri, node.parentKey);
    const uid  = node.parentKey ? `${node.parentKey}::${node.key}` : node.key;
    item.id    = node.key === NO_FILES_PLACEHOLDER ? String(Math.random()) : uid;
    return item;
  }

  getChildren(element: ChangelistNode): ChangelistNode[] {
    // Root level
    if (!element?.key) {
      return Object.keys(this.state.tree)
        .map(k => this._node(k))
        .filter((n): n is ChangelistNode => !!n);
    }

    // Repo-level (multi-root only): children are changelists
    if (this.state.isMultiRoot && !element.parentKey && !element.uri) {
      return Object.keys((this.state.tree[element.key] as TreeType) ?? {})
        .map(k => this._node(k, undefined, element.key))
        .filter((n): n is ChangelistNode => !!n);
    }

    // Changelist-level: children are files
    const clTree: TreeType | undefined = this.state.isMultiRoot
      ? (this.state.tree[element.parentKey!] as TreeType)?.[element.key]
      : (this.state.tree[element.key] as TreeType);

    if (!clTree) { return []; }

    const wsUri = this.state.isMultiRoot && element.parentKey
      ? this.state.getRepoWorkspaceUri(element.parentKey)
      : this.state.getDefaultWsUri();
    if (!wsUri) { return []; }

    return Object.keys(clTree)
      .map(k => {
        const uri = vscode.Uri.file(vscode.Uri.joinPath(wsUri, k).fsPath);
        return this._node(k, uri, element.key);
      })
      .filter((n): n is ChangelistNode => !!n);
  }

  getParent({ key, uri, parentKey }: ChangelistNode): ChangelistNode | undefined {
    if (!parentKey) { return undefined; }
    if (uri) {
      const repoName = this.state.isMultiRoot ? this._repoOf(parentKey) : undefined;
      return this._node(parentKey, undefined, repoName);
    }
    return this.state.isMultiRoot ? this._node(parentKey) : undefined;
  }

  private _repoOf(changelistName: string): string | undefined {
    for (const [repo, sub] of Object.entries(this.state.tree)) {
      if (Object.keys(sub as TreeType).includes(changelistName)) { return repo; }
    }
    return undefined;
  }

  _node(key: string, uri?: vscode.Uri, parentKey?: string): ChangelistNode | undefined {
    const cacheKey = parentKey ? `${parentKey}::${key}` : key;
    if (!this.state.nodes[cacheKey]) {
      this.state.nodes[cacheKey] = new ChangelistNode(key, uri, parentKey);
    }
    return this.state.nodes[cacheKey];
  }
}
