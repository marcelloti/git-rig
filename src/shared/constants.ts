// ─── Extension identity ───────────────────────────────────────────────────────

export const EXTENSION_ID = 'gitrig';

export const VIEW_CHANGELISTS_ID = `${EXTENSION_ID}.views.changelists`;
export const VIEW_SHELVES_ID     = `${EXTENSION_ID}.views.shelves`;
export const VIEW_BRANCHES_ID    = `${EXTENSION_ID}.views.branches`;

/** All command IDs used by the extension, as a single source of truth. */
export const Commands = {
  init: `${EXTENSION_ID}.init`,

  changelist: {
    refresh:    `${VIEW_CHANGELISTS_ID}.refresh`,
    create:     `${VIEW_CHANGELISTS_ID}.create`,
    rename:     `${VIEW_CHANGELISTS_ID}.rename`,
    remove:     `${VIEW_CHANGELISTS_ID}.remove`,
    stage:      `${VIEW_CHANGELISTS_ID}.stage`,
    addFile:    `${VIEW_CHANGELISTS_ID}.addFile`,
    removeFile: `${VIEW_CHANGELISTS_ID}.removeFile`,
    stageFile:  `${VIEW_CHANGELISTS_ID}.stageFile`,
  },

  shelf: {
    create:       `${VIEW_SHELVES_ID}.createShelf`,
    apply:        `${VIEW_SHELVES_ID}.applyShelf`,
    applyFile:    `${VIEW_SHELVES_ID}.applyShelfFile`,
    addFile:      `${VIEW_SHELVES_ID}.addFileToShelf`,
    delete:       `${VIEW_SHELVES_ID}.deleteShelf`,
    refresh:      `${VIEW_SHELVES_ID}.refresh`,
  },

  merge: {
    openFile:     `${EXTENSION_ID}.merge.openFile`,
    markResolved: `${EXTENSION_ID}.merge.markResolved`,
  },

  branch: {
    refresh:           `${VIEW_BRANCHES_ID}.refresh`,
    fetch:             `${VIEW_BRANCHES_ID}.fetch`,
    filter:            `${VIEW_BRANCHES_ID}.filter`,
    newBranch:         `${VIEW_BRANCHES_ID}.newBranch`,
    newBranchFrom:     `${VIEW_BRANCHES_ID}.newBranchFrom`,
    checkout:          `${VIEW_BRANCHES_ID}.checkout`,
    mergeIntoCurrent:  `${VIEW_BRANCHES_ID}.mergeIntoCurrent`,
    rebaseCurrentOnto: `${VIEW_BRANCHES_ID}.rebaseCurrentOnto`,
    checkoutAndRebase: `${VIEW_BRANCHES_ID}.checkoutAndRebase`,
    rename:            `${VIEW_BRANCHES_ID}.rename`,
    delete:            `${VIEW_BRANCHES_ID}.delete`,
    fetchRemote:       `${VIEW_BRANCHES_ID}.fetchRemote`,
    update:            `${VIEW_BRANCHES_ID}.update`,
  },
} as const;

// ─── Tree / UI labels ────────────────────────────────────────────────────────

export const DEFAULT_CHANGELIST_NAME = 'Changes';
export const NO_FILES_PLACEHOLDER    = 'No files';
export const LABEL_SEPARATOR         = '⠀'; // zero-width non-breaking space

// ─── Regular expressions ──────────────────────────────────────────────────────

export const NEWLINE_RE  = /\r?\n/;
export const PATH_DELIM_RE = /[/\\]/g;

// ─── User-facing messages ─────────────────────────────────────────────────────

export const Msg = {
  workspaceNotFound:    'No workspace folder open. Please open a folder first.',
  workspaceNotTrusted:  'This workspace is not trusted.',
  gitRepoNotFound:      "No git repository found. Run 'git init' to create one.",
  cannotReadConfig:     'Could not read changelists from file.',
  cannotWriteConfig:    'Could not write changelists to file.',
  initializingFiles:    'Initializing GitRig…',
  changelistNameEmpty:  'A changelist name is required.',
  changelistExists:     'A changelist with that name already exists.',
  changelistNotFound:   'Changelist not found.',
  fileAddedTo:          'File added to "{changelist}" changelist.',
  fileRemovedFrom:      'File removed from "{changelist}" changelist.',
  selectChangelist:     'Select a changelist for this file',
  newChangelistHint:    'New changelist name',
  renameChangelistHint: 'Rename changelist',
  enterUniqueName:      'Enter a unique changelist name',
  selectRepo:           'Select the repository',
  askToInit:            'Initialize GitRig for this workspace?',
} as const;

export enum InitChoice { Yes = 'Yes', Later = 'No, later' }
