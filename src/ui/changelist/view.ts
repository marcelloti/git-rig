import * as vscode from 'vscode';
import { window, TreeView, DataTransfer, DataTransferItem, TreeDragAndDropController,
         ExtensionContext, workspace, Uri, RelativePattern, QuickPickItem, CancellationToken } from 'vscode';
import { ChangelistNode } from './nodes';
import { ChangelistProvider } from './provider';
import { ChangelistStorage, ChangelistDocument } from '../../storage/changelist-storage';
import { Git, GitOp } from '../../git/commands';
import { addToExclude, removeFromExclude } from '../../git/exclude';
import { getRepoStatus, isUntracked as checkUntracked } from '../../git/status';
import { Msg, InitChoice, NO_FILES_PLACEHOLDER, LABEL_SEPARATOR, PATH_DELIM_RE, VIEW_CHANGELISTS_ID } from '../../shared/constants';
import { store } from '../../shared/store';
import { logger } from '../../shared/logger';
import { TreeType, RepoConfig } from '../../shared/types';

type RepoEntry = RepoConfig & { storage: ChangelistStorage };

import { ShelfStorage } from '../../storage/shelf-storage';
import { DND_MIME_CHANGELIST, DND_MIME_SHELF, DND_MIME_URI_LIST, dragState } from '../../shared/constants';

/** Extract array from a DataTransferItem — handles same-tree .value, cross-tree dragState fallback. */
async function readTransferData<T>(item: DataTransferItem, mime: string): Promise<T[]> {
  const v = item.value;
  if (Array.isArray(v)) { return v; }
  // Cross-tree: VSCode doesn't share .value — use shared in-memory state
  if (dragState.mime === mime && Array.isArray(dragState.data)) { return dragState.data; }
  try {
    const str = typeof v === 'string' ? v : await item.asString();
    if (str) { const parsed = JSON.parse(str); if (Array.isArray(parsed)) { return parsed; } }
  } catch { /**/ }
  return [];
}

// ─── Drag & Drop controller ──────────────────────────────────────────────────

class ChangelistDnD implements TreeDragAndDropController<ChangelistNode> {
  readonly dropMimeTypes = [DND_MIME_CHANGELIST, DND_MIME_SHELF, DND_MIME_URI_LIST];
  readonly dragMimeTypes = [DND_MIME_CHANGELIST];

  constructor(private readonly view: ChangelistView) {}

  handleDrag(sources: readonly ChangelistNode[], dataTransfer: DataTransfer): void {
    const files = sources.filter(n => n.uri); // only file nodes have uri
    if (!files.length) { return; }
    const data = files.map(n => ({ key: n.key, parentKey: n.parentKey }));
    dragState.data = data;
    dragState.mime = DND_MIME_CHANGELIST;
    dataTransfer.set(DND_MIME_CHANGELIST, new DataTransferItem(data));
  }

  async handleDrop(target: ChangelistNode | undefined, dataTransfer: DataTransfer): Promise<void> {
    if (!target) { return; }
    logger.appendLine(`[CL DnD] drop on "${target.key}"`);

    // Resolve target changelist name
    const targetCl = this.resolveTargetChangelist(target);
    if (!targetCl) { return; }

    // ── Drop from within changelist tree (move between changelists) ─────
    const clData = dataTransfer.get(DND_MIME_CHANGELIST);
    if (clData) {
      const items = await readTransferData<{ key: string; parentKey?: string }>(clData, DND_MIME_CHANGELIST);
      for (const item of items) {
        const loc = this.view.findFileLocation(item.key)
          ?? { changelistName: item.parentKey ?? '', repoName: undefined };
        if (loc.changelistName === targetCl.clName && loc.repoName === targetCl.repoName) { continue; }
        // Move is just a tree operation — file stays hidden the same way
        await this.view.removeFileFromChangelist(loc.changelistName, item.key, loc.repoName);
        await this.view.addFileToChangelist(targetCl.clName, item.key, targetCl.repoName);
      }
      await this.view.onTreeChange();
      return;
    }

    // ── Drop from shelf tree — apply from shelf, add to changelist ─────
    const shelfData = dataTransfer.get(DND_MIME_SHELF);
    if (shelfData) {
      logger.appendLine(`[CL DnD] shelf drop received`);
      const items = await readTransferData<{
        filePath: string; shelfId: string; repoName: string; wsPath: string;
      }>(shelfData, DND_MIME_SHELF);
      for (const item of items) {
        try {
          const shelves = ShelfStorage.list(item.wsPath, item.repoName);
          const entry = shelves.find(s => s.id === item.shelfId);
          if (!entry) { continue; }
          ShelfStorage.applyFile(entry, item.filePath, item.wsPath);
          await this.view.addFileAndHide(targetCl.clName, item.filePath, targetCl.repoName);
          ShelfStorage.removeFile(entry, item.filePath, item.wsPath);
        } catch (err) {
          logger.appendLine(`[DnD shelf→cl] ${(err as Error).message}`);
        }
      }
      await this.view.onTreeChange();
      return;
    }

    // ── Drop from SCM panel (uri-list) — uses centralized addFileAndHide ─
    const uriData = dataTransfer.get(DND_MIME_URI_LIST);
    if (uriData) {
      const raw = await uriData.asString();
      const uris = raw.split('\n').map(u => u.trim()).filter(Boolean);
      const wsPath = this.view.getRepoWorkspacePath(targetCl.repoName) ?? '';
      for (const uriStr of uris) {
        try {
          const fsPath = Uri.parse(uriStr).fsPath;
          const relative = fsPath.replace(wsPath, '');
          const fileName = relative.startsWith('/') || relative.startsWith('\\')
            ? relative.slice(1) : relative;
          await this.view.addFileAndHide(targetCl.clName, fileName, targetCl.repoName);
        } catch { /**/ }
      }
      await this.view.onTreeChange();
    }
  }

