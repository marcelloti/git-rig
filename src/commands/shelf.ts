import { window, commands, ExtensionContext, QuickPickItem } from 'vscode';
import { ShelfView } from '../ui/shelf/view';
import { ShelfStorage } from '../storage/shelf-storage';
import { ShelfNode, ShelfFileNode } from '../ui/shelf/nodes';
import { Commands } from '../shared/constants';
import { logger } from '../shared/logger';

function reg(id: string, handler: (node?: any) => Promise<void>): void {
  commands.registerCommand(id, async (node?: any) => {
    logger.appendLine(`shelf cmd: ${id}`);
    try {
      await handler(node);
    } catch (err) {
      window.showErrorMessage((err as Error).message);
      logger.appendLine(`[ERR] ${id}: ${(err as Error).message}`);
    }
  });
}

export function registerShelfCommands(opts: { view: ShelfView; context: ExtensionContext }): void {
  const { view } = opts;

  // ── create ──────────────────────────────────────────────────────────────────
  reg(Commands.shelf.create, async () => {
    const repoName = await view.pickRepo();
    if (!repoName) { return; }
    const wsPath = view.wsPath(repoName);
    if (!wsPath) { return; }

    const name = await window.showInputBox({
      prompt: 'Enter a name for this shelf',
      placeHolder: 'e.g. WIP: feature-xyz',
      validateInput: v => (v.trim() ? null : 'Name cannot be empty'),
    });
    if (!name) { return; }

    const files = await view.pickFilesToShelf(wsPath);
    if (files === undefined) { return; }  // user cancelled the file picker

    ShelfStorage.create(name.trim(), files, wsPath, repoName);
    view.refresh();
    const msg = files.length
      ? `Shelf "${name}" created with ${files.length} file(s). Changes reverted.`
      : `Shelf "${name}" created (empty).`;
    window.showInformationMessage(msg);
  });

  // ── apply ───────────────────────────────────────────────────────────────────
  reg(Commands.shelf.apply, async (node?: ShelfNode) => {
    if (!(node instanceof ShelfNode)) { return; }

    const choice = await window.showQuickPick(
      ['Apply and keep shelf', 'Apply and delete shelf'],
      { title: `Apply shelf "${node.entry.name}"?` }
    );
    if (!choice) { return; }

    ShelfStorage.apply(node.entry, node.wsPath);
    window.showInformationMessage(`Shelf "${node.entry.name}" applied.`);

    if (choice.includes('delete')) { ShelfStorage.delete(node.entry, node.wsPath); }
    view.refresh();
  });

  // ── apply single file ────────────────────────────────────────────────────────
  reg(Commands.shelf.applyFile, async (node?: ShelfFileNode) => {
    if (!(node instanceof ShelfFileNode)) { return; }
    const { filePath, shelfEntry, wsPath } = node;

    const confirm = await window.showQuickPick(
      [`Apply changes for "${filePath}"`],
      { title: `From shelf "${shelfEntry.name}"`, placeHolder: 'Enter to confirm, Escape to cancel' }
    );
    if (!confirm) { return; }

    ShelfStorage.applyFile(shelfEntry, filePath, wsPath);
    window.showInformationMessage(`Applied "${filePath}" from shelf "${shelfEntry.name}".`);
  });

  // ── add file from SCM panel ───────────────────────────────────────────────────
  reg(Commands.shelf.addFile, async (node) => {
    if (!node?.resourceUri) { return; }

    const fileFsPath  = (node.resourceUri.fsPath as string).replace(/\\/g, '/');
    const matchedRepo = view.repos.find(r => {
      const rp = view.wsPath(r.name)?.replace(/\\/g, '/');
      return rp && fileFsPath.startsWith(rp);
    }) ?? view.repos[0];
    if (!matchedRepo) { return; }

    const wsPath   = view.wsPath(matchedRepo.name) ?? '';
    const relative = node.resourceUri.fsPath.replace(wsPath, '');
    const fileName = relative.startsWith('/') || relative.startsWith('\\') ? relative.slice(1) : relative;

    const shelves = ShelfStorage.list(wsPath, matchedRepo.name);

    const NEW_SHELF = '$(add)  New shelf…';
    const picked = await window.showQuickPick(
      [
        { label: NEW_SHELF, description: '', shelf: null as any },
        ...shelves.map(s => ({
          label: s.name,
          description: new Date(s.createdAt).toLocaleDateString(),
          shelf: s,
        })),
      ],
      { title: `Add "${fileName}" to shelf` }
    );
    if (!picked) { return; }

    if (picked.label === NEW_SHELF) {
      const newName = await window.showInputBox({
        prompt: 'New shelf name',
        placeHolder: 'e.g. WIP: feature-xyz',
        validateInput: v => (v.trim() ? null : 'Name cannot be empty'),
      });
      if (!newName?.trim()) { return; }
      const entry = ShelfStorage.create(newName.trim(), [fileName], wsPath, matchedRepo.name);
      view.refresh();
      window.showInformationMessage(`"${fileName}" shelved in new shelf "${entry.name}". Change reverted.`);
      return;
    }

    ShelfStorage.addFile(picked.shelf, fileName, wsPath);
    view.refresh();
    window.showInformationMessage(`"${fileName}" added to shelf "${picked.shelf.name}". Change reverted.`);
  });

  // ── delete ──────────────────────────────────────────────────────────────────
  reg(Commands.shelf.delete, async (node?: ShelfNode) => {
    if (!(node instanceof ShelfNode)) { return; }

    const confirm = await window.showWarningMessage(
      `Delete shelf "${node.entry.name}"? This cannot be undone.`,
      { modal: true },
      'Delete'
    );
    if (confirm !== 'Delete') { return; }

    ShelfStorage.delete(node.entry, node.wsPath);
    view.refresh();
    window.showInformationMessage(`Shelf "${node.entry.name}" deleted.`);
  });

  // ── refresh ─────────────────────────────────────────────────────────────────
  reg(Commands.shelf.refresh, async () => { view.refresh(); });
}
