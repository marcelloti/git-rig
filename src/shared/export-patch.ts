import * as vscode from 'vscode';

/** Ask the user to save a patch to file or copy to clipboard. */
export async function exportPatch(patchContent: string, defaultName: string): Promise<void> {
  if (!patchContent.trim()) {
    vscode.window.showInformationMessage('No changes to export.');
    return;
  }

  const choice = await vscode.window.showQuickPick(
    ['Save to file', 'Copy to clipboard'],
    { title: 'Export Patch' }
  );
  if (!choice) { return; }

  if (choice === 'Copy to clipboard') {
    await vscode.env.clipboard.writeText(patchContent);
    vscode.window.showInformationMessage('Patch copied to clipboard.');
    return;
  }

  const uri = await vscode.window.showSaveDialog({
    defaultUri: vscode.Uri.file(`${defaultName}.patch`),
    filters: { 'Patch files': ['patch', 'diff'], 'All files': ['*'] },
  });
  if (!uri) { return; }

  await vscode.workspace.fs.writeFile(uri, Buffer.from(patchContent, 'utf-8'));
  vscode.window.showInformationMessage(`Patch saved to ${uri.fsPath}`);
}

/** Generate a unified diff for a new file (not in HEAD). */
export function newFileDiff(filePath: string, content: string): string {
  const lines = content.split('\n');
  const normalized = filePath.replace(/\\/g, '/');
  const header = [
    `diff --git a/${normalized} b/${normalized}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${normalized}`,
    `@@ -0,0 +1,${lines.length} @@`,
  ];
  return header.join('\n') + '\n' + lines.map(l => `+${l}`).join('\n') + '\n';
}
