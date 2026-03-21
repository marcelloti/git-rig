import * as vscode from 'vscode';
import { WorkspaceAdapter } from './workspace';
import { GitManager } from './git/manager';
import { ChangelistView } from './ui/changelist/view';
import { ShelfView } from './ui/shelf/view';
import { registerChangelistCommands } from './commands/changelist';
import { registerShelfCommands } from './commands/shelf';
import { registerMergeCommands }  from './commands/merge';
import { BranchView }             from './ui/branch/view';
import { registerBranchCommands } from './commands/branch';
import { store } from './shared/store';
import { logger } from './shared/logger';
import { EXTENSION_ID, VIEW_CHANGELISTS_ID } from './shared/constants';
import { RepoConfig } from './shared/types';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  logger.appendLine(`"${EXTENSION_ID}" activated`);

  if (!WorkspaceAdapter.hasWorkspace || !WorkspaceAdapter.isTrusted) {
    logger.appendLine('No trusted workspace found — extension inactive.');
    return;
  }

  const repos: RepoConfig[] = [];

  for (const folder of WorkspaceAdapter.folders ?? []) {
    const toplevel = GitManager.getRootPath(folder.uri.fsPath);
    if (!toplevel) { continue; }

    const gitRootPath = GitManager.getGitDir(toplevel);
    if (repos.some(r => r.gitRootPath === gitRootPath)) { continue; } // deduplicate

    repos.push({ name: folder.name, gitRootPath, workspaceRootUri: folder.uri });
    logger.appendLine(`Git repo: "${folder.name}" → ${toplevel}`);
  }

  if (!repos.length) {
    logger.appendLine('No git repositories found.');
    return;
  }

  store.isGitRepoFound = true;
  logger.appendLine(`Repos: ${repos.map(r => r.name).join(', ')}`);

  const changelistView = new ChangelistView(context, { id: VIEW_CHANGELISTS_ID, repos });
  registerChangelistCommands({ view: changelistView, context });

  const shelfView = new ShelfView(context, repos);
  registerShelfCommands({ view: shelfView, context });

  const branchView = new BranchView(context, repos);
  registerBranchCommands({ view: branchView, context });

  registerMergeCommands({
    context,
    wsRoots: repos.map(r => r.workspaceRootUri.fsPath),
    gitDirs: repos.map(r => r.gitRootPath),
  });

  await changelistView.initConfigFile();
  await changelistView.scheduleRefresh(true);
}

export function deactivate(): void {}
