import { execSync } from 'child_process';
import { readdirSync } from 'fs';
import { resolve } from 'path';
import { WorkspaceAdapter } from '../workspace';
import { logger } from '../shared/logger';

export class GitManager {
  /** Returns true when the path is inside a git work-tree. */
  static isInitialized(path?: string): boolean {
    try {
      execSync('git rev-parse --is-inside-work-tree', { cwd: path, stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Resolves the absolute git repository root that contains the given path,
   * or null when the path is not inside any repository.
   */
  static getRootPath(path: string): string | null {
    try {
      return execSync('git rev-parse --show-toplevel', { cwd: path, encoding: 'utf-8' }).trim();
    } catch (err) {
      logger.appendLine(`[GitManager] getRootPath("${path}") failed: ${(err as Error).message}`);
      return null;
    }
  }

  /** Returns the .git directory path for a workspace root. */
  static getGitDir(workspaceRoot?: string): string {
    if (workspaceRoot && WorkspaceAdapter.isTrusted) {
      return resolve(workspaceRoot, '.git');
    }
    return resolve('.git');
  }

  /** Recursively locates git repositories under path, up to maxDepth levels. */
  static findRepos(path: string, maxDepth = 3): string[] {
    if (maxDepth <= 0) { return []; }
    try {
      const found: string[] = [];
      for (const entry of readdirSync(path, { withFileTypes: true })) {
        if (!entry.isDirectory()) { continue; }
        if (entry.name.startsWith('.') || entry.name === 'node_modules') { continue; }
        const full = resolve(path, entry.name);
        if (this.isInitialized(full)) {
          found.push(full);
        } else {
          found.push(...this.findRepos(full, maxDepth - 1));
        }
      }
      return found;
    } catch (err) {
      logger.appendLine(`[WARN] findRepos error at "${path}": ${(err as Error).message}`);
      return [];
    }
  }
}
