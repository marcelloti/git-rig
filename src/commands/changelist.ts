import { window, commands, ExtensionContext } from 'vscode';
import { execSync } from 'child_process';
import { readFileSync } from 'fs';
import { join } from 'path';
import { ChangelistView } from '../ui/changelist/view';
import { ChangelistNode } from '../ui/changelist/nodes';
import { Git, GitOp } from '../git/commands';
import { ShelfStorage } from '../storage/shelf-storage';
import { WorkspaceAdapter } from '../workspace';
import { store } from '../shared/store';
import { logger } from '../shared/logger';
import { exportPatch, newFileDiff } from '../shared/export-patch';
import { Commands, Msg, NO_FILES_PLACEHOLDER } from '../shared/constants';

// ─── SCM multi-select helper ──────────────────────────────────────────────────

/** Collect all nodes with resourceUri from command args (handles arrays, iterables, and flat args). */
function resolveScmNodes(args: any[]): any[] {
  const out: any[] = [];
  for (const a of args) {
    if (!a) { continue; }
    if (a.resourceUri) { out.push(a); continue; }
    // VSCode may pass an iterable (not a plain Array) for multi-selection
    try { for (const item of a) { if (item?.resourceUri) { out.push(item); } } } catch { /**/ }
  }
  return out;
}

// ─── Changelist patch generation ──────────────────────────────────────────────

/** Generate a combined diff for changelist files. Temporarily un-hides files, gets diff, re-hides. */
async function generateChangelistPatch(
  filePaths: string[], view: ChangelistView, repoName?: string,
): Promise<string> {
  const wsPath = view.getRepoWorkspacePath(repoName) ?? '';
  let combined = '';
  for (const f of filePaths) {
    try {
      await view.unhideFile(f, repoName);
      if (await view.isUntracked(f, undefined, repoName)) {
        const content = readFileSync(join(wsPath, f), 'utf-8');
        combined += newFileDiff(f, content);
      } else {
        const diff = execSync(`git diff HEAD -- "${f.replace(/\\/g, '/')}"`, { cwd: wsPath, encoding: 'utf-8' });
        if (diff.trim()) { combined += diff; }
      }
    } finally {
      await view.hideFile(f, repoName);
    }
  }
  return combined;
}

// ─── Prerequisite guard ───────────────────────────────────────────────────────

async function guard(view: ChangelistView, checkInit = true): Promise<boolean> {
  if (!WorkspaceAdapter.hasWorkspace) {
    window.showErrorMessage(Msg.workspaceNotFound); return false;
  }
  if (!WorkspaceAdapter.isTrusted) {
    window.showErrorMessage(Msg.workspaceNotTrusted); return false;
  }
  if (!store.isGitRepoFound) {
    window.showErrorMessage(Msg.gitRepoNotFound); return false;
  }
  if (checkInit) {
    try {
      if (!(await view.isConfigInitialized())) {
        return view.askToInitConfigFile();
      }
    } catch { return false; }
  }
  return true;
}

// ─── Registration helper ──────────────────────────────────────────────────────

function reg(
  id: string,
  view: ChangelistView,
  handler: (...args: any[]) => Promise<void>,
  opts: { checkInit?: boolean } = {}
): void {
  commands.registerCommand(id, async (...args: any[]) => {
    logger.appendLine(`cmd: ${id}`);
    if (!(await guard(view, opts.checkInit ?? false))) { return; }
    try {
      await handler(...args);
      await view.onTreeChange();
    } catch (err) {
      logger.appendLine(`[ERR] ${id}: ${(err as Error).message}`);
    }
  });
}

// ─── Command registration ─────────────────────────────────────────────────────

