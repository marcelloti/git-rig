import { Uri, workspace } from 'vscode';
import { TextDecoder, TextEncoder } from 'util';
import { DEFAULT_CHANGELIST_NAME } from '../shared/constants';
import { logger } from '../shared/logger';
import { TreeType } from '../shared/types';

const CONFIG_PATH = '.vscode/changelists.json';

function newId(): string {
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

// ─── Data model ───────────────────────────────────────────────────────────────

export class ChangelistEntry {
  id: string        = newId();
  name: string      = DEFAULT_CHANGELIST_NAME;
  files: string[]   = [];
  createdAt: string = new Date().toISOString();
  description?: string;

  init(data: Partial<ChangelistEntry>): this {
    if (data.id)          { this.id = data.id; }
    if (data.name)        { this.name = data.name; }
    if (data.files)       { this.files = data.files; }
    if (data.description) { this.description = data.description; }
    if (data.createdAt)   { this.createdAt = new Date(data.createdAt).toISOString(); }
    return this;
  }

  static create(name = DEFAULT_CHANGELIST_NAME): ChangelistEntry {
    return new ChangelistEntry().init({ name });
  }

  equals(other?: ChangelistEntry | null): boolean {
    if (!other || this.id !== other.id || this.name !== other.name) { return false; }
    if (this.files.length !== other.files.length) { return false; }
    const a = [...this.files].sort();
    const b = [...other.files].sort();
    return a.every((f, i) => f === b[i]);
  }

  // Compat aliases used by storage layer
  compare(other?: ChangelistEntry | null): boolean { return this.equals(other); }
  static defaultConfig(): ChangelistEntry { return ChangelistEntry.create(); }
}

export class ChangelistDocument {
  changelists: ChangelistEntry[] = [];

  init(data: Partial<ChangelistDocument>): this {
    this.changelists = (data.changelists ?? []).map(c => new ChangelistEntry().init(c));
    return this;
  }

  equals(other?: ChangelistDocument | null): boolean {
    if (!other || this.changelists.length !== other.changelists.length) { return false; }
    return this.changelists.every((c, i) => c.equals(other.changelists[i]));
  }

  // Compat alias
  compare(other?: ChangelistDocument | null): boolean { return this.equals(other); }
}

// ─── File I/O ─────────────────────────────────────────────────────────────────

export class ChangelistStorage {
  private cached: ChangelistDocument | null = null;

  constructor(private readonly workspaceUri: Uri) {}

  // ── Instance methods (used by ChangelistView) ──────────────────────────────

  async getConfig(): Promise<ChangelistDocument | null> { return this.cached; }
  hasConfig(): boolean { return this.cached !== null; }
  setConfig(doc: ChangelistDocument): void { this.cached = doc; }

  async initConfig(): Promise<ChangelistDocument> {
    const loaded = await this.load().catch(() => null);
    this.cached = loaded ?? new ChangelistDocument().init({});
    return this.cached;
  }

  async loadConfig(): Promise<ChangelistDocument | null> {
    return ChangelistStorage.load(this.workspaceUri);
  }

  async writeConfig(doc: ChangelistDocument): Promise<boolean> {
    return ChangelistStorage.save(this.workspaceUri, doc);
  }

  async checkIfConfigExists(): Promise<boolean> {
    return ChangelistStorage.exists(this.workspaceUri);
  }

  private async load(): Promise<ChangelistDocument | null> {
    return ChangelistStorage.load(this.workspaceUri);
  }

  // ── Static helpers ─────────────────────────────────────────────────────────

  private static configUri(wsUri: Uri): Uri {
    return Uri.joinPath(wsUri, CONFIG_PATH);
  }

  static async load(wsUri: Uri): Promise<ChangelistDocument> {
    const uri = this.configUri(wsUri);
    let raw: string;
    try {
      await workspace.fs.stat(uri);
      raw = new TextDecoder('utf-8').decode(await workspace.fs.readFile(uri));
    } catch (err) {
      logger.appendLine(`[ERR] Read changelists config: ${(err as Error).message}`);
      throw err;
    }
    try {
      return new ChangelistDocument().init(JSON.parse(raw));
    } catch (err) {
      logger.appendLine(`[ERR] Parse changelists config: ${(err as Error).message}`);
      throw err;
    }
  }

  static async save(wsUri: Uri, doc: ChangelistDocument): Promise<boolean> {
    try {
      await workspace.fs.writeFile(
        this.configUri(wsUri),
        new TextEncoder().encode(JSON.stringify(doc, null, 2))
      );
      return true;
    } catch (err) {
      logger.appendLine(`[ERR] Write changelists config: ${(err as Error).message}`);
      throw err;
    }
  }

  static async exists(wsUri: Uri): Promise<boolean> {
    try { await workspace.fs.stat(this.configUri(wsUri)); return true; }
    catch { return false; }
  }

  // ── Tree ↔ Document converters ────────────────────────────────────────────

  treeToDocument(tree: TreeType, prev?: ChangelistDocument | null): ChangelistDocument {
    const changelists = Object.entries(tree).map(([name, items]) => {
      const existing = prev?.changelists.find(c => c.name === name);
      return new ChangelistEntry().init({
        id:    existing?.id ?? newId(),
        name,
        files: Object.keys(items as TreeType),
      });
    });
    return new ChangelistDocument().init({ changelists });
  }

  documentToTree(doc: ChangelistDocument): TreeType {
    const tree: TreeType = {};
    for (const cl of doc.changelists) {
      tree[cl.name] = Object.fromEntries(cl.files.map(f => [f, {}]));
    }
    return tree;
  }

  // Compat aliases used by ChangelistView
  treeToJSONConfig(tree: TreeType, prev?: ChangelistDocument | null): ChangelistDocument {
    return this.treeToDocument(tree, prev);
  }
  jsonConfigToTree(doc: ChangelistDocument): TreeType {
    return this.documentToTree(doc);
  }
}

// Compat type aliases
export type { ChangelistEntry as ChangelistConfig };
export type { ChangelistDocument as JSONConfig };
export type { ChangelistStorage as JSONConfigModule };
