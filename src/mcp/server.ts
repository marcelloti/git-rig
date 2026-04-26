#!/usr/bin/env node
/**
 * GitRig MCP Server — exposes changelists and shelves to Claude Code and other MCP clients.
 * Runs as a standalone process, communicates via stdin/stdout (JSON-RPC 2.0, newline-delimited).
 * Zero dependencies — reads directly from the filesystem.
 */

import * as readline from 'readline';
import { readFileSync, existsSync, readdirSync } from 'fs';
import { join } from 'path';

const WORKSPACE = process.env.GITRIG_WORKSPACE || process.cwd();
const CHANGELISTS_PATH = join(WORKSPACE, '.vscode', 'changelists.json');
const SHELVES_DIR = join(WORKSPACE, '.vscode', 'shelves');

// ─── JSON-RPC transport (stdin/stdout, newline-delimited) ────────────────────

function send(msg: object): void {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function sendResult(id: number | string, result: object): void {
  send({ jsonrpc: '2.0', id, result });
}

function sendError(id: number | string, code: number, message: string): void {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

// ─── Tool definitions ────────────────────────────────────────────────────────

const TOOLS = [
  {
    name: 'gitrig_list_changelists',
    description: 'List all changelists and their files. Use this to know which files are grouped together, e.g. to exclude a changelist from commits.',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'gitrig_get_changelist_files',
    description: 'Get the file list for a specific changelist by name.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', description: 'Changelist name (e.g. "DO NOT COMMIT")' } },
      required: ['name'],
    },
  },
  {
    name: 'gitrig_list_shelves',
    description: 'List all shelves (saved change snapshots) with their tracked and untracked files.',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'gitrig_get_shelf',
    description: 'Get details of a specific shelf by name, including its files and patch content.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', description: 'Shelf name' } },
      required: ['name'],
    },
  },
  {
    name: 'gitrig_get_excluded_files',
    description: 'Get ALL files across all changelists — these files are hidden from git and should typically be excluded from commits unless explicitly requested.',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
];

// ─── Tool implementations ────────────────────────────────────────────────────

function readChangelists(): Array<{ id: string; name: string; files: string[]; createdAt: string }> {
  if (!existsSync(CHANGELISTS_PATH)) { return []; }
  try {
    const raw = JSON.parse(readFileSync(CHANGELISTS_PATH, 'utf-8'));
    return raw.changelists ?? [];
  } catch { return []; }
}

function readShelves(): Array<{
  id: string; name: string; repoName: string; createdAt: string;
  trackedFiles: string[]; untrackedFiles: string[];
}> {
  if (!existsSync(SHELVES_DIR)) { return []; }
  const entries: any[] = [];
  try {
    for (const id of readdirSync(SHELVES_DIR)) {
      const metaPath = join(SHELVES_DIR, id, 'metadata.json');
      if (!existsSync(metaPath)) { continue; }
      try { entries.push(JSON.parse(readFileSync(metaPath, 'utf-8'))); } catch { /**/ }
    }
  } catch { /**/ }
  return entries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function callTool(name: string, args: Record<string, any>): { content: Array<{ type: string; text: string }> } {
  let result: any;

  switch (name) {
    case 'gitrig_list_changelists': {
      const cls = readChangelists();
      result = cls.map(c => ({ name: c.name, files: c.files, fileCount: c.files.length }));
      break;
    }

    case 'gitrig_get_changelist_files': {
      const cls = readChangelists();
      const cl = cls.find(c => c.name === args.name);
      result = cl ? { name: cl.name, files: cl.files } : { error: `Changelist "${args.name}" not found` };
      break;
    }

    case 'gitrig_list_shelves': {
      const shelves = readShelves();
      result = shelves.map(s => ({
        name: s.name,
        id: s.id,
        createdAt: s.createdAt,
        trackedFiles: s.trackedFiles,
        untrackedFiles: s.untrackedFiles,
        totalFiles: s.trackedFiles.length + s.untrackedFiles.length,
      }));
      break;
    }

    case 'gitrig_get_shelf': {
      const shelves = readShelves();
      const shelf = shelves.find(s => s.name === args.name);
      if (!shelf) {
        result = { error: `Shelf "${args.name}" not found` };
        break;
      }
      let patch = '';
      try { patch = readFileSync(join(SHELVES_DIR, shelf.id, 'changes.patch'), 'utf-8'); } catch { /**/ }
      result = { ...shelf, patch: patch || '(no patch content)' };
      break;
    }

    case 'gitrig_get_excluded_files': {
      const cls = readChangelists();
      const allFiles = cls.flatMap(c => c.files);
      const unique = [...new Set(allFiles)];
      result = {
        files: unique,
        count: unique.length,
        changelists: cls.map(c => ({ name: c.name, files: c.files })),
      };
      break;
    }

    default:
      return { content: [{ type: 'text', text: `Unknown tool: ${name}` }] };
  }

  return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
}

// ─── Message handler ─────────────────────────────────────────────────────────

function handleMessage(msg: any): void {
  const { id, method, params } = msg;

  switch (method) {
    case 'initialize':
      sendResult(id, {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'gitrig-mcp', version: '0.2.1' },
      });
      break;

    case 'notifications/initialized':
      // No response needed for notifications
      break;

    case 'tools/list':
      sendResult(id, { tools: TOOLS });
      break;

    case 'tools/call':
      try {
        const result = callTool(params.name, params.arguments ?? {});
        sendResult(id, result);
      } catch (err) {
        sendError(id, -32000, (err as Error).message);
      }
      break;

    default:
      if (id !== undefined) {
        sendError(id, -32601, `Method not found: ${method}`);
      }
  }
}

// ─── Main ────────────────────────────────────────────────────────────────────

const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) { return; }
  try {
    handleMessage(JSON.parse(trimmed));
  } catch (err) {
    process.stderr.write(`[gitrig-mcp] Parse error: ${(err as Error).message}\n`);
  }
});

process.stderr.write(`[gitrig-mcp] Server started for workspace: ${WORKSPACE}\n`);