export function registerChangelistCommands(opts: { view: ChangelistView; context: ExtensionContext }): void {
  const { view } = opts;

  // ── init ────────────────────────────────────────────────────────────────────
  reg(Commands.init, view, async () => {
    window.showInformationMessage(Msg.initializingFiles);
    try { await view.initConfigFile(); }
    catch (err) {
      logger.appendLine(`[ERR] init: ${(err as Error).message}`);
      window.showErrorMessage(Msg.cannotWriteConfig);
    }
  }, { checkInit: false });

  // ── refresh ─────────────────────────────────────────────────────────────────
  reg(Commands.changelist.refresh, view, async () => {
    await view.scheduleRefresh(true);
  }, { checkInit: true });

  // ── create ──────────────────────────────────────────────────────────────────
  reg(Commands.changelist.create, view, async () => {
    const repoName = await view.pickRepo();
    if (!repoName) { return; }

    const name = await window.showInputBox({
      placeHolder: Msg.newChangelistHint,
      prompt: Msg.enterUniqueName,
    });
    if (!name) { window.showErrorMessage(Msg.changelistNameEmpty); return; }
    if (view.getChangelistNames(repoName).includes(name)) {
      window.showErrorMessage(Msg.changelistExists); return;
    }
    await view.addNewChangelist(name, repoName);
  });

  // ── rename ──────────────────────────────────────────────────────────────────
  reg(Commands.changelist.rename, view, async (node: ChangelistNode) => {
    if (!node) { return; }
    const prevName = node.key;
    const repoName = node.parentKey;

    const newName = await window.showInputBox({
      placeHolder: Msg.newChangelistHint,
      prompt: Msg.renameChangelistHint,
      value: prevName,
    });
    if (!newName) { window.showErrorMessage(Msg.changelistNameEmpty); return; }
    if (view.getChangelistNames(repoName).includes(newName)) {
      window.showErrorMessage(Msg.changelistExists); return;
    }
    await view.renameChangelist(prevName, newName, repoName);
  });

  // ── remove (delete changelist) ───────────────────────────────────────────────
  reg(Commands.changelist.remove, view, async (node: ChangelistNode) => {
    if (!node) { return; }
    const clName   = view.transformChangelistName(node.key);
    const repoName = node.parentKey;
    const wsPath   = view.getRepoWorkspacePath(repoName);
    const tree     = view.getTree();

    const files: Record<string, any> = repoName
      ? (tree[repoName] as any)?.[clName] ?? {}
      : (tree[clName] as any) ?? {};

    await view.removeChangelist(clName, repoName);

    const fileNames = Object.keys(files);
    for (const f of fileNames) { await view.unhideFile(f, repoName); }
    await commands.executeCommand('git.refresh');
  });

  // ── stage changelist ─────────────────────────────────────────────────────────
  reg(Commands.changelist.stage, view, async (node: ChangelistNode) => {
    if (!node) { return; }
    const clName   = view.transformChangelistName(node.key);
    const repoName = node.parentKey;
    const wsPath   = view.getRepoWorkspacePath(repoName) ?? '';
    const tree     = view.getTree();

    const files: Record<string, any> = repoName
      ? (tree[repoName] as any)?.[clName] ?? {}
      : (tree[clName] as any) ?? {};
    const filePaths = Object.keys(files);

    for (const f of filePaths) {
      await view.removeFileAndShow(clName, f, repoName);
      await Git.try(GitOp.AddForce, wsPath, f);
    }
    await view.onTreeChange();
  });

  // ── remove file from changelist (multi-select) ─────────────────────────────────
  reg(Commands.changelist.removeFile, view, async (node: ChangelistNode, selectedNodes?: ChangelistNode[]) => {
    const nodes = (Array.isArray(selectedNodes) && selectedNodes.length ? selectedNodes : [node])
      .filter((n: any) => n && n.key !== NO_FILES_PLACEHOLDER);
    if (!nodes.length) { return; }

    for (const n of nodes) {
      const loc = view.findFileLocation(n.key) ?? { changelistName: n.parentKey ?? '', repoName: undefined };
      await view.removeFileAndShow(loc.changelistName, n.key, loc.repoName);
    }
    window.showInformationMessage(
      nodes.length === 1
        ? Msg.fileRemovedFrom.replace('{changelist}', nodes[0].parentKey ?? '')
        : `${nodes.length} files removed from changelists.`
    );
  });

  // ── stage file (multi-select) ──────────────────────────────────────────────────
  reg(Commands.changelist.stageFile, view, async (node: ChangelistNode, selectedNodes?: ChangelistNode[]) => {
    const nodes = (Array.isArray(selectedNodes) && selectedNodes.length ? selectedNodes : [node])
      .filter((n: any) => n && n.key !== NO_FILES_PLACEHOLDER);
    if (!nodes.length) { return; }

    for (const n of nodes) {
      const loc    = view.findFileLocation(n.key) ?? { changelistName: n.parentKey ?? '', repoName: undefined };
      const wsPath = view.getRepoWorkspacePath(loc.repoName) ?? '';
      await view.removeFileAndShow(loc.changelistName, n.key, loc.repoName);
      await Git.try(GitOp.AddForce, wsPath, n.key);
    }
    window.showInformationMessage(
      nodes.length === 1 ? `"${nodes[0].key}" staged.` : `${nodes.length} files staged.`
    );
  });

  // ── move files to another changelist (multi-select) ─────────────────────────────
  reg(Commands.changelist.moveFile, view, async (node: ChangelistNode, selectedNodes?: ChangelistNode[]) => {
    const nodes = (Array.isArray(selectedNodes) && selectedNodes.length ? selectedNodes : [node])
      .filter((n: any) => n && n.key !== NO_FILES_PLACEHOLDER);
    if (!nodes.length) { return; }

    const firstLoc = view.findFileLocation(nodes[0].key) ?? { changelistName: nodes[0].parentKey, repoName: undefined };
    const repoName = firstLoc.repoName;

    const targetName = await window.showQuickPick(
      view.getChangelistNames(repoName),
      { title: 'Move to changelist' }
    );
    if (!targetName) { return; }

    for (const n of nodes) {
      const loc = view.findFileLocation(n.key) ?? { changelistName: n.parentKey ?? '', repoName: undefined };
      await view.removeFileFromChangelist(loc.changelistName, n.key, loc.repoName);
      await view.addFileToChangelist(targetName, n.key, loc.repoName);
    }

    const label = nodes.length === 1 ? `"${nodes[0].key}"` : `${nodes.length} files`;
    window.showInformationMessage(`${label} moved to "${targetName}".`);
  });

  // ── shelve files from changelist (multi-select) ─────────────────────────────────
  reg(Commands.changelist.shelveFile, view, async (node: ChangelistNode, selectedNodes?: ChangelistNode[]) => {
    const nodes = (Array.isArray(selectedNodes) && selectedNodes.length ? selectedNodes : [node])
      .filter((n: any) => n && n.key !== NO_FILES_PLACEHOLDER);
    if (!nodes.length) { return; }

    const firstLoc  = view.findFileLocation(nodes[0].key) ?? { changelistName: nodes[0].parentKey, repoName: undefined };
    const repoName  = view.resolveRepoName(firstLoc.repoName);
    const wsPath    = view.getRepoWorkspacePath(repoName) ?? '';
    const fileNames = nodes.map(n => n.key);
    const label     = fileNames.length === 1 ? `"${fileNames[0]}"` : `${fileNames.length} files`;

    // 1. Ask shelf target first (no changes yet)
    const shelves   = ShelfStorage.list(wsPath, repoName);
    const NEW_SHELF = '$(add)  New shelf…';
    const picked = await window.showQuickPick(
      [
        { label: NEW_SHELF, description: '', shelf: null as any },
        ...shelves.map(s => ({ label: s.name, description: new Date(s.createdAt).toLocaleDateString(), shelf: s })),
      ],
      { title: `Shelve ${label}` }
    );
    if (!picked) { return; }

    let shelfName: string;
    if (picked.label === NEW_SHELF) {
      const newName = await window.showInputBox({
        prompt: 'New shelf name',
        placeHolder: 'e.g. WIP: feature-xyz',
        validateInput: v => (v.trim() ? null : 'Name cannot be empty'),
      });
      if (!newName?.trim()) { return; }
      shelfName = newName.trim();
    } else {
      shelfName = picked.shelf.name;
    }

    // 2. Un-hide files so git can see the changes for diff/patch
    for (const f of fileNames) { await view.unhideFile(f, repoName); }

    // 3. Shelve (creates patch, reverts changes)
    if (picked.label === NEW_SHELF) {
      ShelfStorage.create(shelfName, fileNames, wsPath, repoName);
    } else {
      let entry = picked.shelf;
      for (const f of fileNames) { entry = ShelfStorage.addFile(entry, f, wsPath); }
    }

    // 4. Remove from changelists
    for (const n of nodes) {
      const loc = view.findFileLocation(n.key) ?? { changelistName: n.parentKey ?? '', repoName: undefined };
      await view.removeFileFromChangelist(loc.changelistName, n.key, loc.repoName);
    }

    await commands.executeCommand('git.refresh');
    window.showInformationMessage(`${label} shelved in "${shelfName}". Changes reverted.`);
  });

  // ── export patch from entire changelist ──────────────────────────────────────
  reg(Commands.changelist.exportPatch, view, async (node: ChangelistNode) => {
    if (!node) { return; }
    const clName   = view.transformChangelistName(node.key);
    const repoName = node.parentKey;
    const tree     = view.getTree();

    const files: Record<string, any> = repoName
      ? (tree[repoName] as any)?.[clName] ?? {}
      : (tree[clName] as any) ?? {};
    const filePaths = Object.keys(files);
    if (!filePaths.length) { return; }

    const combined = await generateChangelistPatch(filePaths, view, repoName);
    await exportPatch(combined, clName.replace(/\s+/g, '-'));
  });

  // ── export patch from selected changelist files ────────────────────────────────
  reg(Commands.changelist.exportFilePatch, view, async (node: ChangelistNode, selectedNodes?: ChangelistNode[]) => {
    const nodes = (Array.isArray(selectedNodes) && selectedNodes.length ? selectedNodes : [node])
      .filter((n: any) => n && n.key !== NO_FILES_PLACEHOLDER);
    if (!nodes.length) { return; }

    const firstLoc = view.findFileLocation(nodes[0].key) ?? { changelistName: nodes[0].parentKey ?? '', repoName: undefined };
    const filePaths = nodes.map(n => n.key);

    const combined = await generateChangelistPatch(filePaths, view, firstLoc.repoName);
    await exportPatch(combined, (firstLoc.changelistName ?? 'selection').replace(/\s+/g, '-'));
  });

  // ── add file to changelist (from SCM panel) ───────────────────────────────────
  reg(Commands.changelist.addFile, view, async (...allArgs: any[]) => {
    const nodes = resolveScmNodes(allArgs);
    logger.appendLine(`[addFile] resolved ${nodes.length} node(s) from ${allArgs.length} arg(s)`);
    if (!nodes.length) { return; }

    const firstFsPath = (nodes[0].resourceUri.fsPath as string).replace(/\\/g, '/');
    const matchedRepo = view.getRepoNames().find(name => {
      const rp = view.getRepoWorkspacePath(name)?.replace(/\\/g, '/');
      return rp && firstFsPath.startsWith(rp);
    }) ?? view.getRepoNames()[0];

    const changelistName = await window.showQuickPick(
      view.getChangelistNames(matchedRepo),
      { title: Msg.selectChangelist }
    );
    if (!changelistName) { window.showErrorMessage(Msg.changelistNameEmpty); return; }

    const wsPath = view.getRepoWorkspacePath(matchedRepo) ?? '';

    for (const n of nodes) {
      const relative = n.resourceUri.fsPath.replace(wsPath, '');
      const fileName = relative.startsWith('/') || relative.startsWith('\\')
        ? relative.slice(1) : relative;
      await view.addFileAndHide(changelistName, fileName, matchedRepo);
    }

    window.showInformationMessage(
      nodes.length === 1
        ? Msg.fileAddedTo.replace('{changelist}', changelistName)
        : `${nodes.length} files added to "${changelistName}".`
    );
  });
}
