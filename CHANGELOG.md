# Changelog

## 0.2.2

### MCP Server (Claude Code / LLM integration)

- Built-in MCP server auto-registered on activation (`.mcp.json`)
- Tools: `gitrig_list_changelists`, `gitrig_get_changelist_files`, `gitrig_list_shelves`, `gitrig_get_shelf`, `gitrig_get_excluded_files`
- Claude Code can now query changelists/shelves and exclude files from commits without manual configuration
- Zero dependencies — standalone JSON-RPC 2.0 server bundled with the extension
- `.mcp.json` is merged with existing config (preserves other MCP servers)

### Bug fixes

- Fix merge tool failing silently with generic "Command failed" — git's stderr is now surfaced in error messages
- Fix "Open Merge Tool" doing nothing because `wsRoots`/`gitDirs` were captured as empty arrays before repo discovery
- Fix conflict detection missing cases like "automatic merge failed" / "could not apply"
- Fix extension not re-discovering repos after the user grants workspace trust
- Fix extension not detecting `.git` that appears after activation (e.g. project copied or `git init` after open)
- New command **GitRig: Refresh Repositories** for manual re-discovery
- More verbose logging when `git rev-parse --show-toplevel` fails

## 0.2.1

### Drag & Drop

- Drag files between changelists to move them
- Drag files from the native SCM panel (Changes / Staged Changes) into a changelist
- Drag files from the native SCM panel directly into a shelf
- Drag files between shelves to move them
- Cross-tree drag: drag from changelist to shelf (shelves and removes from changelist)
- Cross-tree drag: drag from shelf to changelist (applies and adds to changelist)

### Shelves

- New command: **Move to Changelist...** — apply shelf files and add to a changelist
- New command: **Rename Shelf...** — rename an existing shelf
- New command: **Rename File Path...** — change the target path of a shelved file
- New command: **Remove from Shelf** — delete individual files from a shelf

### Bug fixes

- Fix shelf picker returning empty when `repoName` was undefined in single-root mode
- Centralized hide/show logic (`addFileAndHide`, `removeFileAndShow`, `unhideFile`, `hideFile`) — files now correctly disappear from SCM in all operations including drag & drop

## 0.2.0

### Changelists

- Multi-select: add multiple files to a changelist at once from the SCM panel
- Multi-select: stage, remove, move, shelve, and export patch for multiple files
- New command: **Move to Changelist...** — move files between changelists
- New command: **Shelve...** — shelve files directly from a changelist
- New command: **Export Patch...** — export changelist or selected files as a `.patch` file or copy to clipboard
- Untracked files added to a changelist now disappear from the native Git SCM view (via `.git/info/exclude`)
- Support for adding staged files (from "Staged Changes") to a changelist (auto-unstages first)

### Shelves

- Multi-select: apply, move, delete, and export patch for multiple shelf files
- New command: **Compare with Original** — click a shelf file to open a diff view (HEAD vs shelved version)
- New command: **Export Patch...** — export entire shelf or selected files as `.patch` / clipboard
- New command: **Move to Shelf...** — move files between shelves
- Adding a file that already exists in a shelf now asks to **replace** instead of erroring
- Patch apply uses fallback strategies: strict → 3-way merge → reject (with `.rej` files)
- Files inside `.vscode/shelves/` are excluded from shelf/changelist operations
- Support for adding staged files to a shelf from the SCM panel

### Bug fixes

- Fix all commands ("command not found") failing when extension activates without a workspace or git repo
- Fix activation event: use `.git/HEAD` (always exists) instead of `.git/info/exclude` (optional)
- Fix extension not re-discovering repos when workspace folders change after activation
- Fix `ChangelistView` not seeing repos discovered after construction
- Fix `ChangelistProvider` returning empty children due to stale `defaultWsUri`
- Fix `store.isGitRepoFound` being overwritten by changelist config checks
- Fix `isUntracked` not detecting files inside untracked directories
- Fix `ShelfStorage.addFile` overwriting metadata when adding multiple files in a loop
- Fix path normalization for Windows in `.git/info/exclude`
- Trigger `git.refresh` after modifying `.git/info/exclude` so the native SCM updates
- Handle VSCode passing non-Array iterables for SCM multi-selection

## 0.1.3

- Fix "command not found" error when extension activates without a trusted workspace or git repo

## 0.1.2

- Branch list: add filter button in toolbar — real-time substring search, case-insensitive

## 0.1.1

- Fix branch commands not registering when no git repository is found
- Remove `.vscode` and `.claude` from version control

## 0.1.0

- Initial release
- Changelists: create, rename, delete, add/remove/stage files
- Shelves: create, apply, apply single file, add file, delete
- Multi-root workspace support
