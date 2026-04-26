import { window, commands, ExtensionContext, QuickPickItem } from 'vscode';
import { ShelfView } from '../ui/shelf/view';
import { ChangelistView } from '../ui/changelist/view';
import { ShelfStorage, SHELVES_DIR } from '../storage/shelf-storage';
import { ShelfNode, ShelfFileNode } from '../ui/shelf/nodes';
import { openShelfDiff } from '../ui/shelf/diff';
import { Commands } from '../shared/constants';
import { exportPatch, newFileDiff } from '../shared/export-patch';
import { logger } from '../shared/logger';

/** Collect all nodes with resourceUri from command args (handles arrays, iterables, and flat args). */
function resolveScmNodes(args: any[]): any[] {
  const out: any[] = [];
  for (const a of args) {
    if (!a) { continue; }
    if (a.resourceUri) { out.push(a); continue; }
    try { for (const item of a) { if (item?.resourceUri) { out.push(item); } } } catch { /**/ }
  }
  return out;
}

function reg(id: string, handler: (...args: any[]) => Promise<void>): void {
  commands.registerCommand(id, async (...args: any[]) => {
    logger.appendLine(`shelf cmd: ${id}`);
    try {
      await handler(...args);
    } catch (err) {
      window.showErrorMessage((err as Error).message);
      logger.appendLine(`[ERR] ${id}: ${(err as Error).message}`);
    }
  });
}

