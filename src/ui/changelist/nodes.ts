import * as vscode from 'vscode';
import { NO_FILES_PLACEHOLDER, LABEL_SEPARATOR, VIEW_CHANGELISTS_ID } from '../../shared/constants';
import { TreeType } from '../../shared/types';

/**
 * Represents a node in the Changelists tree.
 * - Top-level (multi-root): repo node (no parentKey, no uri)
 * - Second-level: changelist node (parentKey = repo name in multi-root, or undefined in single-root)
 * - Third-level: file node (has uri, parentKey = changelist name)
 */
export class ChangelistNode {
  constructor(
    readonly key: string,
    readonly uri?: vscode.Uri,
    readonly parentKey?: string,
  ) {}
}

// Alias kept for import compatibility
export { ChangelistNode as Key };

// ─── Tree item classes ────────────────────────────────────────────────────────

export class RepoItem implements vscode.TreeItem {
  readonly contextValue    = 'changelistRoot';
  readonly iconPath        = new vscode.ThemeIcon('repo');
  readonly collapsibleState = vscode.TreeItemCollapsibleState.Expanded;
  readonly label: string;
  readonly tooltip: vscode.MarkdownString;

  constructor(readonly key: string, changelistCount: number) {
    this.label   = key;
    this.tooltip = new vscode.MarkdownString(
      `$(repo) **${key}** — ${changelistCount} changelist${changelistCount !== 1 ? 's' : ''}`
    );
  }
}

export class ChangelistItem implements vscode.TreeItem {
  readonly contextValue    = 'changelist';
  readonly iconPath        = new vscode.ThemeIcon('list-unordered');
  readonly collapsibleState = vscode.TreeItemCollapsibleState.Collapsed;
  readonly label: string;
  readonly tooltip: vscode.MarkdownString;

  constructor(readonly key: string, fileCount: number) {
    this.label   = `${key}${LABEL_SEPARATOR}(${fileCount} file${fileCount !== 1 ? 's' : ''})`;
    this.tooltip = new vscode.MarkdownString(`$(zap) **${key}**`);
  }
}

export class FileItem implements vscode.TreeItem {
  readonly contextValue = 'filePath';
  readonly label        = this.key;
  readonly resourceUri?: vscode.Uri;
  readonly tooltip      = `File: ${this.key}`;
  readonly command?: vscode.Command;

  constructor(readonly key: string, uri?: vscode.Uri) {
    this.resourceUri = uri;
    if (key !== NO_FILES_PLACEHOLDER && uri) {
      this.command = {
        command: `${VIEW_CHANGELISTS_ID}.openFile`,
        title: 'Open File',
        arguments: [uri],
      };
    }
  }
}

export function buildTreeItem(
  key: string,
  tree: TreeType,
  isMultiRoot: boolean,
  uri?: vscode.Uri,
  parentKey?: string
): vscode.TreeItem {
  if (uri) { return new FileItem(key, uri); }

  if (isMultiRoot && !parentKey) {
    return new RepoItem(key, Object.keys((tree[key] as TreeType) ?? {}).length);
  }

  const clTree: TreeType | undefined = isMultiRoot
    ? (tree[parentKey!] as TreeType)?.[key]
    : (tree[key] as TreeType);

  const fileCount = Object.keys(clTree ?? {}).filter(k => k !== NO_FILES_PLACEHOLDER).length;
  return new ChangelistItem(key, fileCount);
}
