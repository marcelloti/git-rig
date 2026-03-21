import { Uri } from 'vscode';

/** Nested map used as the in-memory changelist tree. */
export type TreeType = Record<string, any>;

/** Identifies a git repository within the workspace. */
export type RepoConfig = {
  name: string;
  gitRootPath: string;
  workspaceRootUri: Uri;
};

/** Persistent metadata for a shelf (saved patch set). */
export type ShelfEntry = {
  id: string;
  name: string;
  createdAt: string;
  repoName: string;
  trackedFiles: string[];    // files present in HEAD that were modified
  untrackedFiles: string[];  // new or untracked files
};
