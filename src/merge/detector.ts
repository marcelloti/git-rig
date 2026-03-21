import * as fs   from 'fs';
import * as path from 'path';
import { run }   from '../git/runner';

export type ConflictState = 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'none';

/** Inspect .git/ flags to determine what operation produced the conflicts */
export function getConflictState(gitDir: string): ConflictState {
  if (fs.existsSync(path.join(gitDir, 'MERGE_HEAD')))                    { return 'merge'; }
  if (fs.existsSync(path.join(gitDir, 'CHERRY_PICK_HEAD')))              { return 'cherry-pick'; }
  if (fs.existsSync(path.join(gitDir, 'REVERT_HEAD')))                   { return 'revert'; }
  if (fs.existsSync(path.join(gitDir, 'REBASE_HEAD')) ||
      fs.existsSync(path.join(gitDir, 'rebase-merge')) ||
      fs.existsSync(path.join(gitDir, 'rebase-apply')))                  { return 'rebase'; }
  return 'none';
}

/** Returns workspace-relative paths of files with unresolved conflicts */
export async function getConflictedFiles(wsPath: string): Promise<string[]> {
  try {
    const out = await run('git diff --name-only --diff-filter=U --diff-filter=AA', { cwd: wsPath });
    return out.trim().split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

/** Returns the absolute path of .git/ for the given workspace root */
export function getGitDir(wsPath: string): string {
  // GitManager.getGitDir already handles worktrees, reuse its logic
  const { GitManager } = require('../git/manager') as typeof import('../git/manager');
  return GitManager.getGitDir(wsPath);
}

/** Quick check: does the file at fsPath still contain conflict markers? */
export function fileHasConflicts(fsPath: string): boolean {
  try {
    const content = fs.readFileSync(fsPath, 'utf8');
    return /^<{7} /m.test(content);
  } catch {
    return false;
  }
}
