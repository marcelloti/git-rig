# GitRig — Claude Code Integration Guide

This file helps Claude Code understand and interact with GitRig changelists and shelves in any project that uses this extension.

## What is GitRig?

A VSCode extension that adds **changelists** (groups of files) and **shelves** (saved change snapshots) to the SCM panel.

## Data Locations

### Changelists: `.vscode/changelists.json`

```json
{
  "changelists": [
    {
      "id": "abc123",
      "name": "Changes",
      "files": ["src/app.ts", "README.md"],
      "createdAt": "2026-01-01T00:00:00.000Z"
    },
    {
      "id": "def456",
      "name": "DO NOT COMMIT",
      "files": ["config/secrets.ts", ".env.local"],
      "createdAt": "2026-01-01T00:00:00.000Z"
    }
  ]
}
```

### Shelves: `.vscode/shelves/<id>/metadata.json`

Each shelf is a directory containing:
- `metadata.json` — shelf metadata with file lists
- `changes.patch` — unified diff for tracked (modified) files
- `new_files/` — directory with JSON snapshots of untracked files

```json
{
  "id": "m1abc_xyz",
  "name": "WIP: feature-login",
  "repoName": "my-project",
  "createdAt": "2026-01-01T00:00:00.000Z",
  "trackedFiles": ["src/auth.ts", "src/login.tsx"],
  "untrackedFiles": ["src/new-helper.ts"]
}
```

## How Files Are Hidden from Git

When a file is added to a changelist, GitRig hides it from the native Git SCM:

- **Tracked files** (modified): `git update-index --assume-unchanged <file>`
- **Untracked files** (new): added to `.git/info/exclude`

This means `git status` won't show these files, but the changes are still on disk.

## Common Operations for Claude Code

### List all changelists and their files

```bash
cat .vscode/changelists.json | jq '.changelists[] | {name, files}'
```

Or without jq:
```bash
cat .vscode/changelists.json
```

### List all shelves

```bash
for f in .vscode/shelves/*/metadata.json; do cat "$f" 2>/dev/null; echo; done
```

### Commit all changes EXCEPT files in a specific changelist

```bash
# 1. Read the changelist files to exclude
EXCLUDE=$(cat .vscode/changelists.json | jq -r '.changelists[] | select(.name == "DO NOT COMMIT") | .files[]')

# 2. Get all modified files
ALL_FILES=$(git status --porcelain | awk '{print $2}')

# 3. Stage only files NOT in the exclusion list
for f in $ALL_FILES; do
  if ! echo "$EXCLUDE" | grep -qx "$f"; then
    git add "$f"
  fi
done

# 4. Commit
git commit -m "your message"
```

### Simpler approach — stage everything then unstage excluded files

```bash
# Stage all
git add -A

# Unstage files from "DO NOT COMMIT" changelist
cat .vscode/changelists.json | jq -r '.changelists[] | select(.name == "DO NOT COMMIT") | .files[]' | while read f; do
  git reset HEAD -- "$f" 2>/dev/null
done

# Commit
git commit -m "your message"
```

### Check if a file is in any changelist

```bash
grep -l "filename.ts" .vscode/changelists.json
```

### View a shelf's patch

```bash
cat .vscode/shelves/<shelf-id>/changes.patch
```

## Important Notes

- Files in changelists are hidden via `--assume-unchanged` or `.git/info/exclude`. If you need to stage them, first un-hide: `git update-index --no-assume-unchanged <file>` (for tracked) or remove from `.git/info/exclude` (for untracked).
- After committing, the extension will re-hide files on the next refresh.
- The `.vscode/shelves/` directory is gitignored by the extension.
- When the user says "don't commit files in changelist X", read `.vscode/changelists.json` and exclude those files from staging.
- When the user says "apply shelf Y", you can use `git apply .vscode/shelves/<id>/changes.patch` for tracked files.
