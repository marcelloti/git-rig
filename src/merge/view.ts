import * as vscode from 'vscode';
import * as fs     from 'fs';
import * as path   from 'path';
import { parseConflicts, Section, ConflictHunk } from './parser';
import { applyResolutions, HunkResolution }       from './resolver';
import { run }                                    from '../git/runner';

interface MergeState {
  filePath:   string;
  wsRoot:     string;
  content:    string;
  totalHunks: number;
}

export class MergeView {
  private panel: vscode.WebviewPanel | undefined;
  private state: MergeState | undefined;

  constructor(private readonly context: vscode.ExtensionContext) {}

  async open(fileUri: vscode.Uri): Promise<void> {
    const filePath = fileUri.fsPath;
    const content  = fs.readFileSync(filePath, 'utf8');
    const { hunks, sections } = parseConflicts(content);

    if (!hunks.length) {
      vscode.window.showInformationMessage('No conflicts found in this file.');
      return;
    }

    const wsRoot = vscode.workspace.getWorkspaceFolder(fileUri)?.uri.fsPath
                ?? path.dirname(filePath);
    this.state = { filePath, wsRoot, content, totalHunks: hunks.length };

    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.One);
    } else {
      this.panel = vscode.window.createWebviewPanel(
        'gitrig.mergeEditor',
        `Merging: ${path.basename(filePath)}`,
        vscode.ViewColumn.One,
        { enableScripts: true, retainContextWhenHidden: true },
      );
      this.panel.onDidDispose(() => { this.panel = undefined; this.state = undefined; });
      this.panel.webview.onDidReceiveMessage(msg => this.handleMessage(msg));
    }

    this.panel.title = `Merging: ${path.basename(filePath)}`;
    this.panel.webview.html = buildHtml(sections, hunks, path.basename(filePath), wsRoot);
  }

  private async handleMessage(msg: any): Promise<void> {
    if (!this.state) { return; }

    if (msg.type === 'save') {
      const resolved = applyResolutions(this.state.content, msg.resolutions as HunkResolution[]);
      fs.writeFileSync(this.state.filePath, resolved, 'utf8');

      const remaining = msg.remaining as number;
      if (remaining === 0) {
        await vscode.commands.executeCommand(
          'gitrig.merge.markResolved',
          vscode.Uri.file(this.state.filePath)
        );
        this.panel?.dispose();
      } else {
        vscode.window.showWarningMessage(`Saved with ${remaining} unresolved conflict(s) remaining.`);
      }
    }

    if (msg.type === 'abort') {
      const choice = await vscode.window.showWarningMessage(
        'Abort the merge? All changes in this file will be reverted.',
        { modal: true },
        'Abort Merge',
      );
      if (choice === 'Abort Merge') {
        try {
          await run('git merge --abort', { cwd: this.state.wsRoot });
          this.panel?.dispose();
        } catch (err) {
          vscode.window.showErrorMessage(`Could not abort merge: ${(err as Error).message}`);
        }
      }
    }
  }
}

