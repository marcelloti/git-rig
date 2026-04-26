import { ExtensionContext, TreeView, DataTransfer, DataTransferItem,
         TreeDragAndDropController, Uri, window, QuickPickItem } from 'vscode';
import { ShelfProvider } from './provider';
import { AnyShelfNode, ShelfNode, ShelfFileNode } from './nodes';
import { ShelfStorage, SHELVES_DIR } from '../../storage/shelf-storage';
import type { ChangelistView } from '../changelist/view';
import { RepoConfig } from '../../shared/types';
import { VIEW_SHELVES_ID, DND_MIME_SHELF, DND_MIME_CHANGELIST, DND_MIME_URI_LIST, dragState } from '../../shared/constants';
import { logger } from '../../shared/logger';

/** Extract array from a DataTransferItem — handles same-tree .value, cross-tree dragState fallback. */
async function readTransferData<T>(item: DataTransferItem, mime: string): Promise<T[]> {
  const v = item.value;
  if (Array.isArray(v)) { return v; }
  if (dragState.mime === mime && Array.isArray(dragState.data)) { return dragState.data; }
  try {
    const str = typeof v === 'string' ? v : await item.asString();
    if (str) { const parsed = JSON.parse(str); if (Array.isArray(parsed)) { return parsed; } }
  } catch { /**/ }
  return [];
}

// ─── Drag & Drop controller ──────────────────────────────────────────────────

class ShelfDnD implements TreeDragAndDropController<AnyShelfNode> {
  readonly dropMimeTypes = [DND_MIME_SHELF, DND_MIME_CHANGELIST, DND_MIME_URI_LIST];
  readonly dragMimeTypes = [DND_MIME_SHELF];

  constructor(
    private readonly view: ShelfView,
    private readonly changelistView: ChangelistView | undefined,
  ) {}

  handleDrag(sources: readonly AnyShelfNode[], dataTransfer: DataTransfer): void {
    const files = sources.filter((n): n is ShelfFileNode => n instanceof ShelfFileNode);
    if (!files.length) { return; }
    const data = files.map(n => ({
      filePath:  n.filePath,
      shelfId:   n.shelfEntry.id,
      shelfName: n.shelfEntry.name,
      repoName:  n.shelfEntry.repoName,
      wsPath:    n.wsPath,
    }));
    dragState.data = data;
    dragState.mime = DND_MIME_SHELF;
    dataTransfer.set(DND_MIME_SHELF, new DataTransferItem(data));
  }