  private resolveTargetChangelist(target: ChangelistNode): { clName: string; repoName?: string } | null {
    // Dropped on a changelist node → parentKey is repo, key is changelist name
    if (!target.uri) {
      const clName = this.view.transformChangelistName(target.key);
      return { clName, repoName: target.parentKey };
    }
    // Dropped on a file node → use its parent changelist
    if (target.parentKey) {
      const loc = this.view.findFileLocation(target.key);
      if (loc) { return { clName: loc.changelistName, repoName: loc.repoName }; }
      return { clName: this.view.transformChangelistName(target.parentKey), repoName: undefined };
    }
    return null;
  }
}

// ─── View ─────────────────────────────────────────────────────────────────────

export class ChangelistView {
  readonly view: TreeView<ChangelistNode>;
  private readonly provider: ChangelistProvider;

  tree: TreeType = {};
  nodes: Record<string, ChangelistNode | undefined> = {};

  private repos: RepoEntry[];
  private debounce: NodeJS.Timeout | null = null;
  private writingRepos = new Set<string>();

  get isMultiRoot(): boolean { return this.repos.length > 1; }
  getTree(): TreeType { return this.tree; }

  /** Resolve repoName — in single-root returns the actual name instead of undefined. */
  resolveRepoName(name?: string): string { return name ?? this.repos[0]?.name ?? ''; }

  getDefaultWsUri(): Uri | undefined {
    return this.repos[0]?.workspaceRootUri;
  }

  getRepoWorkspaceUri(name: string): Uri {
    return this.repos.find(r => r.name === name)?.workspaceRootUri ?? this.repos[0].workspaceRootUri;
  }

  getRepoWorkspacePath(name?: string): string | undefined {
    if (!name || !this.isMultiRoot) { return this.repos[0]?.workspaceRootUri.fsPath; }
    return this.repos.find(r => r.name === name)?.workspaceRootUri.fsPath;
  }

  getRepoGitDir(name?: string): string | undefined {
    if (!name || !this.isMultiRoot) { return this.repos[0]?.gitRootPath; }
    return this.repos.find(r => r.name === name)?.gitRootPath;
  }

  getRepoNames(): string[] { return this.repos.map(r => r.name); }

  // ─── Centralized SCM hide/show ────────────────────────────────────────────

  /** Add file to changelist and hide from native Git SCM.
   *  Handles unstaging, assume-unchanged, and .git/info/exclude. */
  public async addFileAndHide(clName: string, fileName: string, repoName?: string): Promise<void> {
    const wsPath = this.getRepoWorkspacePath(repoName) ?? '';
    const gitDir = this.getRepoGitDir(repoName);

    // Unstage if the file is in the index
    await Git.try(GitOp.ResetHead, wsPath, fileName);

    await this.addFileToChangelist(clName, fileName, repoName);

    if (await this.isUntracked(fileName, undefined, repoName)) {
      if (gitDir) { addToExclude(gitDir, fileName); }
      await vscode.commands.executeCommand('git.refresh');
    } else {
      await Git.try(GitOp.AssumeUnchanged, wsPath, fileName);
    }
  }

