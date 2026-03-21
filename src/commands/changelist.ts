import { window, commands, ExtensionContext } from 'vscode';
import { ChangelistView } from '../ui/changelist/view';
import { ChangelistNode } from '../ui/changelist/nodes';
import { Git, GitOp } from '../git/commands';
import { WorkspaceAdapter } from '../workspace';
import { store } from '../shared/store';
import { logger } from '../shared/logger';
import { Commands, Msg, NO_FILES_PLACEHOLDER } from '../shared/constants';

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
  handler: (arg: any) => Promise<void>,
  opts: { checkInit?: boolean } = {}
): void {
  commands.registerCommand(id, async (arg: any) => {
    logger.appendLine(`cmd: ${id}`);
    if (!(await guard(view, opts.checkInit ?? false))) { return; }
    try {
      await handler(arg);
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

    const status = await view.getGitStatus(repoName);
    await Promise.all(
      Object.keys(files).map(async (fileName) => {
        if (!(await view.isUntracked(fileName, status, repoName))) {
          await Git.try(GitOp.UnassumeUnchanged, wsPath, fileName);
        }
      })
    );
  });

  // ── stage changelist ─────────────────────────────────────────────────────────
  reg(Commands.changelist.stage, view, async (node: ChangelistNode) => {
    if (!node) { return; }
    const clName   = view.transformChangelistName(node.key);
    const repoName = node.parentKey;
    const wsPath   = view.getRepoWorkspacePath(repoName);
    const tree     = view.getTree();

    const files: Record<string, any> = repoName
      ? (tree[repoName] as any)?.[clName] ?? {}
      : (tree[clName] as any) ?? {};

    const filePaths = Object.keys(files);
    const status    = await view.getGitStatus(repoName);

    await Promise.all(
      filePaths.map(async (f) => {
        await view.removeFileFromChangelist(clName, f, repoName);
        if (!(await view.isUntracked(f, status, repoName))) {
          await Git.try(GitOp.UnassumeUnchanged, wsPath, f);
        }
      })
    );

    await view.onTreeChange();
    await Git.try(GitOp.AddForce, wsPath, ...filePaths);
  });

  // ── remove file from changelist ───────────────────────────────────────────────
  reg(Commands.changelist.removeFile, view, async (node: ChangelistNode) => {
    if (!node) { return; }
    const fileName     = node.key;
    if (fileName === NO_FILES_PLACEHOLDER) { return; }
    const changelistName = node.parentKey;
    if (!changelistName) { window.showErrorMessage(Msg.changelistNotFound); return; }

    const loc      = view.findFileLocation(fileName) ?? { changelistName, repoName: undefined };
    const repoName = loc.repoName;
    const wsPath   = view.getRepoWorkspacePath(repoName);

    await view.removeFileFromChangelist(changelistName, fileName, repoName);
    window.showInformationMessage(
      Msg.fileRemovedFrom.replace('{changelist}', changelistName)
    );
    await view.onTreeChange();

    if (!(await view.isUntracked(fileName, undefined, repoName))) {
      await Git.try(GitOp.UnassumeUnchanged, wsPath, fileName);
    }
  });

  // ── stage file ───────────────────────────────────────────────────────────────
  reg(Commands.changelist.stageFile, view, async (node: ChangelistNode) => {
    if (!node) { return; }
    const fileName       = node.key;
    if (fileName === NO_FILES_PLACEHOLDER) { return; }
    const changelistName = node.parentKey;
    if (!changelistName) { window.showErrorMessage(Msg.changelistNotFound); return; }

    const loc      = view.findFileLocation(fileName) ?? { changelistName, repoName: undefined };
    const repoName = loc.repoName;
    const wsPath   = view.getRepoWorkspacePath(repoName);

    await view.removeFileFromChangelist(changelistName, fileName, repoName);
    window.showInformationMessage(
      Msg.fileRemovedFrom.replace('{changelist}', changelistName)
    );
    await view.onTreeChange();

    if (!(await view.isUntracked(fileName, undefined, repoName))) {
      await Git.try(GitOp.UnassumeUnchanged, wsPath, fileName);
    }
    await Git.try(GitOp.AddForce, wsPath, fileName);
  });

  // ── add file to changelist (from SCM panel) ───────────────────────────────────
  reg(Commands.changelist.addFile, view, async (node) => {
    if (!node?.resourceUri) { return; }

    const fileFsPath  = (node.resourceUri.fsPath as string).replace(/\\/g, '/');
    const matchedRepo = view.getRepoNames().find(name => {
      const rp = view.getRepoWorkspacePath(name)?.replace(/\\/g, '/');
      return rp && fileFsPath.startsWith(rp);
    }) ?? view.getRepoNames()[0];

    const wsPath      = view.getRepoWorkspacePath(matchedRepo) ?? '';
    const relative    = node.resourceUri.fsPath.replace(wsPath, '');
    const fileName    = relative.startsWith('/') || relative.startsWith('\\')
      ? relative.slice(1) : relative;

    const changelistName = await window.showQuickPick(
      view.getChangelistNames(matchedRepo),
      { title: Msg.selectChangelist }
    );
    if (!changelistName) { window.showErrorMessage(Msg.changelistNameEmpty); return; }

    await view.addFileToChangelist(changelistName, fileName, matchedRepo);

    if (!(await view.isUntracked(fileName, undefined, matchedRepo))) {
      await Git.try(GitOp.AssumeUnchanged, wsPath, fileName);
    }

    window.showInformationMessage(
      Msg.fileAddedTo.replace('{changelist}', changelistName)
    );
  });
}