export function registerShelfCommands(opts: {
  view: ShelfView;
  changelistView: ChangelistView;
  context: ExtensionContext;
}): void {
  const { view, changelistView } = opts;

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

    const hadRejects = ShelfStorage.apply(node.entry, node.wsPath);
    if (hadRejects) {
      window.showWarningMessage(`Shelf "${node.entry.name}" applied — some hunks had conflicts (check .rej files).`);
    } else {
      window.showInformationMessage(`Shelf "${node.entry.name}" applied.`);
    }

    if (choice.includes('delete')) { ShelfStorage.delete(node.entry, node.wsPath); }
    view.refresh();
  });

  // ── apply file(s) from shelf (multi-select) ──────────────────────────────────
  reg(Commands.shelf.applyFile, async (node, selectedNodes?) => {
    const nodes = (Array.isArray(selectedNodes) && selectedNodes.length ? selectedNodes : [node])
      .filter((n: any) => n instanceof ShelfFileNode) as ShelfFileNode[];
    if (!nodes.length) { return; }

    const label = nodes.length === 1 ? `"${nodes[0].filePath}"` : `${nodes.length} files`;
    const confirm = await window.showQuickPick(
      [`Apply ${label}`],
      { title: `From shelf "${nodes[0].shelfEntry.name}"`, placeHolder: 'Enter to confirm, Escape to cancel' }
    );
    if (!confirm) { return; }

    const rejected: string[] = [];
    for (const n of nodes) {
      const result = ShelfStorage.applyFile(n.shelfEntry, n.filePath, n.wsPath);
      if (result === 'reject') { rejected.push(n.filePath); }
    }

    if (rejected.length) {
      window.showWarningMessage(
        `Applied ${label} from shelf "${nodes[0].shelfEntry.name}" — ${rejected.length} file(s) had conflicts (check .rej files).`
      );
    } else {
      window.showInformationMessage(`Applied ${label} from shelf "${nodes[0].shelfEntry.name}".`);
    }
  });

  // ── add file from SCM panel ───────────────────────────────────────────────────
  reg(Commands.shelf.addFile, async (...allArgs: any[]) => {
    const nodes = resolveScmNodes(allArgs);
    if (!nodes.length) { return; }

    const firstFsPath = (nodes[0].resourceUri.fsPath as string).replace(/\\/g, '/');
    const matchedRepo = view.repos.find(r => {
      const rp = view.wsPath(r.name)?.replace(/\\/g, '/');
      return rp && firstFsPath.startsWith(rp);
    }) ?? view.repos[0];
    if (!matchedRepo) { return; }

    const wsPath = view.wsPath(matchedRepo.name) ?? '';
    const fileNames = nodes.map((n: any) => {
      const relative = n.resourceUri.fsPath.replace(wsPath, '');
      return relative.startsWith('/') || relative.startsWith('\\') ? relative.slice(1) : relative;
    }).filter((f: string) => !f.startsWith(SHELVES_DIR));
    if (!fileNames.length) { window.showInformationMessage('No eligible files to shelve.'); return; }

    const shelves = ShelfStorage.list(wsPath, matchedRepo.name);
    const label   = fileNames.length === 1 ? `"${fileNames[0]}"` : `${fileNames.length} files`;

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
      { title: `Add ${label} to shelf` }
    );
    if (!picked) { return; }

    if (picked.label === NEW_SHELF) {
      const newName = await window.showInputBox({
        prompt: 'New shelf name',
        placeHolder: 'e.g. WIP: feature-xyz',
        validateInput: v => (v.trim() ? null : 'Name cannot be empty'),
      });
      if (!newName?.trim()) { return; }
      ShelfStorage.create(newName.trim(), fileNames, wsPath, matchedRepo.name);
      view.refresh();
      window.showInformationMessage(`${label} shelved in new shelf "${newName.trim()}". Changes reverted.`);
      return;
    }

    let entry = picked.shelf;
    const allExisting = [...entry.trackedFiles, ...entry.untrackedFiles];
    const duplicates  = fileNames.filter(f => allExisting.includes(f));

    if (duplicates.length) {
      const names = duplicates.length <= 3 ? duplicates.join(', ') : `${duplicates.length} files`;
      const choice = await window.showWarningMessage(
        `${names} already in shelf "${entry.name}". Replace with current version?`,
        { modal: true }, 'Replace'
      );
      if (choice !== 'Replace') { return; }
    }

    for (const f of fileNames) {
      entry = ShelfStorage.addFile(entry, f, wsPath);
    }
    view.refresh();
    window.showInformationMessage(`${label} added to shelf "${entry.name}". Changes reverted.`);
  });

  // ── move file to another shelf (multi-select) ───────────────────────────────────
  reg(Commands.shelf.moveFile, async (node, selectedNodes?) => {
    const nodes = (Array.isArray(selectedNodes) && selectedNodes.length ? selectedNodes : [node])
      .filter((n: any) => n instanceof ShelfFileNode) as ShelfFileNode[];
    if (!nodes.length) { return; }

    const sourceEntry = nodes[0].shelfEntry;
    const wsPath      = nodes[0].wsPath;
    const repoName    = sourceEntry.repoName;
    const fileNames   = nodes.map(n => n.filePath);
    const label       = fileNames.length === 1 ? `"${fileNames[0]}"` : `${fileNames.length} files`;

    // Pick target shelf (exclude source)
    const shelves   = ShelfStorage.list(wsPath, repoName).filter(s => s.id !== sourceEntry.id);
    const NEW_SHELF = '$(add)  New shelf…';
    const picked = await window.showQuickPick(
      [
        { label: NEW_SHELF, description: '', shelf: null as any },
        ...shelves.map(s => ({ label: s.name, description: new Date(s.createdAt).toLocaleDateString(), shelf: s })),
      ],
      { title: `Move ${label} to shelf` }
    );
    if (!picked) { return; }

    let targetName: string;
    if (picked.label === NEW_SHELF) {
      const newName = await window.showInputBox({
        prompt: 'New shelf name',
        placeHolder: 'e.g. WIP: feature-xyz',
        validateInput: v => (v.trim() ? null : 'Name cannot be empty'),
      });
      if (!newName?.trim()) { return; }
      targetName = newName.trim();
    } else {
      targetName = picked.shelf.name;
    }

    // Apply each file from source → add to target → remove from source
    for (let i = 0; i < fileNames.length; i++) {
      const f = fileNames[i];
      ShelfStorage.applyFile(sourceEntry, f, wsPath);

      if (picked.label === NEW_SHELF && i === 0) {
        picked.shelf = ShelfStorage.create(targetName, [f], wsPath, repoName);
      } else {
        picked.shelf = ShelfStorage.addFile(picked.shelf, f, wsPath);
      }

      ShelfStorage.removeFile(sourceEntry, f, wsPath);
    }

    view.refresh();
    window.showInformationMessage(`${label} moved to shelf "${targetName}".`);
  });

  // ── rename shelf ────────────────────────────────────────────────────────────
  reg(Commands.shelf.rename, async (node?: ShelfNode) => {
    if (!(node instanceof ShelfNode)) { return; }
    const newName = await window.showInputBox({
      title:  `Rename shelf "${node.entry.name}"`,
      value:  node.entry.name,
      prompt: 'Enter new shelf name',
      validateInput: v => v?.trim() ? undefined : 'Name cannot be empty',
    });
    if (!newName?.trim()) { return; }
    ShelfStorage.rename(node.entry, newName.trim(), node.wsPath);
    view.refresh();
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

  // ── rename file in shelf ─────────────────────────────────────────────────────
  reg(Commands.shelf.renameFile, async (node?: ShelfFileNode) => {
    if (!(node instanceof ShelfFileNode)) { return; }
    const newPath = await window.showInputBox({
      title:  `Rename "${node.filePath}" in shelf "${node.shelfEntry.name}"`,
      value:  node.filePath,
      prompt: 'Enter new file path',
      validateInput: v => v?.trim() ? undefined : 'Path cannot be empty',
    });
    if (!newPath?.trim() || newPath.trim() === node.filePath) { return; }
    ShelfStorage.renameFile(node.shelfEntry, node.filePath, newPath.trim(), node.wsPath);
    view.refresh();
  });

  // ── delete file(s) from shelf (multi-select) ────────────────────────────────
  reg(Commands.shelf.deleteFile, async (node, selectedNodes?) => {
    const nodes = (Array.isArray(selectedNodes) && selectedNodes.length ? selectedNodes : [node])
      .filter((n: any) => n instanceof ShelfFileNode) as ShelfFileNode[];
    if (!nodes.length) { return; }

    const label = nodes.length === 1 ? `"${nodes[0].filePath}"` : `${nodes.length} files`;
    const confirm = await window.showWarningMessage(
      `Remove ${label} from shelf "${nodes[0].shelfEntry.name}"? The shelved changes will be lost.`,
      { modal: true }, 'Remove'
    );
    if (confirm !== 'Remove') { return; }

    let entry = nodes[0].shelfEntry;
    for (const n of nodes) {
      entry = ShelfStorage.removeFile(entry, n.filePath, n.wsPath);
    }
    view.refresh();
    window.showInformationMessage(`${label} removed from shelf "${entry.name}".`);
  });

  // ── diff file (compare shelved vs original) ──────────────────────────────────
  reg(Commands.shelf.diffFile, async (node?: ShelfFileNode) => {
    if (!(node instanceof ShelfFileNode)) { return; }
    openShelfDiff(node.shelfEntry, node.filePath, node.wsPath);
  });

  // ── move shelf file(s) to changelist (multi-select) ─────────────────────────
  reg(Commands.shelf.moveToChangelist, async (node, selectedNodes?) => {
    const nodes = (Array.isArray(selectedNodes) && selectedNodes.length ? selectedNodes : [node])
      .filter((n: any) => n instanceof ShelfFileNode) as ShelfFileNode[];
    if (!nodes.length) { return; }

    const repoName = nodes[0].shelfEntry.repoName;
    const clNames  = changelistView.getChangelistNames(repoName || undefined);
    if (!clNames.length) { window.showInformationMessage('No changelists found.'); return; }

    const targetCl = await window.showQuickPick(clNames, { title: 'Move to changelist' });
    if (!targetCl) { return; }

    for (const n of nodes) {
      ShelfStorage.applyFile(n.shelfEntry, n.filePath, n.wsPath);
      await changelistView.addFileAndHide(targetCl, n.filePath, repoName || undefined);
      ShelfStorage.removeFile(n.shelfEntry, n.filePath, n.wsPath);
    }

    view.refresh();
    const label = nodes.length === 1 ? `"${nodes[0].filePath}"` : `${nodes.length} files`;
    window.showInformationMessage(`${label} moved to changelist "${targetCl}".`);
  });

  // ── export patch from entire shelf ───────────────────────────────────────────
  reg(Commands.shelf.exportPatch, async (node?: ShelfNode) => {
    if (!(node instanceof ShelfNode)) { return; }
    const { entry, wsPath } = node;
    const shelfDir = ShelfStorage.shelvesPath(wsPath) + '/' + entry.id;
    const patchPath = shelfDir + '/changes.patch';

    let combined = '';
    // Tracked files patch
    try { combined += require('fs').readFileSync(patchPath, 'utf-8'); } catch { /**/ }
    // Untracked files as new-file diffs
    const newFilesDir = shelfDir + '/new_files';
    try {
      for (const fname of require('fs').readdirSync(newFilesDir)) {
        const data = JSON.parse(require('fs').readFileSync(newFilesDir + '/' + fname, 'utf-8'));
        combined += newFileDiff(data.path, data.content);
      }
    } catch { /**/ }

    await exportPatch(combined, entry.name.replace(/\s+/g, '-'));
  });

  // ── export patch from selected shelf files ─────────────────────────────────
  reg(Commands.shelf.exportFilePatch, async (node, selectedNodes?) => {
    const nodes = (Array.isArray(selectedNodes) && selectedNodes.length ? selectedNodes : [node])
      .filter((n: any) => n instanceof ShelfFileNode) as ShelfFileNode[];
    if (!nodes.length) { return; }

    const entry    = nodes[0].shelfEntry;
    const wsPath   = nodes[0].wsPath;
    const shelfDir = ShelfStorage.shelvesPath(wsPath) + '/' + entry.id;
    const patchPath = shelfDir + '/changes.patch';
    const filePaths = nodes.map(n => n.filePath);

    let combined = '';
    // Extract matching sections from the combined patch
    try {
      const fullPatch = require('fs').readFileSync(patchPath, 'utf-8') as string;
      const sections  = fullPatch.split(/(?=^diff --git )/m);
      for (const section of sections) {
        const norm = filePaths.find(f => section.includes(`a/${f.replace(/\\/g, '/')}`) && section.includes(`b/${f.replace(/\\/g, '/')}`));
        if (norm) { combined += section; }
      }
    } catch { /**/ }
    // Untracked files
    const newFilesDir = shelfDir + '/new_files';
    try {
      for (const fname of require('fs').readdirSync(newFilesDir)) {
        const data = JSON.parse(require('fs').readFileSync(newFilesDir + '/' + fname, 'utf-8'));
        if (filePaths.includes(data.path)) {
          combined += newFileDiff(data.path, data.content);
        }
      }
    } catch { /**/ }

    await exportPatch(combined, entry.name.replace(/\s+/g, '-') + '-selection');
  });

  // ── refresh ─────────────────────────────────────────────────────────────────
  reg(Commands.shelf.refresh, async () => { view.refresh(); });
}