  /** Remove file from changelist and show in native Git SCM.
   *  Reverses assume-unchanged and .git/info/exclude. */
  public async removeFileAndShow(clName: string, fileName: string, repoName?: string): Promise<void> {
    const wsPath = this.getRepoWorkspacePath(repoName) ?? '';
    const gitDir = this.getRepoGitDir(repoName);

    await this.removeFileFromChangelist(clName, fileName, repoName);
    if (gitDir) { removeFromExclude(gitDir, fileName); }
    if (!(await this.isUntracked(fileName, undefined, repoName))) {
      await Git.try(GitOp.UnassumeUnchanged, wsPath, fileName);
    }
    await vscode.commands.executeCommand('git.refresh');
  }

  /** Un-hide a file so git can see its changes (for shelve/export). Re-hide with hideFile(). */
  public async unhideFile(fileName: string, repoName?: string): Promise<void> {
    const wsPath = this.getRepoWorkspacePath(repoName) ?? '';
    const gitDir = this.getRepoGitDir(repoName);
    if (gitDir) { removeFromExclude(gitDir, fileName); }
    await Git.try(GitOp.UnassumeUnchanged, wsPath, fileName);
  }

  /** Re-hide a file after unhideFile(). */
  public async hideFile(fileName: string, repoName?: string): Promise<void> {
    const wsPath = this.getRepoWorkspacePath(repoName) ?? '';
    const gitDir = this.getRepoGitDir(repoName);
    if (await this.isUntracked(fileName, undefined, repoName)) {
      if (gitDir) { addToExclude(gitDir, fileName); }
    } else {
      await Git.try(GitOp.AssumeUnchanged, wsPath, fileName);
    }
  }

  getChangelistNames(repoName?: string): string[] {
    if (this.isMultiRoot) {
      if (repoName) { return Object.keys((this.tree[repoName] as TreeType) ?? {}); }
      return Object.values(this.tree).flatMap(sub => Object.keys(sub as TreeType));
    }
    return Object.keys(this.tree);
  }

  findFileLocation(filePath: string): { changelistName: string; repoName?: string } | null {
    if (this.isMultiRoot) {
      for (const [repo, clTree] of Object.entries(this.tree)) {
        for (const [cl, files] of Object.entries(clTree as TreeType)) {
          if (Object.keys(files as TreeType).includes(filePath)) {
            return { changelistName: cl, repoName: repo };
          }
        }
      }
    } else {
      for (const [cl, files] of Object.entries(this.tree)) {
        if (Object.keys(files as TreeType).includes(filePath)) { return { changelistName: cl }; }
      }
    }
    return null;
  }

  // ─── Private tree helpers ─────────────────────────────────────────────────

  private getCL(name: string, repoName?: string): TreeType | null {
    if (this.isMultiRoot) {
      return ((this.tree[repoName!] as TreeType)?.[name] as TreeType) ?? null;
    }
    return (this.tree[name] as TreeType) ?? null;
  }

  private setCL(name: string, value: TreeType, repoName?: string): void {
    if (this.isMultiRoot && repoName) {
      if (!this.tree[repoName]) { this.tree[repoName] = {}; }
      (this.tree[repoName] as TreeType)[name] = value;
    } else {
      this.tree[name] = value;
    }
  }

  private delCL(name: string, repoName?: string): void {
    if (this.isMultiRoot && repoName) {
      delete (this.tree[repoName] as TreeType)?.[name];
      delete this.nodes[`${repoName}::${name}`];
    } else {
      delete this.tree[name];
      delete this.nodes[name];
    }
  }

  // ─── Refresh ──────────────────────────────────────────────────────────────

  private async doRefresh(fromFile?: boolean): Promise<void> {
    if (fromFile && this.repos.length) {
      try {
        await this.loadTreeFile();
      } catch {
        // Config file may not exist yet — not an error worth surfacing.
        logger.appendLine('[Info] Changelists config not readable (may not exist yet).');
        return;
      }
    }
    this.provider.refresh();
  }

  public async scheduleRefresh(fromFile?: boolean): Promise<void> {
    if (this.debounce) { clearTimeout(this.debounce); }
    this.debounce = setTimeout(() => this.doRefresh(fromFile), 200);
  }

