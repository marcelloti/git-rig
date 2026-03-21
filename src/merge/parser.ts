// ─── Conflict marker parser ───────────────────────────────────────────────────
// Supports standard 2-way (<<<<<<< / ======= / >>>>>>>) and
// diff3 3-way (<<<<<<< / ||||||| / ======= / >>>>>>>) markers.

export interface ConflictHunk {
  index:       number;
  oursLabel:   string;
  theirsLabel: string;
  ours:        string[];
  base?:       string[];   // only present with diff3 style
  theirs:      string[];
  /** line index (0-based) in the original file where <<<<<<< appears */
  startLine:   number;
  /** line index (0-based) in the original file where >>>>>>> appears */
  endLine:     number;
}

export type SectionType = 'context' | 'conflict';

export interface ContextSection {
  type:  'context';
  lines: string[];
}

export interface ConflictSection {
  type:  'conflict';
  hunk:  ConflictHunk;
}

export type Section = ContextSection | ConflictSection;

export interface ParseResult {
  hunks:    ConflictHunk[];
  sections: Section[];
}

export function parseConflicts(content: string): ParseResult {
  const rawLines = content.split(/\r?\n/);
  const hunks:    ConflictHunk[] = [];
  const sections: Section[]      = [];

  type State = 'context' | 'ours' | 'base' | 'theirs';

  let state:        State   = 'context';
  let contextBuf:   string[] = [];
  let oursLines:    string[] = [];
  let baseLines:    string[] = [];
  let theirsLines:  string[] = [];
  let oursLabel     = '';
  let startLine     = 0;
  let hunkIdx       = 0;

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];

    if (state === 'context' && /^<{7} /.test(line)) {
      if (contextBuf.length) {
        sections.push({ type: 'context', lines: [...contextBuf] });
        contextBuf = [];
      }
      oursLabel   = line.slice(8).trim();
      startLine   = i;
      oursLines   = [];
      baseLines   = [];
      theirsLines = [];
      state       = 'ours';

    } else if (state === 'ours' && /^\|{7} /.test(line)) {
      state = 'base';

    } else if ((state === 'ours' || state === 'base') && line === '=======') {
      state = 'theirs';

    } else if (state === 'theirs' && /^>{7} /.test(line)) {
      const hunk: ConflictHunk = {
        index:       hunkIdx++,
        oursLabel,
        theirsLabel: line.slice(8).trim(),
        ours:        oursLines,
        theirs:      theirsLines,
        startLine,
        endLine:     i,
      };
      if (baseLines.length) { hunk.base = baseLines; }
      hunks.push(hunk);
      sections.push({ type: 'conflict', hunk });
      state = 'context';

    } else if (state === 'ours')   { oursLines.push(line); }
    else if (state === 'base')     { baseLines.push(line); }
    else if (state === 'theirs')   { theirsLines.push(line); }
    else                           { contextBuf.push(line); }
  }

  if (contextBuf.length) {
    sections.push({ type: 'context', lines: contextBuf });
  }

  return { hunks, sections };
}
