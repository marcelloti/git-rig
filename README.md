# GitKit

Manage git changelists and shelves directly from the SCM panel in VS Code.

## Features

### Changelists

Organize your modified files into named groups without staging them.
Files added to a changelist are hidden from git's staging area via `git update-index --assume-unchanged`.

- Create, rename, and delete changelists
- Add files via right-click in the SCM Changes panel
- Remove files or stage them directly from the Changelists panel
- Stage all files in a changelist at once
- Multi-root workspace support

### Shelves

Save your current changes to a named shelf and restore them later.

- Create a shelf from selected modified files (changes are reverted after shelving)
- Add individual files from the SCM panel to an existing shelf
- Apply a full shelf or a single file from it
- Delete shelves you no longer need

## Usage

1. Open a git repository in VS Code
2. The **Changelists** and **Shelves** panels appear in the Source Control view
3. Right-click any modified file in the SCM Changes panel to add it to a changelist or shelf

## Requirements

- VS Code 1.75+
- A git repository in the workspace
