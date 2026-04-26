import { run } from './runner';

export type BranchKind = 'local' | 'remote';

export interface Branch {
  name:          string;
  kind:          BranchKind;
  isCurrent:     boolean;
  upstream?:     string;
  remoteName?:   string;  // e.g. "origin"
  remoteBranch?: string;  // e.g. "feature-x"
}

// ── List ──────────────────────────────────────────────────────────────────────

export async function listBranches(wsPath: string): Promise<Branch[]> {
  const fmt = '%(HEAD)|%(refname:short)|%(upstream:short)';

  const [localOut, remoteOut] = await Promise.all([
    run(`git branch --format=${JSON.stringify(fmt)}`, { cwd: wsPath }).catch(() => ''),
    run(`git branch -r --format=${JSON.stringify(fmt)}`, { cwd: wsPath }).catch(() => ''),
  ]);

  const local = localOut.trim().split('\n').map(parseLocalLine).filter((b): b is Branch => b !== null);
  const remote = remoteOut.trim().split('\n').map(parseRemoteLine).filter((b): b is Branch => b !== null);

  return [...local, ...remote];
}

function parseLocalLine(line: string): Branch | null {
  const [head, name, upstream] = line.split('|');
  const n = name?.trim();
  if (!n) { return null; }
  return {
    name:      n,
    kind:      'local',
    isCurrent: head.trim() === '*',
    upstream:  upstream?.trim() || undefined,
  };
}

function parseRemoteLine(line: string): Branch | null {
  const [, name] = line.split('|');
  const n = name?.trim();
  if (!n || n.includes('->')) { return null; }
  const slash = n.indexOf('/');
  return {
    name:         n,
    kind:         'remote',
    isCurrent:    false,
    remoteName:   slash >= 0 ? n.slice(0, slash)  : undefined,
    remoteBranch: slash >= 0 ? n.slice(slash + 1) : n,
  };
}

// ── Current branch ────────────────────────────────────────────────────────────

export async function getCurrentBranch(wsPath: string): Promise<string> {
  return (await run('git rev-parse --abbrev-ref HEAD', { cwd: wsPath })).trim();
}

// ── Checkout ──────────────────────────────────────────────────────────────────

export async function checkout(wsPath: string, branchName: string): Promise<void> {
  await run(`git checkout ${JSON.stringify(branchName)}`, { cwd: wsPath });
}

export async function checkoutRemote(wsPath: string, remoteBranch: Branch): Promise<void> {
  const local = remoteBranch.remoteBranch ?? remoteBranch.name;
  await run(
    `git checkout -b ${JSON.stringify(local)} --track ${JSON.stringify(remoteBranch.name)}`,
    { cwd: wsPath }
  );
}

// ── Create ────────────────────────────────────────────────────────────────────

export async function createBranchFrom(wsPath: string, newName: string, fromRef: string): Promise<void> {
  await run(`git checkout -b ${JSON.stringify(newName)} ${JSON.stringify(fromRef)}`, { cwd: wsPath });
}

// ── Integrate ─────────────────────────────────────────────────────────────────

export async function mergeIntoCurrent(wsPath: string, branchName: string): Promise<{ hadConflicts: boolean }> {
  if (await hasPendingMerge(wsPath)) {
    throw new Error('There is an unfinished merge in progress. Commit or abort it before merging another branch.');
  }
  const stashed = await autoStash(wsPath);
  const result  = await runWithConflictCheck(`git merge --no-ff ${JSON.stringify(branchName)}`, wsPath);
  if (stashed && !result.hadConflicts) { await autoUnstash(wsPath); }
  return result;
}

export async function rebaseCurrentOnto(wsPath: string, onto: string): Promise<{ hadConflicts: boolean }> {
  // --autostash: git handles stash/unstash natively for rebase
  return runWithConflictCheck(`git rebase --autostash ${JSON.stringify(onto)}`, wsPath);
}

