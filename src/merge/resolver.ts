// ─── Resolution engine ────────────────────────────────────────────────────────

export type ResolutionType =
  | 'ours'
  | 'theirs'
  | 'both-ours-first'
  | 'both-theirs-first'
  | 'manual';

export interface HunkResolution {
  hunkIndex: number;
  type:      ResolutionType;
  /** used only when type === 'manual' */
  content?:  string;
}

/**
 * Rebuilds the file content applying the given resolutions.
 * Hunks with no resolution are left as-is (conflict markers preserved).
 */
export function applyResolutions(
  original:    string,
  resolutions: HunkResolution[],
): string {
  const lines  = original.split(/\r?\n/);
  const result: string[] = [];

  type State = 'context' | 'ours' | 'base' | 'theirs';
  let state:       State    = 'context';
  let hunkIndex              = 0;
  let oursLines:   string[] = [];
  let baseLines:   string[] = [];
  let theirsLines: string[] = [];
  let markerStart            = '';

  for (const line of lines) {
    if (state === 'context' && /^<{7} /.test(line)) {
      state       = 'ours';
      oursLines   = [];
      baseLines   = [];
      theirsLines = [];
      markerStart = line;

    } else if (state === 'ours' && /^\|{7} /.test(line)) {
      state = 'base';

    } else if ((state === 'ours' || state === 'base') && line === '=======') {
      state = 'theirs';

    } else if (state === 'theirs' && /^>{7} /.test(line)) {
      const res = resolutions.find(r => r.hunkIndex === hunkIndex);

      if (!res) {
        // unresolved — keep original markers
        result.push(markerStart, ...oursLines, '=======', ...theirsLines, line);
      } else {
        switch (res.type) {
          case 'ours':              result.push(...oursLines);                       break;
          case 'theirs':            result.push(...theirsLines);                     break;
          case 'both-ours-first':   result.push(...oursLines, ...theirsLines);       break;
          case 'both-theirs-first': result.push(...theirsLines, ...oursLines);       break;
          case 'manual':            result.push(...(res.content ?? '').split('\n')); break;
        }
      }

      hunkIndex++;
      state = 'context';

    } else if (state === 'ours')   { oursLines.push(line); }
    else if (state === 'base')     { baseLines.push(line); }
    else if (state === 'theirs')   { theirsLines.push(line); }
    else                           { result.push(line); }
  }

  return result.join('\n');
}

/** Returns true when there are no remaining conflict markers */
export function isFullyResolved(content: string): boolean {
  return !/^<{7} /m.test(content);
}
