import { run, runSync } from './runner';
import { logger } from '../shared/logger';

/**
 * Git sub-command strings.
 * Values are the actual git arguments — not copyrightable expression.
 */
export enum GitOp {
  Add              = 'add',
  AddForce         = 'add --force',
  AssumeUnchanged  = 'update-index --assume-unchanged',
  UnassumeUnchanged = 'update-index --no-assume-unchanged',
  CheckInit        = 'rev-parse --is-inside-work-tree',
  ResetHead        = 'reset HEAD --',
  Status           = 'status --short',
}

function buildCmd(op: GitOp, files: string[]): string {
  const args = files.length ? ` ${files.join(' ')}` : '';
  return `git ${op}${args}`;
}

export type RunResult = { succeeded: boolean; result?: string; error?: Error };

export class Git {
  /** Fire-and-forget async execution, returns stdout. */
  static async exec(op: GitOp, cwd?: string, ...files: string[]): Promise<string> {
    return run(buildCmd(op, files), { cwd });
  }

  /** Synchronous execution, returns stdout. */
  static execSync(op: GitOp, cwd?: string, ...files: string[]): string {
    return runSync(buildCmd(op, files), { cwd });
  }

  /** Async execution that never throws — returns a result object instead. */
  static async try(op: GitOp, cwd: string | undefined, ...files: string[]): Promise<RunResult> {
    const cmd = buildCmd(op, files);
    logger.appendLine(`git: ${cmd}`);
    try {
      const result = await run(cmd, { cwd });
      logger.appendLine(`git ok: ${op}`);
      return { succeeded: true, result };
    } catch (err) {
      const error = err as Error;
      logger.appendLine(`git fail: ${op} — ${error.message}`);
      return { succeeded: false, error };
    }
  }
}
