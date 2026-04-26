import { execSync } from 'child_process';
import { Uri } from 'vscode';
import { resolve } from 'path';
import { run } from './runner';
import { logger } from '../shared/logger';
import { NEWLINE_RE } from '../shared/constants';

export interface StatusEntry {
  /** Two-character status code from `git status --short`. */
  code: string;
  path: string;
}

/** Returns the parsed git status for the given workspace URI. */
export async function getRepoStatus(wsUri: Uri): Promise<StatusEntry[]> {
  try {
    const cwd = wsUri.fsPath.includes('.git')
      ? resolve(wsUri.fsPath, '../')
      : wsUri.fsPath;
    const raw = await run('git status --short', { cwd });
    return parseStatus(raw);
  } catch (err) {
    logger.appendLine(`[Error] git status: ${(err as Error).message}`);
    return [];
  }
}

/** Returns raw status lines for a workspace root path. */
export function getStatusLines(wsPath: string): StatusEntry[] {
  try {
    const raw = execSync('git status --short --porcelain', { cwd: wsPath, encoding: 'utf-8' });
    return parseStatus(raw);
  } catch {
    return [];
  }
}

/** Returns true when the file is untracked (`??`) in the given status list.
 *  Also matches files inside untracked directories (git shows `?? dir/`). */
export function isUntracked(filePath: string, entries: StatusEntry[]): boolean {
  return entries.some(e => e.code.trim() === '??' && (e.path.includes(filePath) || filePath.startsWith(e.path)));
}

/** Returns true when the file has staged changes (first column is not space or ?). */
export function isStaged(filePath: string, entries: StatusEntry[]): boolean {
  return entries.some(e => e.code[0] !== ' ' && e.code[0] !== '?' && (e.path.includes(filePath) || filePath.startsWith(e.path)));
}

/** Returns true when the file exists in HEAD (i.e. is tracked by git). */
export function isFileInHead(filePath: string, wsPath: string): boolean {
  try {
    const escaped = filePath.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    execSync(`git cat-file -e "HEAD:${escaped}"`, { cwd: wsPath, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function parseStatus(raw: string): StatusEntry[] {
  return raw
    .split(NEWLINE_RE)
    .filter(Boolean)
    .map(line => ({
      code: line.slice(0, 2),
      path: line.slice(3).trim().replace(/^"(.+)"$/, '$1'),
    }));
}
