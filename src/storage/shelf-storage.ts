import { execSync } from 'child_process';
import {
  readFileSync, writeFileSync, mkdirSync,
  existsSync, rmSync, readdirSync, statSync,
} from 'fs';
import { join, dirname } from 'path';
import { logger } from '../shared/logger';
import { ShelfEntry } from '../shared/types';
import { getStatusLines, isFileInHead } from '../git/status';
import { isWindows } from '../shared/platform';

export const SHELVES_DIR = '.vscode/shelves';

function newShelfId(): string {
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

// On Windows (cmd.exe), backslashes inside double-quoted strings are literal —
// no escaping needed. Inner quotes are escaped with "".
// On Unix (bash), backslashes must be escaped and inner quotes use \".
function q(s: string): string {
  if (isWindows) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

// On Windows, git may have core.autocrlf=true which can cause patch mismatches.
const gitBase = isWindows ? 'git -c core.autocrlf=false apply' : 'git apply';

/** Try apply strategies in order: strict → 3-way merge → reject (best-effort).
 *  Returns 'clean' if applied fully, 'reject' if .rej files were created. */
function tryApply(args: string, cwd: string): 'clean' | 'reject' {
  const strategies = [
    `${gitBase} --whitespace=nowarn ${args}`,
    `${gitBase} --whitespace=nowarn --3way ${args}`,
  ];
  for (const cmd of strategies) {
    try { execSync(cmd, { cwd, stdio: 'pipe' }); return 'clean'; } catch { /**/ }
  }
  // Last resort — reject mode applies what it can, saves .rej for the rest
  try {
    execSync(`${gitBase} --whitespace=nowarn --reject ${args}`, { cwd, stdio: 'pipe' });
    return 'clean';
  } catch {
    // --reject exits non-zero even when partial apply succeeds; treat as warning
    return 'reject';
  }
}

function ensureGitignored(wsPath: string, pattern: string): void {
  const gitignorePath = join(wsPath, '.gitignore');
  const content = existsSync(gitignorePath) ? readFileSync(gitignorePath, 'utf-8') : '';
  if (content.split('\n').some(l => l.trim() === pattern)) { return; }
  const sep = content && !content.endsWith('\n') ? '\n' : '';
  writeFileSync(gitignorePath, content + sep + pattern + '\n');
}

function safeRm(fullPath: string): void {
  if (!existsSync(fullPath)) { return; }
  const isDir = statSync(fullPath).isDirectory();
  rmSync(fullPath, { force: true, recursive: isDir });
}

export class ShelfStorage {
  static shelvesPath(wsPath: string): string {
    return join(wsPath, SHELVES_DIR);
  }

  /** Lists all shelves for a given repo, newest first. */
  static list(wsPath: string, repoName: string): ShelfEntry[] {
    const dir = this.shelvesPath(wsPath);
    if (!existsSync(dir)) { return []; }
    const entries: ShelfEntry[] = [];
    for (const id of readdirSync(dir)) {
      const meta = join(dir, id, 'metadata.json');
      if (!existsSync(meta)) { continue; }
      try {
        const parsed = JSON.parse(readFileSync(meta, 'utf-8')) as ShelfEntry;
        if (parsed.repoName === repoName) { entries.push(parsed); }
      } catch {
        logger.appendLine(`[WARN] Unreadable shelf metadata: ${meta}`);
      }
    }
    return entries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** Returns all modified files for the repo as { status, path } pairs. */
  static getModifiedFiles(wsPath: string): Array<{ status: string; path: string }> {
    return getStatusLines(wsPath).map(e => ({ status: e.code, path: e.path }));
  }

  /**
   * Shelves the selected files:
   * 1. Generates a patch for tracked files (git diff HEAD)
   * 2. Saves raw content for untracked/new files
   * 3. Reverts all files to HEAD / removes them from the tree
   */
  static create(name: string, files: string[], wsPath: string, repoName: string): ShelfEntry {
    const tracked: string[] = [];
    const untracked: string[] = [];
    for (const f of files) {
      (isFileInHead(f, wsPath) ? tracked : untracked).push(f);
    }

    const id      = newShelfId();
    const shelfDir = join(wsPath, SHELVES_DIR, id);
    mkdirSync(shelfDir, { recursive: true });
    ensureGitignored(wsPath, '.vscode/shelves/');

    // Patch for tracked files
    let patch = '';
    if (tracked.length) {
      try {
        patch = execSync(`git diff HEAD -- ${tracked.map(q).join(' ')}`, {
          cwd: wsPath, encoding: 'utf-8',
        });
      } catch (err) {
        logger.appendLine(`[WARN] git diff HEAD: ${(err as Error).message}`);
      }
    }

    const entry: ShelfEntry = {
      id, name, repoName,
      createdAt: new Date().toISOString(),
      trackedFiles: tracked,
      untrackedFiles: untracked,
    };

    writeFileSync(join(shelfDir, 'metadata.json'), JSON.stringify(entry, null, 2));
    writeFileSync(join(shelfDir, 'changes.patch'), patch);

    // Persist untracked file contents
    if (untracked.length) {
      const newFilesDir = join(shelfDir, 'new_files');
      mkdirSync(newFilesDir, { recursive: true });
      untracked.forEach((file, i) => {
        try {
          const content = readFileSync(join(wsPath, file), 'utf-8');
          writeFileSync(join(newFilesDir, `${i}.json`), JSON.stringify({ path: file, content }));
        } catch {
          logger.appendLine(`[WARN] Cannot read file for shelf: ${file}`);
        }
      });
    }

    // Revert tracked files
    if (tracked.length) {
      try {
        execSync(`git checkout HEAD -- ${tracked.map(q).join(' ')}`, { cwd: wsPath });
      } catch (err) {
        logger.appendLine(`[WARN] git checkout HEAD: ${(err as Error).message}`);
      }
    }

    // Remove untracked/staged files from disk
    for (const file of untracked) {
      try { execSync(`git rm --cached -r -- ${q(file)}`, { cwd: wsPath, stdio: 'ignore' }); } catch { /**/ }
      safeRm(join(wsPath, file));
    }

    logger.appendLine(`[Shelf] Created "${name}" (${tracked.length} tracked, ${untracked.length} untracked)`);
    return entry;
  }

  /** Adds a single file to an existing shelf and reverts it. */
  static addFile(entry: ShelfEntry, filePath: string, wsPath: string): ShelfEntry {
    ensureGitignored(wsPath, '.vscode/shelves/');
    const shelfDir = join(wsPath, SHELVES_DIR, entry.id);
    const allFiles = [...entry.trackedFiles, ...entry.untrackedFiles];

    if (allFiles.includes(filePath)) {
      // Remove old version before re-adding with updated content
      entry = this.removeFile(entry, filePath, wsPath);
    }

    if (isFileInHead(filePath, wsPath)) {
      let diff = '';
      try {
        diff = execSync(`git diff HEAD -- ${q(filePath)}`, { cwd: wsPath, encoding: 'utf-8' });
      } catch (err) {
        logger.appendLine(`[WARN] git diff: ${(err as Error).message}`);
      }

      if (diff.trim()) {
        const patchPath = join(shelfDir, 'changes.patch');
        const existing  = existsSync(patchPath) ? readFileSync(patchPath, 'utf-8') : '';
        writeFileSync(patchPath, (existing.trimEnd() || '') + (existing.trim() ? '\n' : '') + diff);
      }

      try { execSync(`git checkout HEAD -- ${q(filePath)}`, { cwd: wsPath }); } catch (err) {
        logger.appendLine(`[WARN] git checkout: ${(err as Error).message}`);
      }

      entry = { ...entry, trackedFiles: [...entry.trackedFiles, filePath] };
    } else {
      const newFilesDir = join(shelfDir, 'new_files');
      mkdirSync(newFilesDir, { recursive: true });
      const idx  = existsSync(newFilesDir) ? readdirSync(newFilesDir).length : 0;
      const full = join(wsPath, filePath);
      try {
        const content = readFileSync(full, 'utf-8');
        writeFileSync(join(newFilesDir, `${idx}.json`), JSON.stringify({ path: filePath, content }));
      } catch {
        throw new Error(`Cannot read "${filePath}".`);
      }
      try { execSync(`git rm --cached -r -- ${q(filePath)}`, { cwd: wsPath, stdio: 'ignore' }); } catch { /**/ }
      safeRm(full);

      entry = { ...entry, untrackedFiles: [...entry.untrackedFiles, filePath] };
    }

    writeFileSync(join(shelfDir, 'metadata.json'), JSON.stringify(entry, null, 2));
    logger.appendLine(`[Shelf] Added "${filePath}" to shelf "${entry.name}"`);
    return entry;
  }

  /** Restores all changes from a shelf to the working tree. Returns true if hunks were rejected. */
  static apply(entry: ShelfEntry, wsPath: string): boolean {
    const shelfDir  = join(wsPath, SHELVES_DIR, entry.id);
    const patchPath = join(shelfDir, 'changes.patch');

    let hadRejects = false;
    if (existsSync(patchPath) && readFileSync(patchPath, 'utf-8').trim()) {
      hadRejects = tryApply(q(patchPath), wsPath) === 'reject';
    }

    this.restoreUntrackedFiles(shelfDir, wsPath);
    if (hadRejects) {
      logger.appendLine(`[Shelf] Applied "${entry.name}" with rejected hunks (.rej files created)`);
    } else {
      logger.appendLine(`[Shelf] Applied "${entry.name}"`);
    }
    return hadRejects;
  }

  /** Restores a single file from a shelf. Returns 'reject' if hunks were rejected. */
  static applyFile(entry: ShelfEntry, filePath: string, wsPath: string): 'clean' | 'reject' {
    const shelfDir = join(wsPath, SHELVES_DIR, entry.id);

    if (entry.trackedFiles.includes(filePath)) {
      const patchPath = join(shelfDir, 'changes.patch');
      if (!existsSync(patchPath) || !readFileSync(patchPath, 'utf-8').trim()) {
        throw new Error('No patch content found for this shelf.');
      }
      const result = tryApply(`--include=${q(filePath)} ${q(patchPath)}`, wsPath);
      if (result === 'reject') {
        logger.appendLine(`[Shelf] Applied "${filePath}" from "${entry.name}" with rejected hunks`);
        return 'reject';
      }
      logger.appendLine(`[Shelf] Applied file "${filePath}" from "${entry.name}"`);
      return 'clean';
    }

    if (entry.untrackedFiles.includes(filePath)) {
      const newFilesDir = join(shelfDir, 'new_files');
      if (!existsSync(newFilesDir)) { throw new Error('No saved content for untracked files.'); }
      for (const fname of readdirSync(newFilesDir)) {
        try {
          const { path, content } = JSON.parse(readFileSync(join(newFilesDir, fname), 'utf-8'));
          if (path === filePath) {
            const full = join(wsPath, path);
            mkdirSync(dirname(full), { recursive: true });
            writeFileSync(full, content);
            logger.appendLine(`[Shelf] Restored untracked "${filePath}" from "${entry.name}"`);
            return 'clean';
          }
        } catch { /**/ }
      }
      throw new Error(`"${filePath}" not found in shelf.`);
    }

    throw new Error(`"${filePath}" is not part of shelf "${entry.name}".`);
  }

  /** Removes a single file from a shelf (metadata + patch/content). */
  static removeFile(entry: ShelfEntry, filePath: string, wsPath: string): ShelfEntry {
    const shelfDir = join(wsPath, SHELVES_DIR, entry.id);

    if (entry.trackedFiles.includes(filePath)) {
      // Filter the file's diff out of the combined patch
      const patchPath = join(shelfDir, 'changes.patch');
      if (existsSync(patchPath)) {
        const patch = readFileSync(patchPath, 'utf-8');
        const sections = patch.split(/(?=^diff --git )/m);
        const filtered = sections.filter(s =>
          !s.includes(`a/${filePath}`) || !s.includes(`b/${filePath}`)
        ).join('');
        writeFileSync(patchPath, filtered);
      }
      entry = { ...entry, trackedFiles: entry.trackedFiles.filter(f => f !== filePath) };
    } else if (entry.untrackedFiles.includes(filePath)) {
      // Remove the content snapshot
      const newFilesDir = join(shelfDir, 'new_files');
      if (existsSync(newFilesDir)) {
        for (const fname of readdirSync(newFilesDir)) {
          try {
            const data = JSON.parse(readFileSync(join(newFilesDir, fname), 'utf-8'));
            if (data.path === filePath) { rmSync(join(newFilesDir, fname)); break; }
          } catch { /**/ }
        }
      }
      entry = { ...entry, untrackedFiles: entry.untrackedFiles.filter(f => f !== filePath) };
    }

    writeFileSync(join(shelfDir, 'metadata.json'), JSON.stringify(entry, null, 2));
    logger.appendLine(`[Shelf] Removed "${filePath}" from shelf "${entry.name}"`);
    return entry;
  }

  /** Renames a file inside a shelf (changes the path it will be applied to). */
  static renameFile(entry: ShelfEntry, oldPath: string, newPath: string, wsPath: string): ShelfEntry {
    const shelfDir = join(wsPath, SHELVES_DIR, entry.id);

    if (entry.trackedFiles.includes(oldPath)) {
      // Update paths in the patch file
      const patchPath = join(shelfDir, 'changes.patch');
      if (existsSync(patchPath)) {
        let patch = readFileSync(patchPath, 'utf-8');
        const oldNorm = oldPath.replace(/\\/g, '/');
        const newNorm = newPath.replace(/\\/g, '/');
        patch = patch
          .replace(new RegExp(`a/${oldNorm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'g'), `a/${newNorm}`)
          .replace(new RegExp(`b/${oldNorm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'g'), `b/${newNorm}`);
        writeFileSync(patchPath, patch);
      }
      entry = { ...entry, trackedFiles: entry.trackedFiles.map(f => f === oldPath ? newPath : f) };
    } else if (entry.untrackedFiles.includes(oldPath)) {
      // Update path in the content JSON
      const newFilesDir = join(shelfDir, 'new_files');
      if (existsSync(newFilesDir)) {
        for (const fname of readdirSync(newFilesDir)) {
          const fp = join(newFilesDir, fname);
          try {
            const data = JSON.parse(readFileSync(fp, 'utf-8'));
            if (data.path === oldPath) {
              data.path = newPath;
              writeFileSync(fp, JSON.stringify(data));
              break;
            }
          } catch { /**/ }
        }
      }
      entry = { ...entry, untrackedFiles: entry.untrackedFiles.map(f => f === oldPath ? newPath : f) };
    } else {
      return entry;
    }

    writeFileSync(join(shelfDir, 'metadata.json'), JSON.stringify(entry, null, 2));
    logger.appendLine(`[Shelf] Renamed "${oldPath}" → "${newPath}" in shelf "${entry.name}"`);
    return entry;
  }

  /** Renames a shelf. */
  static rename(entry: ShelfEntry, newName: string, wsPath: string): ShelfEntry {
    const shelfDir = join(wsPath, SHELVES_DIR, entry.id);
    entry = { ...entry, name: newName };
    writeFileSync(join(shelfDir, 'metadata.json'), JSON.stringify(entry, null, 2));
    logger.appendLine(`[Shelf] Renamed to "${newName}"`);
    return entry;
  }

  /** Permanently deletes a shelf from disk. */
  static delete(entry: ShelfEntry, wsPath: string): void {
    const shelfDir = join(wsPath, SHELVES_DIR, entry.id);
    if (existsSync(shelfDir)) { rmSync(shelfDir, { recursive: true, force: true }); }
    logger.appendLine(`[Shelf] Deleted "${entry.name}"`);
  }

  private static restoreUntrackedFiles(shelfDir: string, wsPath: string): void {
    const dir = join(shelfDir, 'new_files');
    if (!existsSync(dir)) { return; }
    for (const fname of readdirSync(dir)) {
      try {
        const { path, content } = JSON.parse(readFileSync(join(dir, fname), 'utf-8'));
        const full = join(wsPath, path);
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, content);
      } catch (err) {
        logger.appendLine(`[WARN] Restore file: ${(err as Error).message}`);
      }
    }
  }
}
