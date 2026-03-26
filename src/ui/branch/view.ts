import * as vscode from 'vscode';
import { Branch, BranchKind, listBranches } from '../../git/branches';
import { RepoConfig } from '../../shared/types';
import { VIEW_BRANCHES_ID } from '../../shared/constants';

// ── Node types ────────────────────────────────────────────────────────────────

export class BranchGroupNode extends vscode.TreeItem {
  readonly kind = 'group' as const;

  constructor(
    readonly label: string,
    readonly branchKind: BranchKind,
    readonly wsPath: string,
  ) {
    super(label, vscode.TreeItemCollapsibleState.Expanded);
    this.contextValue = 'branch-group';
    this.iconPath     = new vscode.ThemeIcon(branchKind === 'local' ? 'git-branch' : 'cloud');
  }
}

export class BranchNode extends vscode.TreeItem {
  readonly kind = 'branch' as const;

  constructor(
    readonly branch: Branch,
    readonly wsPath: string,
  ) {
    super(branch.name, vscode.TreeItemCollapsibleState.None);

    if (branch.isCurrent) {
      this.contextValue = 'branch-current';
      this.iconPath     = new vscode.ThemeIcon('git-branch', new vscode.ThemeColor('gitDecoration.addedResourceForeground'));
      this.description  = '● current';
    } else if (branch.kind === 'remote') {
      this.contextValue = 'branch-remote';
      this.iconPath     = new vscode.ThemeIcon('cloud');
    } else {
      this.contextValue = 'branch-local';
      this.iconPath     = new vscode.ThemeIcon('git-branch');
    }

    if (branch.upstream && !branch.isCurrent) { this.description = branch.upstream; }

    this.tooltip = new vscode.MarkdownString(
      `**${branch.name}**`
      + (branch.upstream ? `\n\nTracking: \`${branch.upstream}\`` : '')
      + (branch.isCurrent ? '\n\n_current branch_' : '')
    );
  }
}

export type AnyBranchNode = BranchGroupNode | BranchNode;

// ── TreeDataProvider ──────────────────────────────────────────────────────────

class BranchProvider implements vscode.TreeDataProvider<AnyBranchNode> {
  private readonly _onChange = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this._onChange.event;

  private _cache: Branch[] = [];
  private _filter = '';

  constructor(private readonly repos: RepoConfig[]) {}

  refresh(): void { this._onChange.fire(); }

  setFilter(text: string): void {
    this._filter = text.trim().toLowerCase();
    this._onChange.fire();
  }

  get filter(): string { return this._filter; }

  getTreeItem(node: AnyBranchNode): vscode.TreeItem { return node; }

  async getChildren(node?: AnyBranchNode): Promise<AnyBranchNode[]> {
    if (node instanceof BranchGroupNode) {
      return this._cache
        .filter(b => b.kind === node.branchKind)
        .filter(b => !this._filter || b.name.toLowerCase().includes(this._filter))
        .sort((a, b) => {
          if (a.isCurrent) { return -1; }
          if (b.isCurrent) { return  1; }
          return a.name.localeCompare(b.name);
        })
        .map(b => new BranchNode(b, node.wsPath));
    }

    if (node instanceof BranchNode) { return []; }

    // Root: fetch branches, build group nodes
    const wsPath = this.repos[0]?.workspaceRootUri.fsPath;
    if (!wsPath) { return []; }

    this._cache = await listBranches(wsPath);

    const matches = (b: Branch) => !this._filter || b.name.toLowerCase().includes(this._filter);
    const groups: AnyBranchNode[] = [];
    if (this._cache.some(b => b.kind === 'local'  && matches(b))) {
      groups.push(new BranchGroupNode('Local Branches',  'local',  wsPath));
    }
    if (this._cache.some(b => b.kind === 'remote' && matches(b))) {
      groups.push(new BranchGroupNode('Remote Branches', 'remote', wsPath));
    }
    return groups;
  }
}

// ── View wrapper ──────────────────────────────────────────────────────────────

export class BranchView {
  private readonly provider: BranchProvider;
  readonly view: vscode.TreeView<AnyBranchNode>;

  constructor(context: vscode.ExtensionContext, readonly repos: RepoConfig[]) {
    this.provider = new BranchProvider(repos);
    this.view     = vscode.window.createTreeView(VIEW_BRANCHES_ID, {
      treeDataProvider: this.provider,
      showCollapseAll:  false,
    });
    context.subscriptions.push(this.view);
  }

  get wsPath(): string { return this.repos[0]?.workspaceRootUri.fsPath ?? ''; }

  get filter(): string { return this.provider.filter; }

  refresh(): void { this.provider.refresh(); }

  setFilter(text: string): void {
    this.provider.setFilter(text);
    this.view.message = text.trim() ? `Filter: "${text.trim()}"` : undefined;
  }
}
