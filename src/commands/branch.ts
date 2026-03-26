import * as vscode from 'vscode';
import { BranchView, BranchNode } from '../ui/branch/view';
import { Commands }               from '../shared/constants';
import { logger }                 from '../shared/logger';
import { run }                    from '../git/runner';
import {
  listBranches,
  getCurrentBranch,
  checkout,
  checkoutRemote,
  createBranchFrom,
  mergeIntoCurrent,
  rebaseCurrentOnto,
  checkoutAndRebase,
  renameBranch,
  deleteBranch,
  fetchAll,
  fetchRemoteBranch,
  updateLocalBranch,
} from '../git/branches';

export function registerBranchCommands(opts: {
  view:    BranchView;
  context: vscode.ExtensionContext;
}): void {
  const { view, context } = opts;

  function reg(id: string, fn: (node?: BranchNode) => Promise<void>): void {
    context.subscriptions.push(
      vscode.commands.registerCommand(id, async (node?: BranchNode) => {
        logger.appendLine(`[Branch] ${id}`);
        try {
          await fn(node);
        } catch (err) {
          const msg = (err as Error).message;
          logger.appendLine(`[Branch ERR] ${id}: ${msg}`);
          vscode.window.showErrorMessage(msg);
        }
      })
    );
  }

  // ── Refresh ──────────────────────────────────────────────────────────────────
  reg(Commands.branch.refresh, async () => {
    view.refresh();
  });

  // ── Filter ────────────────────────────────────────────────────────────────────
  reg(Commands.branch.filter, async () => {
    const text = await vscode.window.showInputBox({
      title:       'Filter Branches',
      prompt:      'Filter by name (leave empty to clear)',
      value:       view.filter,
      placeHolder: 'e.g. feature',
    });
    if (text === undefined) { return; } // cancelled
    view.setFilter(text);
  });

  // ── Fetch all remotes ─────────────────────────────────────────────────────────
  reg(Commands.branch.fetch, async () => {
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.SourceControl, title: 'Fetching…' },
      () => fetchAll(view.wsPath)
    );
    view.refresh();
  });

  // ── New branch (from toolbar: base = current branch) ─────────────────────────
  reg(Commands.branch.newBranch, async () => {
    const current = await getCurrentBranch(view.wsPath);
    await doCreateBranch(view, current);
  });

  // ── New branch from a specific branch (context menu) ──────────────────────────
  reg(Commands.branch.newBranchFrom, async (node) => {
    if (!node) { return; }
    await doCreateBranch(view, node.branch.name);
  });

  // ── Checkout ──────────────────────────────────────────────────────────────────
  reg(Commands.branch.checkout, async (node) => {
    if (!node) { return; }
    if (node.branch.kind === 'remote') {
      // Check whether a local tracking branch already exists
      const branches = await listBranches(node.wsPath);
      const localName = node.branch.remoteBranch!;
      const exists    = branches.some(b => b.kind === 'local' && b.name === localName);
      if (exists) {
        await checkout(node.wsPath, localName);
      } else {
        await checkoutRemote(node.wsPath, node.branch);
      }
    } else {
      await checkout(node.wsPath, node.branch.name);
    }
    view.refresh();
  });

  // ── Merge selected branch into current ───────────────────────────────────────
  reg(Commands.branch.mergeIntoCurrent, async (node) => {
    if (!node) { return; }
    const current = await getCurrentBranch(node.wsPath);
    const choice  = await vscode.window.showWarningMessage(
      `Merge '${node.branch.name}' into '${current}'?`,
      { modal: true }, 'Merge'
    );
    if (choice !== 'Merge') { return; }

    const { hadConflicts } = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.SourceControl, title: `Merging '${node.branch.name}'…` },
      () => mergeIntoCurrent(node!.wsPath, node!.branch.name)
    );
    view.refresh();

    if (hadConflicts) {
      vscode.window.showWarningMessage(
        `Merge conflict detected. Resolve the conflicts and commit.`,
        'Open Merge Tool'
      ).then(c => {
        if (c === 'Open Merge Tool') {
          vscode.commands.executeCommand(Commands.merge.openFile);
        }
      });
    } else {
      vscode.window.showInformationMessage(`Merged '${node.branch.name}' into '${current}'.`);
    }
  });

  // ── Rebase current onto selected branch ──────────────────────────────────────
  reg(Commands.branch.rebaseCurrentOnto, async (node) => {
    if (!node) { return; }
    const current = await getCurrentBranch(node.wsPath);
    const choice  = await vscode.window.showWarningMessage(
      `Rebase '${current}' onto '${node.branch.name}'?`,
      { modal: true }, 'Rebase'
    );
    if (choice !== 'Rebase') { return; }

    const { hadConflicts } = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.SourceControl, title: `Rebasing onto '${node.branch.name}'…` },
      () => rebaseCurrentOnto(node!.wsPath, node!.branch.name)
    );
    view.refresh();

    if (hadConflicts) {
      vscode.window.showWarningMessage(
        `Rebase conflict detected. Resolve the conflicts to continue.`,
        'Open Merge Tool'
      ).then(c => {
        if (c === 'Open Merge Tool') {
          vscode.commands.executeCommand(Commands.merge.openFile);
        }
      });
    } else {
      vscode.window.showInformationMessage(`Rebased '${current}' onto '${node.branch.name}'.`);
    }
  });

  // ── Checkout and rebase onto current ─────────────────────────────────────────
  reg(Commands.branch.checkoutAndRebase, async (node) => {
    if (!node) { return; }
    const current = await getCurrentBranch(node.wsPath);
    const choice  = await vscode.window.showWarningMessage(
      `Checkout '${node.branch.name}' and rebase it onto '${current}'?`,
      { modal: true }, 'Checkout & Rebase'
    );
    if (choice !== 'Checkout & Rebase') { return; }

    const { hadConflicts } = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.SourceControl, title: `Checking out and rebasing '${node.branch.name}'…` },
      () => checkoutAndRebase(node!.wsPath, node!.branch.name, current)
    );
    view.refresh();

    if (hadConflicts) {
      vscode.window.showWarningMessage(
        `Rebase conflict on '${node.branch.name}'. Resolve the conflicts to continue.`,
        'Open Merge Tool'
      ).then(c => {
        if (c === 'Open Merge Tool') {
          vscode.commands.executeCommand(Commands.merge.openFile);
        }
      });
    } else {
      vscode.window.showInformationMessage(`Checked out '${node.branch.name}' and rebased onto '${current}'.`);
    }
  });

  // ── Rename ────────────────────────────────────────────────────────────────────
  reg(Commands.branch.rename, async (node) => {
    if (!node) { return; }
    const newName = await vscode.window.showInputBox({
      title:  `Rename branch '${node.branch.name}'`,
      value:  node.branch.name,
      prompt: 'Enter new branch name',
      validateInput: v => v?.trim() ? undefined : 'Name cannot be empty',
    });
    if (!newName?.trim()) { return; }
    await renameBranch(node.wsPath, node.branch.name, newName.trim());
    view.refresh();
  });

  // ── Delete ────────────────────────────────────────────────────────────────────
  reg(Commands.branch.delete, async (node) => {
    if (!node) { return; }
    const choice = await vscode.window.showWarningMessage(
      `Delete branch '${node.branch.name}'?`,
      { modal: true }, 'Delete'
    );
    if (choice !== 'Delete') { return; }

    try {
      await deleteBranch(node.wsPath, node.branch.name);
    } catch (err) {
      // Branch not fully merged — offer force delete
      const force = await vscode.window.showWarningMessage(
        `Branch '${node.branch.name}' is not fully merged. Force delete?`,
        { modal: true }, 'Force Delete'
      );
      if (force !== 'Force Delete') { return; }
      await deleteBranch(node.wsPath, node.branch.name, true);
    }
    view.refresh();
  });

  // ── Update branch from remote ─────────────────────────────────────────────────
  reg(Commands.branch.update, async (node) => {
    if (!node) { return; }

    if (node.branch.isCurrent) {
      // Current branch: git pull
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.SourceControl, title: `Pulling '${node.branch.name}'…` },
        () => run('git pull', { cwd: node!.wsPath })
      );
    } else {
      // Non-current branch: fast-forward without checkout
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.SourceControl, title: `Updating '${node.branch.name}'…` },
        () => updateLocalBranch(node!.wsPath, node!.branch)
      );
    }

    view.refresh();
    vscode.window.showInformationMessage(`Branch '${node.branch.name}' updated.`);
  });

  // ── Fetch specific remote branch ──────────────────────────────────────────────
  reg(Commands.branch.fetchRemote, async (node) => {
    if (!node || !node.branch.remoteName || !node.branch.remoteBranch) { return; }
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.SourceControl, title: `Fetching ${node.branch.name}…` },
      () => fetchRemoteBranch(node!.wsPath, node!.branch.remoteName!, node!.branch.remoteBranch!)
    );
    view.refresh();
  });
}

// ── Shared helper ─────────────────────────────────────────────────────────────

async function doCreateBranch(view: BranchView, fromRef: string): Promise<void> {
  const name = await vscode.window.showInputBox({
    title:  `New branch from '${fromRef}'`,
    prompt: 'Branch name',
    validateInput: v => v?.trim() ? undefined : 'Name cannot be empty',
  });
  if (!name?.trim()) { return; }
  await createBranchFrom(view.wsPath, name.trim(), fromRef);
  view.refresh();
}
