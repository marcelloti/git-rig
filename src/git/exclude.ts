import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join } from 'path';
import { NEWLINE_RE } from '../shared/constants';

function excludePath(gitDir: string): string {
  return join(gitDir, 'info', 'exclude');
}

function readLines(filePath: string): string[] {
  try { return readFileSync(filePath, 'utf-8').split(NEWLINE_RE); }
  catch { return []; }
}

/** Normalize to forward slashes so patterns work on Windows. */
function norm(p: string): string { return p.replace(/\\/g, '/'); }

/** Append a path to `.git/info/exclude` so git ignores the untracked file. */
export function addToExclude(gitDir: string, filePath: string): void {
  const entry = norm(filePath);
  const fp = excludePath(gitDir);
  const lines = readLines(fp);
  if (lines.includes(entry)) { return; }
  mkdirSync(join(gitDir, 'info'), { recursive: true });
  writeFileSync(fp, [...lines.filter(Boolean), entry, ''].join('\n'));
}

/** Remove a path from `.git/info/exclude` so git sees the untracked file again. */
export function removeFromExclude(gitDir: string, filePath: string): void {
  const entry = norm(filePath);
  const fp = excludePath(gitDir);
  const lines = readLines(fp);
  if (!lines.includes(entry)) { return; }
  writeFileSync(fp, lines.filter(l => l !== entry).join('\n'));
}