  private async reloadRepo(repoName: string): Promise<void> {
    const repo = this.repos.find(r => r.name === repoName);
    if (!repo) { return; }
    const prev = this.isMultiRoot ? (this.tree[repoName] as TreeType) : this.tree;
    try {
      const updated = await this.loadRepo(repo);
      if (this.isMultiRoot) { this.tree[repoName] = updated; }
      else                  { this.tree = updated; }
    } catch (err) {
      logger.appendLine(`[Error] Reload "${repoName}": ${(err as Error).message}`);
      if (this.isMultiRoot) { this.tree[repoName] = prev ?? {}; }
    }
    this.provider.refresh();
  }

  private scheduleRepoReload(repoName: string): void {
    if (this.debounce) { clearTimeout(this.debounce); }
    this.debounce = setTimeout(() => this.reloadRepo(repoName), 300);
  }

  // ─── Constructor ──────────────────────────────────────────────────────────

  constructor(context: ExtensionContext, readonly config: { id: string; repos: RepoConfig[] }) {
    this.repos = config.repos.map(r => ({
      ...r,
      storage: new ChangelistStorage(r.workspaceRootUri),
    }));

    this.provider = new ChangelistProvider(this);

    this.view = window.createTreeView(config.id, {
      treeDataProvider: this.provider,
      showCollapseAll: true,
      canSelectMany: true,
      dragAndDropController: new ChangelistDnD(this),
    });
    context.subscriptions.push(this.view);

    const origDispose = this.view.dispose.bind(this.view);
    this.view.dispose = () => { this.dispose(); origDispose(); (this as any).view = null; };

    for (const repo of this.repos) {
      const name    = repo.name;
      const watcher = workspace.createFileSystemWatcher(
        new RelativePattern(repo.workspaceRootUri, '.vscode/changelists.json')
      );
      const handle = () => { if (!this.writingRepos.has(name)) { this.scheduleRepoReload(name); } };
      watcher.onDidChange(handle);
      watcher.onDidCreate(handle);
      context.subscriptions.push(watcher);
    }
  }

  /** Re-build internal repo list after repos are discovered. */
  public updateRepos(context: ExtensionContext): void {
    this.repos = this.config.repos.map(r => ({
      ...r,
      storage: new ChangelistStorage(r.workspaceRootUri),
    }));

    // Set up file watchers for newly discovered repos
    for (const repo of this.repos) {
      const name    = repo.name;
      const watcher = workspace.createFileSystemWatcher(
        new RelativePattern(repo.workspaceRootUri, '.vscode/changelists.json')
      );
      const handle = () => { if (!this.writingRepos.has(name)) { this.scheduleRepoReload(name); } };
      watcher.onDidChange(handle);
      watcher.onDidCreate(handle);
      context.subscriptions.push(watcher);
    }
  }

  // ─── Git helpers ──────────────────────────────────────────────────────────

  public async getGitStatus(repoName?: string): Promise<string[]> {
    const repo = repoName ? this.repos.find(r => r.name === repoName) : this.repos[0];
    if (!repo) { return []; }
    const entries = await getRepoStatus(repo.workspaceRootUri);
    return entries.map(e => `${e.code} ${e.path}`);
  }

  public async isUntracked(filePath: string, lines?: string[], repoName?: string): Promise<boolean> {
    if (lines) {
      return lines.some(l => {
        if (!l.startsWith('??')) { return false; }
        const p = l.slice(3).trim();
        return p.includes(filePath) || filePath.startsWith(p);
      });
    }
    const repo = repoName ? this.repos.find(r => r.name === repoName) : this.repos[0];
    if (!repo) { return false; }
    const entries = await getRepoStatus(repo.workspaceRootUri);
    return checkUntracked(filePath, entries);
  }

  // ─── Tree loading ─────────────────────────────────────────────────────────

  public async loadTreeFile(): Promise<void> {
    if (this.isMultiRoot) {
      const built: TreeType = {};
      for (const repo of this.repos) { built[repo.name] = await this.loadRepo(repo); }
      this.tree = built;
    } else {
      this.tree = await this.loadRepo(this.repos[0]);
    }
  }

  private async loadRepo(repo: RepoEntry): Promise<TreeType> {
    if (!(await repo.storage.checkIfConfigExists())) { return {}; }
    const doc = await repo.storage.loadConfig();
    return doc ? repo.storage.documentToTree(doc) : {};
  }

  // ─── Tree mutations ───────────────────────────────────────────────────────

  public async onTreeChange(): Promise<void> {
    try {
      await this.syncAll();
    } catch (err) {
      window.showErrorMessage(Msg.cannotWriteConfig);
      logger.appendLine(`[Error] Sync: ${(err as Error).message}`);
    }
  }

