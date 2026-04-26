import * as vscode from 'vscode';
import { WorkspaceAdapter } from './workspace';
import { GitManager } from './git/manager';
import { ChangelistView } from './ui/changelist/view';
import { ShelfView } from './ui/shelf/view';
import { registerChangelistCommands } from './commands/changelist';
import { registerShelfCommands } from './commands/shelf';
import { registerMergeCommands }  from './commands/merge';
import { BranchView }             from './ui/branch/view';
import { registerBranchCommands } from './commands/branch';
import { ShelfDiffProvider, SHELF_SCHEME } from './ui/shelf/diff';
import { existsSync, writeFileSync, readFileSync } from 'fs';
import { join } from 'path';
import { store } from './shared/store';
import { logger } from './shared/logger';
import { EXTENSION_ID, VIEW_CHANGELISTS_ID } from './shared/constants';
import { RepoConfig } from './shared/types';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  logger.appendLine(`"${EXTENSION_ID}" activated`);

  // Register virtual document provider for shelf diffs
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(SHELF_SCHEME, new ShelfDiffProvider())
  );

  // Shared repos array — populated by discoverRepos(), consumed by views via reference.
  const repos: RepoConfig[] = [];

  // Register all views/commands early so VSCode never sees "command not found",
  // even when there is no trusted workspace or no git repos yet.
  const branchView = new BranchView(context, repos);
  registerBranchCommands({ view: branchView, context });

  const changelistView = new ChangelistView(context, { id: VIEW_CHANGELISTS_ID, repos });
  registerChangelistCommands({ view: changelistView, context });

  const shelfView = new ShelfView(context, repos, changelistView);
  registerShelfCommands({ view: shelfView, changelistView, context });

  const merge = registerMergeCommands({
    context,
    // Pass getters so the commands always see the current repos (populated later by discoverRepos)
    getWsRoots: () => repos.map(r => r.workspaceRootUri.fsPath),
    getGitDirs: () => repos.map(r => r.gitRootPath),
  });

  // ── Repo discovery ───────────────────────────────────────────────────────────

  async function discoverRepos(): Promise<void> {
    if (!WorkspaceAdapter.hasWorkspace || !WorkspaceAdapter.isTrusted) {
      logger.appendLine('No trusted workspace found — skipping repo discovery.');
      return;
    }

    // Clear previous entries (keeps the same array reference)
    repos.length = 0;
    store.isGitRepoFound = false;

    for (const folder of WorkspaceAdapter.folders ?? []) {
      const toplevel = GitManager.getRootPath(folder.uri.fsPath);
      if (!toplevel) {
        logger.appendLine(`Folder "${folder.name}" (${folder.uri.fsPath}) — not a git repo`);
        continue;
      }

      const gitRootPath = GitManager.getGitDir(toplevel);
      if (repos.some(r => r.gitRootPath === gitRootPath)) { continue; }

      repos.push({ name: folder.name, gitRootPath, workspaceRootUri: folder.uri });
      logger.appendLine(`Git repo: "${folder.name}" → ${toplevel}`);
    }

    if (!repos.length) {
      logger.appendLine('No git repositories found.');
      return;
    }

    store.isGitRepoFound = true;
    logger.appendLine(`Repos: ${repos.map(r => r.name).join(', ')}`);

    changelistView.updateRepos(context);
    branchView.refresh();
    merge.setupWatchers();
    await changelistView.initConfigFile();
    await changelistView.scheduleRefresh(true);
    registerMcpServer(context, repos);
  }

  // Run discovery now
  await discoverRepos();

  // Re-discover when workspace folders change (e.g. user opens a folder later)
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(async () => {
      logger.appendLine('Workspace folders changed — re-discovering repos…');
      await discoverRepos();
    })
  );

  // Re-discover when workspace trust is granted (extension may have exited early before)
  context.subscriptions.push(
    vscode.workspace.onDidGrantWorkspaceTrust(async () => {
      logger.appendLine('Workspace trust granted — re-discovering repos…');
      await discoverRepos();
    })
  );

  // Re-discover when a .git directory appears (e.g. user ran `git init` or copied a project)
  if (WorkspaceAdapter.hasWorkspace) {
    const gitWatcher = vscode.workspace.createFileSystemWatcher('**/.git/HEAD');
    gitWatcher.onDidCreate(async () => {
      logger.appendLine('.git/HEAD detected — re-discovering repos…');
      await discoverRepos();
    });
    context.subscriptions.push(gitWatcher);
  }

  // Manual refresh command — also re-discovers repos
  context.subscriptions.push(
    vscode.commands.registerCommand(`${EXTENSION_ID}.refresh`, async () => {
      logger.appendLine('Manual refresh — re-discovering repos…');
      await discoverRepos();
    })
  );
}

/** Generate .mcp.json so Claude Code auto-discovers the GitRig MCP server. */
function registerMcpServer(context: vscode.ExtensionContext, repos: RepoConfig[]): void {
  const wsPath = repos[0]?.workspaceRootUri.fsPath;
  if (!wsPath) { return; }

  const serverScript = join(context.extensionPath, 'out', 'mcp', 'server.js');
  if (!existsSync(serverScript)) {
    logger.appendLine('[MCP] Server script not found — skipping .mcp.json generation');
    return;
  }

  const mcpConfigPath = join(wsPath, '.mcp.json');
  const mcpConfig = {
    mcpServers: {
      gitrig: {
        command: 'node',
        args: [serverScript],
        env: { GITRIG_WORKSPACE: wsPath },
      },
    },
  };

  // Only write if missing or outdated (different server path)
  try {
    if (existsSync(mcpConfigPath)) {
      const existing = JSON.parse(readFileSync(mcpConfigPath, 'utf-8'));
      if (existing?.mcpServers?.gitrig?.args?.[0] === serverScript) { return; }
      // Merge with existing config (preserve other MCP servers)
      existing.mcpServers = { ...existing.mcpServers, ...mcpConfig.mcpServers };
      writeFileSync(mcpConfigPath, JSON.stringify(existing, null, 2) + '\n');
    } else {
      writeFileSync(mcpConfigPath, JSON.stringify(mcpConfig, null, 2) + '\n');
    }
    logger.appendLine(`[MCP] Generated ${mcpConfigPath}`);
  } catch (err) {
    logger.appendLine(`[MCP] Failed to write .mcp.json: ${(err as Error).message}`);
  }

  // Ensure .mcp.json is gitignored
  const gitignorePath = join(wsPath, '.gitignore');
  try {
    const content = existsSync(gitignorePath) ? readFileSync(gitignorePath, 'utf-8') : '';
    if (!content.split('\n').some(l => l.trim() === '.mcp.json')) {
      const sep = content && !content.endsWith('\n') ? '\n' : '';
      writeFileSync(gitignorePath, content + sep + '.mcp.json\n');
    }
  } catch { /**/ }
}

export function deactivate(): void {}