  async handleDrop(target: AnyShelfNode | undefined, dataTransfer: DataTransfer): Promise<void> {
    if (!target) { return; }
    logger.appendLine(`[ShelfDnD] drop on "${target instanceof ShelfNode ? target.entry.name : (target as any).filePath ?? '?'}"`);

    // Resolve target shelf
    let targetEntry: { id: string; name: string; wsPath: string } | null = null;
    if (target instanceof ShelfNode) {
      targetEntry = { id: target.entry.id, name: target.entry.name, wsPath: target.wsPath };
    } else if (target instanceof ShelfFileNode) {
      targetEntry = { id: target.shelfEntry.id, name: target.shelfEntry.name, wsPath: target.wsPath };
    }
    if (!targetEntry) { return; }

    // ── Drop from within shelf tree (move between shelves) ─────────────
    const shelfData = dataTransfer.get(DND_MIME_SHELF);
    if (shelfData) {
      const items = await readTransferData<{
        filePath: string; shelfId: string; shelfName: string; repoName: string; wsPath: string;
      }>(shelfData, DND_MIME_SHELF);
      for (const item of items) {
        if (item.shelfId === targetEntry.id) { continue; }
        const sourceEntry = this.loadEntry(item.wsPath, item.shelfId);
        const targetShelf = this.loadEntry(targetEntry.wsPath, targetEntry.id);
        if (!sourceEntry || !targetShelf) { continue; }
        try {
          ShelfStorage.applyFile(sourceEntry, item.filePath, item.wsPath);
          ShelfStorage.addFile(targetShelf, item.filePath, targetEntry.wsPath);
          ShelfStorage.removeFile(sourceEntry, item.filePath, item.wsPath);
          logger.appendLine(`[ShelfDnD] Moved "${item.filePath}" from "${item.shelfName}" to "${targetEntry.name}"`);
        } catch (err) { logger.appendLine(`[ShelfDnD ERR] ${(err as Error).message}`); }
      }
      this.view.refresh();
      return;
    }

    // ── Drop from changelist tree — unhide, shelve ──────────────────────
    const clData = dataTransfer.get(DND_MIME_CHANGELIST);
    if (clData) {
      logger.appendLine(`[ShelfDnD] changelist drop received`);
      try {
        const items = await readTransferData<{ key: string; parentKey?: string }>(clData, DND_MIME_CHANGELIST);
        logger.appendLine(`[ShelfDnD] items: ${items.map(i => i.key).join(', ')}`);
        if (!items.length || !this.changelistView) { return; }

        const targetShelf = this.loadEntry(targetEntry.wsPath, targetEntry.id);
        if (!targetShelf) { return; }

        let entry = targetShelf;
        const clView = this.changelistView;
        const repoName = clView.resolveRepoName(items[0].parentKey);

        for (const item of items) {
          // Un-hide so git can see the file changes
          await clView.unhideFile(item.key, repoName);
          // Shelve it (creates patch + reverts)
          entry = ShelfStorage.addFile(entry, item.key, targetEntry.wsPath);
          // Remove from changelist
          const loc = clView.findFileLocation(item.key)
            ?? { changelistName: item.parentKey ?? '', repoName: undefined };
          await clView.removeFileFromChangelist(loc.changelistName, item.key, loc.repoName);
          logger.appendLine(`[DnD cl→shelf] Shelved "${item.key}" to "${targetEntry.name}"`);
        }
        await clView.onTreeChange();
        this.view.refresh();
      } catch (err) {
        logger.appendLine(`[ShelfDnD CL ERR] ${(err as Error).message}`);
      }
      return;
    }

    // ── Drop from SCM panel (uri-list) — shelve files directly ───────────
    const uriData = dataTransfer.get(DND_MIME_URI_LIST);
    if (uriData) {
      try {
        const raw = await uriData.asString();
        const uris = raw.split('\n').map(u => u.trim()).filter(Boolean);
        const wsPath = targetEntry.wsPath;

        const targetShelf = this.loadEntry(wsPath, targetEntry.id);
        if (!targetShelf) { return; }

        let entry = targetShelf;
        for (const uriStr of uris) {
          const fsPath   = Uri.parse(uriStr).fsPath;
          const relative = fsPath.replace(wsPath, '');
          const fileName = relative.startsWith('/') || relative.startsWith('\\')
            ? relative.slice(1) : relative;
          if (fileName.startsWith(SHELVES_DIR)) { continue; } // skip shelf storage files
          entry = ShelfStorage.addFile(entry, fileName, wsPath);
          logger.appendLine(`[DnD scm→shelf] Shelved "${fileName}" to "${targetEntry.name}"`);
        }
        this.view.refresh();
      } catch (err) {
        logger.appendLine(`[ShelfDnD URI ERR] ${(err as Error).message}`);
      }
    }
  }

  private loadEntry(wsPath: string, shelfId: string) {
    const allRepos = this.view.repos;
    for (const r of allRepos) {
      const ws = this.view.wsPath(r.name) ?? '';
      if (ws !== wsPath) { continue; }
      const shelves = ShelfStorage.list(ws, r.name);
      return shelves.find(s => s.id === shelfId) ?? null;
    }
    return null;
  }
}

// ─── View ─────────────────────────────────────────────────────────────────────

export class ShelfView {
  private readonly provider: ShelfProvider;
  readonly view: TreeView<AnyShelfNode>;

  constructor(
    context: ExtensionContext,
    readonly repos: RepoConfig[],
    private readonly changelistView?: ChangelistView,
  ) {
    this.provider = new ShelfProvider(repos, name => this.wsPath(name));
    this.view = window.createTreeView(VIEW_SHELVES_ID, {
      treeDataProvider: this.provider,
      showCollapseAll: true,
      canSelectMany: true,
      dragAndDropController: new ShelfDnD(this, changelistView),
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
    const files = ShelfStorage.getModifiedFiles(wsPath)
      .filter(f => !f.path.startsWith(SHELVES_DIR));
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