// ─── HTML builder ─────────────────────────────────────────────────────────────

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function buildHtml(sections: Section[], hunks: ConflictHunk[], fileName: string, wsRoot: string): string {
  const oursLabel   = hunks[0]?.oursLabel   || 'LOCAL';
  const theirsLabel = hunks[0]?.theirsLabel || 'INCOMING';
  const hunkData = hunks.map(h => ({ index: h.index, ours: h.ours, theirs: h.theirs }));

  // Build grid cells — 5-column layout: [ours | gutter-L | result | gutter-R | theirs]
  // For conflicts, the result cell spans M rows (CSS grid-row:span N).
  // Auto-placement correctly skips col-3 for rows 2..M because it's occupied.
  let cells = '';

  let lnL = 1; // running line number for the ours (left) side
  let lnR = 1; // running line number for the theirs (right) side

  for (const sec of sections) {
    if (sec.type === 'context') {
      for (const line of sec.lines) {
        const e = esc(line);
        const n = lnL; // same logical line on both sides for context
        cells += `\
<div class="cell ctx"><span class="ln">${n}</span><span class="lc">${e}</span></div>\
<div class="gutter"></div>\
<div class="cell ctx"><span class="ln">${n}</span><span class="lc">${e}</span></div>\
<div class="gutter"></div>\
<div class="cell ctx"><span class="lc">${e}</span></div>`;
        lnL++; lnR++;
      }
    } else {
      const h  = sec.hunk;
      const hi = h.index;
      const M  = Math.max(h.ours.length, h.theirs.length, 1);

      // ── Conflict header row ────────────────────────────────────────────────
      cells += `
<div class="cell hdr hdr-ours"><span class="blabel">${esc(h.oursLabel || 'Local')}</span></div>
<div class="gutter g-hdr"><button class="aab" onclick="acceptAll(${hi},'ours')" title="Accept all from Local">»</button></div>
<div class="cell hdr hdr-res"><span class="badge unres" id="badge-${hi}">Unresolved</span><button class="clr" onclick="clearHunk(${hi})" title="Clear result">✕</button></div>
<div class="gutter g-hdr"><button class="aab" onclick="acceptAll(${hi},'theirs')" title="Accept all from Incoming">«</button></div>
<div class="cell hdr hdr-theirs"><span class="blabel">${esc(h.theirsLabel || 'Incoming')}</span></div>`;

      // ── Per-line rows ──────────────────────────────────────────────────────
      for (let i = 0; i < M; i++) {
        const ol = h.ours[i];
        const tl = h.theirs[i];

        // Ours cell
        if (ol !== undefined) {
          cells += `<div class="cell c-ours"><span class="ln">${lnL + i}</span><span class="lc">${esc(ol)}</span><button class="arr arr-r" onclick="addLine(${hi},'ours',${i})" title="Accept this line">›</button></div>`;
        } else {
          cells += `<div class="cell c-ours pad"></div>`;
        }

        // Gutter-L (visual separator only)
        cells += `<div class="gutter"></div>`;

        // Result cell — only emitted on first row, spans all M rows
        if (i === 0) {
          cells += `<div class="cell c-res res-block" id="result-${hi}" style="grid-row:span ${M}"><textarea class="res-ta" id="ta-${hi}" placeholder="Edit result here…" oninput="onTaInput(${hi})"></textarea></div>`;
        }

        // Gutter-R (visual separator only)
        cells += `<div class="gutter"></div>`;

        // Theirs cell
        if (tl !== undefined) {
          cells += `<div class="cell c-theirs"><span class="ln">${lnR + i}</span><button class="arr arr-l" onclick="addLine(${hi},'theirs',${i})" title="Accept this line">‹</button><span class="lc">${esc(tl)}</span></div>`;
        } else {
          cells += `<div class="cell c-theirs pad"></div>`;
        }
      }

      lnL += h.ours.length;
      lnR += h.theirs.length;
    }
  }

  return /* html */`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{
  background:var(--vscode-editor-background);
  color:var(--vscode-editor-foreground);
  font-family:var(--vscode-editor-font-family,monospace);
  font-size:var(--vscode-editor-font-size,13px);
  display:flex;flex-direction:column;height:100vh;overflow:hidden;
}

/* ── Toolbar ── */
.toolbar{
  display:flex;align-items:center;gap:6px;padding:5px 10px;
  background:var(--vscode-titleBar-activeBackground);
  border-bottom:1px solid var(--vscode-panel-border);
  flex-shrink:0;
}
.fname{font-weight:600;flex:1;font-size:13px}
.counter{font-size:12px;color:var(--vscode-descriptionForeground)}
.counter.warn{color:var(--vscode-errorForeground)}
.nav{
  background:none;border:1px solid var(--vscode-panel-border);
  color:inherit;cursor:pointer;border-radius:3px;
  padding:1px 6px;font-size:13px;line-height:1.4;opacity:.75;
}
.nav:hover{opacity:1;background:var(--vscode-toolbar-hoverBackground)}
.btn-abort{
  background:none;border:1px solid var(--vscode-inputValidation-errorBorder,#f44);
  color:var(--vscode-inputValidation-errorBorder,#f44);
  cursor:pointer;border-radius:3px;padding:1px 8px;font-size:11px;opacity:.75;
}
.btn-abort:hover{opacity:1;background:rgba(244,68,68,.1)}

/* ── Panel headers (fixed) ── */
.pane-headers{
  display:grid;grid-template-columns:1fr 22px 1fr 22px 1fr;
  background:var(--vscode-sideBarSectionHeader-background);
  border-bottom:1px solid var(--vscode-panel-border);
  flex-shrink:0;
}
.ph{
  padding:4px 8px;font-size:11px;font-weight:700;
  text-transform:uppercase;letter-spacing:.6px;
  border-right:1px solid var(--vscode-panel-border);
}
.ph-ours  {color:#4fc1ff}
.ph-res   {color:#b5cea8;text-align:center}
.ph-theirs{color:#ce9178;text-align:right}
.ph-sub   {font-weight:400;opacity:.6;text-transform:none;letter-spacing:0;font-size:10px}
.phg{border-right:2px solid var(--vscode-panel-border)}

/* ── Scroll area ── */
.scroll{flex:1;overflow:auto;position:relative}

/* ── Main 5-column grid ── */
.grid{
  display:grid;
  grid-template-columns:1fr 22px 1fr 22px 1fr;
  grid-auto-rows:21px;
  min-height:100%;
}

/* ── Generic cell ── */
.cell{
  padding:0 6px;
  white-space:pre;overflow:hidden;
  display:flex;align-items:center;
  border-right:1px solid color-mix(in srgb,var(--vscode-panel-border) 35%,transparent);
  font-size:inherit;
  position:relative;
}
.cell .lc{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
.ln{
  min-width:34px;text-align:right;padding-right:6px;margin-right:4px;
  color:var(--vscode-editorLineNumber-foreground);
  font-size:11px;flex-shrink:0;user-select:none;
  border-right:1px solid color-mix(in srgb,var(--vscode-panel-border) 50%,transparent);
}

/* ── Context cells ── */
.ctx{background:transparent}

/* ── Gutter cells ── */
.gutter{
  border-right:2px solid var(--vscode-panel-border);
  display:flex;flex-direction:column;align-items:center;justify-content:center;
  padding:0;
}
/* gutter inside conflict header */
.g-hdr{background:var(--vscode-sideBarSectionHeader-background);border-top:1px solid var(--vscode-panel-border);border-bottom:1px solid var(--vscode-panel-border)}

/* ── Accept-all buttons (in gutter header) ── */
.aab{
  width:20px;height:20px;border:none;cursor:pointer;
  background:var(--vscode-button-background);
  color:var(--vscode-button-foreground);
  border-radius:2px;font-size:12px;font-weight:700;
  display:flex;align-items:center;justify-content:center;
  opacity:.8;
}
.aab:hover{opacity:1;background:var(--vscode-button-hoverBackground)}

/* ── Conflict header cells ── */
.hdr{
  grid-row:span 1;
  padding:2px 8px;font-size:11px;font-style:italic;
  border-top:2px solid var(--vscode-panel-border);
  border-bottom:1px solid var(--vscode-panel-border);
  overflow:visible;z-index:1;
}
.hdr-ours  {background:rgba(0,100,220,.12);color:#4fc1ff}
.hdr-res   {background:rgba(80,160,80,.08);justify-content:space-between;align-items:center;gap:4px}
.hdr-theirs{background:rgba(220,100,0,.12);color:#ce9178;justify-content:flex-end}
.blabel{font-size:11px}

/* ── Badge ── */
.badge{
  font-size:10px;padding:1px 6px;border-radius:10px;
  font-weight:700;text-transform:uppercase;letter-spacing:.3px;flex-shrink:0;
}
.badge.unres{background:rgba(255,200,0,.2);color:#daa520}
.badge.res  {background:rgba(80,180,80,.2);color:#6dbf67}

/* Clear button */
.clr{
  background:none;border:none;cursor:pointer;
  color:var(--vscode-descriptionForeground);font-size:10px;
  padding:0 2px;border-radius:2px;opacity:.5;
}
.clr:hover{opacity:1;color:var(--vscode-errorForeground)}

/* ── Conflict ours / theirs cells ── */
.c-ours  {background:rgba(0,100,220,.10)}
.c-theirs{background:rgba(220,100,0,.10)}
.c-ours.pad,.c-theirs.pad{background:rgba(0,0,0,.06)}

/* ── Per-line accept arrows ── */
.arr{
  display:none;position:absolute;
  background:var(--vscode-button-background);
  color:var(--vscode-button-foreground);
  border:none;border-radius:2px;cursor:pointer;
  font-size:14px;font-weight:700;
  width:18px;height:18px;
  align-items:center;justify-content:center;
  top:1px;z-index:5;
}
.arr-r{right:1px}
.arr-l{left:1px}
.c-ours:hover   .arr,
.c-theirs:hover .arr{display:flex}

/* ── Result block ── */
.c-res{background:rgba(80,160,80,.07)}
.res-block{flex-direction:column;align-items:stretch;padding:0;overflow:hidden;position:relative}

/* Editable textarea */
.res-ta{
  width:100%;height:100%;
  background:transparent;
  color:inherit;
  font-family:inherit;
  font-size:inherit;
  line-height:21px;
  border:none;outline:none;resize:none;
  padding:0 6px;
  overflow-y:auto;
  white-space:pre;
}
.res-ta::placeholder{
  color:var(--vscode-descriptionForeground);
  font-style:italic;font-size:11px;
}

/* ── Footer ── */
.footer{
  display:flex;align-items:center;gap:8px;padding:6px 10px;
  background:var(--vscode-statusBar-background);
  color:var(--vscode-statusBar-foreground);
  border-top:1px solid var(--vscode-panel-border);
  flex-shrink:0;
}
.spacer{flex:1}
.btn{
  padding:3px 12px;font-size:12px;border:none;border-radius:3px;cursor:pointer;
  background:var(--vscode-button-secondaryBackground);
  color:var(--vscode-button-secondaryForeground);
}
.btn:hover{background:var(--vscode-button-secondaryHoverBackground)}
.btn-save{
  background:var(--vscode-button-background);
  color:var(--vscode-button-foreground);
  padding:3px 20px;font-size:13px;
}
.btn-save:hover{background:var(--vscode-button-hoverBackground)}

/* ── Active hunk highlight ── */
.hdr.active-hunk{outline:2px solid var(--vscode-focusBorder);outline-offset:-2px}
</style>
</head>
<body>

<div class="toolbar">
  <button class="nav" onclick="navigate(-1)" title="Previous conflict">↑</button>
  <button class="nav" onclick="navigate(1)"  title="Next conflict">↓</button>
  <span class="fname">${esc(fileName)}</span>
  <span class="counter warn" id="counter">${hunks.length} conflict${hunks.length !== 1 ? 's' : ''} remaining</span>
  <button class="btn-abort" onclick="abortMerge()" title="Abort merge and revert all changes">Abort</button>
</div>

<div class="pane-headers">
  <div class="ph ph-ours">${esc(oursLabel)} <span class="ph-sub">(Local Changes)</span></div>
  <div class="phg"></div>
  <div class="ph ph-res">Result</div>
  <div class="phg"></div>
  <div class="ph ph-theirs"><span class="ph-sub">(Incoming Changes)</span> ${esc(theirsLabel)}</div>
</div>

<div class="scroll">
  <div class="grid">${cells}</div>
</div>

<div class="footer">
  <button class="btn" onclick="acceptAllOurs()"   title="Accept all remaining conflicts using Local">⟵ Accept All Local</button>
  <span class="spacer"></span>
  <button class="btn btn-save" onclick="saveFile()">Save</button>
  <span class="spacer"></span>
  <button class="btn" onclick="acceptAllTheirs()" title="Accept all remaining conflicts using Incoming">Accept All Incoming ⟶</button>
</div>

<script>
const vscode    = acquireVsCodeApi();
const TOTAL     = ${hunks.length};
const HUNK_DATA = ${JSON.stringify(hunkData)};

let currentHunk = 0;

// ── Helpers ───────────────────────────────────────────────────────────────────
function ta(hunkIdx)    { return document.getElementById('ta-'    + hunkIdx); }
function badge(hunkIdx) { return document.getElementById('badge-' + hunkIdx); }

function setResolved(hunkIdx, resolved) {
  const b = badge(hunkIdx);
  b.textContent = resolved ? 'Resolved' : 'Unresolved';
  b.className   = 'badge ' + (resolved ? 'res' : 'unres');
}

// ── Accept single line (appends to textarea) ──────────────────────────────────
function addLine(hunkIdx, side, lineIdx) {
  const el   = ta(hunkIdx);
  const hunk = HUNK_DATA.find(h => h.index === hunkIdx);
  const text = (side === 'ours' ? hunk.ours : hunk.theirs)[lineIdx] ?? '';
  el.value   = el.value ? el.value + '\\n' + text : text;
  onTaInput(hunkIdx);
}

// ── Accept all lines from one side ───────────────────────────────────────────
function acceptAll(hunkIdx, side) {
  const el   = ta(hunkIdx);
  const hunk = HUNK_DATA.find(h => h.index === hunkIdx);
  el.value   = (side === 'ours' ? hunk.ours : hunk.theirs).join('\\n');
  onTaInput(hunkIdx);
}

function clearHunk(hunkIdx) {
  ta(hunkIdx).value = '';
  onTaInput(hunkIdx);
}

// ── Global accept all (only unresolved hunks) ─────────────────────────────────
function acceptAllOurs()   { for (let i=0;i<TOTAL;i++) { if (!ta(i).value.trim()) acceptAll(i,'ours');   } }
function acceptAllTheirs() { for (let i=0;i<TOTAL;i++) { if (!ta(i).value.trim()) acceptAll(i,'theirs'); } }

// ── Textarea input handler ────────────────────────────────────────────────────
function onTaInput(hunkIdx) {
  setResolved(hunkIdx, ta(hunkIdx).value.trim() !== '');
  updateCounter();
}

// ── Counter ───────────────────────────────────────────────────────────────────
function updateCounter() {
  let rem = 0;
  for (let i = 0; i < TOTAL; i++) { if (!ta(i).value.trim()) { rem++; } }
  const t  = rem + ' conflict' + (rem !== 1 ? 's' : '') + ' remaining';
  const el = document.getElementById('counter');
  el.textContent = t;
  el.className   = 'counter' + (rem > 0 ? ' warn' : '');
}

// ── Navigate between hunks ────────────────────────────────────────────────────
function navigate(dir) {
  const hdrs = [...document.querySelectorAll('.hdr-res')];
  if (!hdrs.length) { return; }
  hdrs[currentHunk]?.classList.remove('active-hunk');
  currentHunk = (currentHunk + dir + hdrs.length) % hdrs.length;
  const target = hdrs[currentHunk];
  target.classList.add('active-hunk');
  target.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

// ── Save ──────────────────────────────────────────────────────────────────────
function saveFile() {
  const allRes = [];
  let rem = 0;
  for (let i = 0; i < TOTAL; i++) {
    const val = ta(i).value;
    if (val.trim()) {
      allRes.push({ hunkIndex: i, type: 'manual', content: val });
    } else {
      rem++;
    }
  }
  vscode.postMessage({ type: 'save', resolutions: allRes, remaining: rem });
}

function abortMerge() {
  vscode.postMessage({ type: 'abort' });
}

window.addEventListener('load', () => {
  const first = document.querySelector('.hdr-res');
  if (first) { first.classList.add('active-hunk'); first.scrollIntoView({ block: 'center' }); }
});
</script>
</body>
</html>`;
}
