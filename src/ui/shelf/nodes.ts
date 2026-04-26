import * as vscode from 'vscode';
import { ShelfEntry } from '../../shared/types';
import { Commands } from '../../shared/constants';

export class ShelfRepoNode {
  readonly kind = 'repo' as const;
  constructor(readonly name: string, readonly wsPath: string) {}
}

export class ShelfNode {
  readonly kind = 'shelf' as const;
  constructor(readonly entry: ShelfEntry, readonly wsPath: string) {}
}

export class ShelfFileNode {
  readonly kind = 'file' as const;
  constructor(
    readonly filePath: string,
    readonly wsPath: string,
    readonly shelfEntry: ShelfEntry,
  ) {}
}

export type AnyShelfNode = ShelfRepoNode | ShelfNode | ShelfFileNode;

// ─── Tree item builders ───────────────────────────────────────────────────────

export function buildShelfTreeItem(node: AnyShelfNode): vscode.TreeItem {
  if (node instanceof ShelfRepoNode) {
    const item = new vscode.TreeItem(node.name, vscode.TreeItemCollapsibleState.Expanded);
    item.contextValue = 'shelfRepo';
    item.iconPath     = new vscode.ThemeIcon('repo');
    return item;
  }

  if (node instanceof ShelfNode) {
    const { entry } = node;
    const count = entry.trackedFiles.length + entry.untrackedFiles.length;
    const date  = new Date(entry.createdAt).toLocaleDateString();
    const item  = new vscode.TreeItem(entry.name, vscode.TreeItemCollapsibleState.Collapsed);
    item.contextValue = 'shelf';
    item.iconPath     = new vscode.ThemeIcon('archive');
    item.description  = `${date} · ${count} file${count !== 1 ? 's' : ''}`;
    item.tooltip      = new vscode.MarkdownString(
      `**${entry.name}**\n\nShelved: ${new Date(entry.createdAt).toLocaleString()}\n\nFiles: ${count}`
    );
    return item;
  }

  // ShelfFileNode — click opens diff view
  const item = new vscode.TreeItem(node.filePath);
  item.contextValue = 'shelfFile';
  item.iconPath     = new vscode.ThemeIcon('file');
  item.description  = node.shelfEntry.untrackedFiles.includes(node.filePath) ? 'new' : 'modified';
  item.command      = {
    command:   Commands.shelf.diffFile,
    title:     'Compare with Original',
    arguments: [node],
  };
  return item;
}