export async function checkoutAndRebase(
  wsPath: string,
  branchToCheckout: string,
  rebaseOnto: string,
): Promise<{ hadConflicts: boolean }> {
  const stashed = await autoStash(wsPath);
  await run(`git checkout ${JSON.stringify(branchToCheckout)}`, { cwd: wsPath });
  const result  = await runWithConflictCheck(`git rebase --autostash ${JSON.stringify(rebaseOnto)}`, wsPath);
  if (stashed && !result.hadConflicts) { await autoUnstash(wsPath); }
  return result;
}

// ── Rename / Delete ───────────────────────────────────────────────────────────

export async function renameBranch(wsPath: string, oldName: string, newName: string): Promise<void> {
  await run(`git branch -m ${JSON.stringify(oldName)} ${JSON.stringify(newName)}`, { cwd: wsPath });
}

export async function deleteBranch(wsPath: string, branchName: string, force = false): Promise<void> {
  const flag = force ? '-D' : '-d';
  await run(`git branch ${flag} ${JSON.stringify(branchName)}`, { cwd: wsPath });
}

// ── Fetch ─────────────────────────────────────────────────────────────────────

export async function fetchAll(wsPath: string): Promise<void> {
  await run('git fetch --all --prune', { cwd: wsPath });
}

export async function fetchRemoteBranch(wsPath: string, remoteName: string, remoteBranch: string): Promise<void> {
  await run(`git fetch ${JSON.stringify(remoteName)} ${JSON.stringify(remoteBranch)}`, { cwd: wsPath });
}

/**
 * Update a local branch from its remote tracking branch without checking it out.
 * Uses the refspec src:dst syntax: git fetch origin feature:feature
 * Only works for fast-forward updates. Throws if the branch has diverged.
 */
export async function updateLocalBranch(wsPath: string, branch: Branch): Promise<void> {
  let remote       = 'origin';
  let remoteBranch = branch.name;

  if (branch.upstream) {
    const slash = branch.upstream.indexOf('/');
    if (slash >= 0) {
      remote       = branch.upstream.slice(0, slash);
      remoteBranch = branch.upstream.slice(slash + 1);
    }
  }

  await run(
    `git fetch ${JSON.stringify(remote)} ${JSON.stringify(remoteBranch)}:${JSON.stringify(branch.name)}`,
    { cwd: wsPath }
  );
}

// ── Helpers ───────────────────────────────────────────────────────────────────

async function runWithConflictCheck(cmd: string, wsPath: string): Promise<{ hadConflicts: boolean }> {
  try {
    await run(cmd, { cwd: wsPath });
    return { hadConflicts: false };
  } catch (err) {
    const msg = (err as Error).message.toLowerCase();
    // Detect conflicts: git typically says "conflict", "merge failed", "automatic merge failed",
    // "could not apply", or leaves rebase/merge state behind
    if (msg.includes('conflict')
        || msg.includes('automatic merge failed')
        || msg.includes('could not apply')
        || msg.includes('rebase')) {
      return { hadConflicts: true };
    }
    throw err;
  }
}

async function hasPendingMerge(wsPath: string): Promise<boolean> {
  return run('git rev-parse MERGE_HEAD', { cwd: wsPath })
    .then(() => true)
    .catch(() => false);
}

async function isWorkingTreeDirty(wsPath: string): Promise<boolean> {
  const out = await run('git status --porcelain', { cwd: wsPath }).catch(() => '');
  return out.trim().length > 0;
}

const STASH_MSG = 'GitRig: auto-stash before integrate';

async function autoStash(wsPath: string): Promise<boolean> {
  if (!await isWorkingTreeDirty(wsPath)) { return false; }
  await run(`git stash push --include-untracked -m ${JSON.stringify(STASH_MSG)}`, { cwd: wsPath });
  return true;
}

async function autoUnstash(wsPath: string): Promise<void> {
  // Find the stash entry we created and pop it
  const list = await run('git stash list', { cwd: wsPath }).catch(() => '');
  const idx  = list.split('\n').findIndex(l => l.includes(STASH_MSG));
  if (idx >= 0) {
    await run(`git stash pop stash@{${idx}}`, { cwd: wsPath }).catch(() => {});
  }
}
