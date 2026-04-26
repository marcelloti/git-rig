import * as vscode from 'vscode';
import * as path   from 'path';
import { MergeView }           from '../merge/view';
import { getConflictState, getConflictedFiles, getGitDir } from '../merge/detector';
import { Commands }            from '../shared/constants';
import { logger }              from '../shared/logger';
import { run }                 from '../git/runner';

export function registerMergeCommands(opts: {
  context:    vscode.ExtensionContext;
  getWsRoots: () => string[];
  getGitDirs: () => string[];
}): { setupWatchers: () => void } {
  const { context, getWsRoots, getGitDirs } = opts;
  const view = new MergeView(context);

  // ── Open merge tool for a specific file ───────────────────────────────────
  context.subscriptions.push(
    vscode.commands.registerCommand(Commands.merge.openFile, async (uri?: vscode.Uri) => {
      if (!uri) {
        // If no URI provided, let user pick from conflicted files
        uri = await pickConflictedFile(getWsRoots());
        if (!uri) { return; }
      }
      await view.open(uri);
    })
  );

  // ── Mark file as resolved (git add) ───────────────────────────────────────
  context.subscriptions.push(
    vscode.commands.registerCommand(Commands.merge.markResolved, async (uri?: vscode.Uri) => {
      if (!uri) { return; }
      const wsRoots = getWsRoots();
      const wsRoot = wsRoots.find(r => uri!.fsPath.startsWith(r)) ?? wsRoots[0];
      if (!wsRoot) { return; }
      const rel = path.relative(wsRoot, uri.fsPath);
      try {
        await run(`git add ${JSON.stringify(rel)}`, { cwd: wsRoot });

        // Check if there are still unresolved files before committing
        const remaining = await getConflictedFiles(wsRoot);
        if (remaining.length > 0) {
          vscode.window.showInformationMessage(`Marked "${rel}" as resolved. ${remaining.length} file(s) still have conflicts.`);
          return;
        }

        // All conflicts resolved — check if a merge/cherry-pick/revert is pending
        const state = getConflictState(getGitDir(wsRoot));
        if (state !== 'none') {
          await run('git commit --no-edit', { cwd: wsRoot });
          vscode.window.showInformationMessage(`Merge committed successfully.`);
        } else {
          vscode.window.showInformationMessage(`Marked "${rel}" as resolved.`);
        }
      } catch (err) {
        vscode.window.showErrorMessage(`Could not mark as resolved: ${(err as Error).message}`);
      }
    })
  );

  // ── Auto-detect conflicts when .git state files change ────────────────────
  // Watchers are set up lazily — re-evaluated each call so newly discovered repos are covered.
  const watchedDirs = new Set<string>();
  const setupWatchers = () => {
    const wsRoots = getWsRoots();
    const gitDirs = getGitDirs();
    for (let i = 0; i < gitDirs.length; i++) {
      const gitDir = gitDirs[i];
      const wsRoot = wsRoots[i];
      if (watchedDirs.has(gitDir)) { continue; }
      watchedDirs.add(gitDir);

      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(vscode.Uri.file(gitDir), '{MERGE_HEAD,CHERRY_PICK_HEAD,REBASE_HEAD,rebase-merge,rebase-apply}')
      );

      const check = async () => {
        const state = getConflictState(gitDir);
        if (state === 'none') { return; }

        const files = await getConflictedFiles(wsRoot);
        if (!files.length) { return; }

        logger.appendLine(`[Merge] ${state} conflict detected — ${files.length} file(s)`);

        const label = stateLabel(state);
        const choice = await vscode.window.showWarningMessage(
          `${label}: ${files.length} file${files.length !== 1 ? 's have' : ' has'} conflicts.`,
          'Open Merge Tool',
          'Dismiss',
        );

        if (choice === 'Open Merge Tool') {
          const uri = await pickConflictedFile([wsRoot]);
          if (uri) { await view.open(uri); }
        }
      };

      watcher.onDidCreate(check);
      watcher.onDidChange(check);
      context.subscriptions.push(watcher);
      check();
    }
  };

  return { setupWatchers };
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function pickConflictedFile(wsRoots: string[]): Promise<vscode.Uri | undefined> {
  const all: { label: string; uri: vscode.Uri }[] = [];

  for (const root of wsRoots) {
    const files = await getConflictedFiles(root);
    for (const f of files) {
      all.push({ label: f, uri: vscode.Uri.file(path.join(root, f)) });
    }
  }

  if (!all.length) {
    vscode.window.showInformationMessage('No conflicted files found.');
    return undefined;
  }
  if (all.length === 1) { return all[0].uri; }

  const picked = await vscode.window.showQuickPick(
    all.map(a => a.label),
    { title: 'Select file to resolve' }
  );
  return picked ? all.find(a => a.label === picked)?.uri : undefined;
}

function stateLabel(state: string): string {
  switch (state) {
    case 'merge':       return 'Merge conflict';
    case 'rebase':      return 'Rebase conflict';
    case 'cherry-pick': return 'Cherry-pick conflict';
    case 'revert':      return 'Revert conflict';
    default:            return 'Conflict';
  }
}