  public transformChangelistName(name: string): string {
    return name.includes(LABEL_SEPARATOR) ? (name.split(LABEL_SEPARATOR)[0] ?? name) : name;
  }

  public async addNewChangelist(name: string, repoName?: string, files: string[] = []): Promise<void> {
    const clean  = this.transformChangelistName(name);
    const target = repoName ?? this.repos[0].name;
    const fileTree = files.reduce<TreeType>((acc, f) => { acc[f] = {}; return acc; }, {});
    this.setCL(clean, fileTree, this.isMultiRoot ? target : undefined);
    await this.scheduleRefresh();
  }

  public async removeChangelist(name: string, repoName?: string): Promise<void> {
    this.delCL(this.transformChangelistName(name), repoName);
    await this.scheduleRefresh();
  }

  public async renameChangelist(name: string, newName: string, repoName?: string): Promise<void> {
    const clean   = this.transformChangelistName(name);
    const content = this.getCL(clean, repoName) ?? {};
    this.delCL(clean, repoName);
    this.setCL(newName, content, repoName);
    await this.scheduleRefresh();
  }

  public async addFileToChangelist(changelistName: string, file: string, repoName?: string): Promise<void> {
    const cl = this.getCL(this.transformChangelistName(changelistName), repoName);
    if (!cl) { return; }
    const normalised = file.replace(PATH_DELIM_RE, '/');
    if (Object.keys(cl).includes(normalised)) { return; }
    cl[normalised] = {};
    if (normalised !== NO_FILES_PLACEHOLDER) { delete cl[NO_FILES_PLACEHOLDER]; }
    await this.scheduleRefresh();
  }

  public async removeFileFromChangelist(changelistName: string, file: string, repoName?: string): Promise<void> {
    const cl = this.getCL(this.transformChangelistName(changelistName), repoName);
    if (!cl || !Object.keys(cl).includes(file)) { return; }
    delete cl[file];
    await this.scheduleRefresh();
  }

  // ─── Config I/O ───────────────────────────────────────────────────────────

  public async isConfigInitialized(): Promise<boolean> {
    try {
      const checks = await Promise.all(this.repos.map(r => r.storage.checkIfConfigExists()));
      return checks.every(Boolean);
    } catch {
      window.showErrorMessage(Msg.cannotReadConfig);
      throw new Error('Config check failed');
    }
  }

  public async askToInitConfigFile(): Promise<boolean> {
    const choice = await window.showQuickPick(Object.values(InitChoice), { title: Msg.askToInit });
    if (choice !== InitChoice.Yes) { return false; }
    try {
      await this.initConfigFile();
      return true;
    } catch (err) {
      window.showErrorMessage(Msg.cannotWriteConfig);
      logger.appendLine(`[Error] Init: ${(err as Error).message}`);
      return false;
    }
  }

  public async initConfigFile(): Promise<void> {
    for (const repo of this.repos) {
      if (!(await repo.storage.checkIfConfigExists())) {
        logger.appendLine(`Init config for "${repo.name}"…`);
        const doc = await repo.storage.initConfig();
        await this.writeRepo(repo, doc);
      }
    }
    await this.scheduleRefresh(true);
  }

  private async writeRepo(repo: RepoEntry, next: ChangelistDocument): Promise<void> {
    const prev = (await repo.storage.checkIfConfigExists())
      ? await repo.storage.loadConfig()
      : null;
    if (next.equals(prev)) { return; }

    this.writingRepos.add(repo.name);
    try {
      await repo.storage.writeConfig(next);
      repo.storage.setConfig(next);
    } finally {
      setTimeout(() => this.writingRepos.delete(repo.name), 150);
    }
  }

  private async syncAll(): Promise<void> {
    for (const repo of this.repos) {
      const subTree = this.isMultiRoot ? ((this.tree[repo.name] ?? {}) as TreeType) : this.tree;
      const next = repo.storage.treeToDocument(subTree, await repo.storage.getConfig());
      await this.writeRepo(repo, next);
    }
  }

  public async pickRepo(): Promise<string | undefined> {
    if (!this.isMultiRoot) { return this.repos[0].name; }
    return window.showQuickPick(this.getRepoNames(), { title: Msg.selectRepo });
  }

  public dispose(): void {
    if (this.debounce) { clearTimeout(this.debounce); this.debounce = null; }
  }
}
