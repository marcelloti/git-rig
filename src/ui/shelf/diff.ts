import * as vscode from 'vscode';
import { execSync } from 'child_process';
import { readFileSync, existsSync, readdirSync } from 'fs';
import { join } from 'path';
import { SHELVES_DIR } from '../../storage/shelf-storage';
import { ShelfEntry } from '../../shared/types';
import { logger } from '../../shared/logger';

export const SHELF_SCHEME = 'gitrig-shelf';

// ── Content provider ────────────────────────────────────────────────────────

export class ShelfDiffProvider implements vscode.TextDocumentContentProvider {
  provideTextDocumentContent(uri: vscode.Uri): string {
    const params = new URLSearchParams(uri.query);
    const shelfId = params.get('id') ?? '';
    const wsPath  = params.get('ws') ?? '';
    const side    = params.get('side') ?? '';
    const filePath = uri.path.startsWith('/') ? uri.path.slice(1) : uri.path;

    const entry = loadShelfEntry(wsPath, shelfId);
    if (!entry) { return ''; }

    if (side === 'original') {
      return getOriginalContent(entry, filePath, wsPath);
    }
    return getShelvedContent(entry, filePath, wsPath);
  }
}

// ── Open diff ────────────────────────────────────────────────────────────────

export function openShelfDiff(entry: ShelfEntry, filePath: string, wsPath: string): void {
  const q = encodeURIComponent;
  const base = `${SHELF_SCHEME}:/${filePath}`;
  const query = `id=${q(entry.id)}&ws=${q(wsPath)}`;

  const originalUri = vscode.Uri.parse(`${base}?${query}&side=original`);
  const shelvedUri  = vscode.Uri.parse(`${base}?${query}&side=shelved`);
  const title       = `${filePath} (shelf: ${entry.name})`;

  vscode.commands.executeCommand('vscode.diff', originalUri, shelvedUri, title);
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function loadShelfEntry(wsPath: string, shelfId: string): ShelfEntry | null {
  const metaPath = join(wsPath, SHELVES_DIR, shelfId, 'metadata.json');
  if (!existsSync(metaPath)) { return null; }
  try { return JSON.parse(readFileSync(metaPath, 'utf-8')); }
  catch { return null; }
}

function getOriginalContent(entry: ShelfEntry, filePath: string, wsPath: string): string {
  if (entry.untrackedFiles.includes(filePath)) { return ''; }
  try {
    const escaped = filePath.replace(/\\/g, '/');
    return execSync(`git show "HEAD:${escaped}"`, { cwd: wsPath, encoding: 'utf-8' });
  } catch {
    return '';
  }
}

function getShelvedContent(entry: ShelfEntry, filePath: string, wsPath: string): string {
  // Untracked files: read stored content from new_files/
  if (entry.untrackedFiles.includes(filePath)) {
    const dir = join(wsPath, SHELVES_DIR, entry.id, 'new_files');
    if (!existsSync(dir)) { return ''; }
    for (const fname of readdirSync(dir)) {
      try {
        const data = JSON.parse(readFileSync(join(dir, fname), 'utf-8'));
        if (data.path === filePath) { return data.content; }
      } catch { /**/ }
    }
    return '';
  }

  // Tracked files: reconstruct by applying the diff to HEAD content
  const original = getOriginalContent(entry, filePath, wsPath);
  const patchPath = join(wsPath, SHELVES_DIR, entry.id, 'changes.patch');
  if (!existsSync(patchPath)) { return original; }

  const combinedPatch = readFileSync(patchPath, 'utf-8');
  const fileDiff = extractFileDiff(combinedPatch, filePath);
  if (!fileDiff) { return original; }

  try {
    return applyUnifiedDiff(original, fileDiff);
  } catch (err) {
    logger.appendLine(`[ShelfDiff] Failed to reconstruct "${filePath}": ${(err as Error).message}`);
    return original;
  }
}

/** Extract a single file's diff section from a combined patch. */
function extractFileDiff(patch: string, filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const sections = patch.split(/(?=^diff --git )/m);
  for (const section of sections) {
    if (section.includes(`a/${normalized}`) && section.includes(`b/${normalized}`)) {
      return section;
    }
  }
  return '';
}

/** Apply a unified diff to the original content and return the result. */
function applyUnifiedDiff(original: string, diff: string): string {
  const origLines = original.split('\n');
  const result: string[] = [];
  const diffLines = diff.split('\n');
  const hunkRe = /^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@/;

  let origIdx = 0;
  let i = 0;

  // Skip to first hunk
  while (i < diffLines.length && !hunkRe.test(diffLines[i])) { i++; }

  while (i < diffLines.length) {
    const match = hunkRe.exec(diffLines[i]);
    if (!match) { i++; continue; }

    const hunkStart = parseInt(match[1], 10) - 1; // 0-based

    // Copy unchanged lines before this hunk
    while (origIdx < hunkStart) {
      result.push(origLines[origIdx++]);
    }

    i++; // skip @@ line

    // Process hunk lines
    while (i < diffLines.length && !hunkRe.test(diffLines[i]) && !diffLines[i].startsWith('diff --git')) {
      const line = diffLines[i];
      if (line.startsWith('+')) {
        result.push(line.slice(1));
      } else if (line.startsWith('-')) {
        origIdx++;
      } else if (line.startsWith(' ')) {
        result.push(origLines[origIdx++]);
      }
      // '\\ No newline at end of file' — skip
      i++;
    }
  }

  // Copy remaining original lines
  while (origIdx < origLines.length) {
    result.push(origLines[origIdx++]);
  }

  return result.join('\n');
}
