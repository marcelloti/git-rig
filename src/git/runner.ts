import { exec, execSync } from 'child_process';
import { logger } from '../shared/logger';
import { isWindows } from '../shared/platform';

type Opts = { cwd?: string };

const BASE_OPTS = { windowsHide: true } as const;

/** Runs a command asynchronously and resolves with stdout. */
export function run(cmd: string, opts: Opts = {}): Promise<string> {
  return new Promise((resolve, reject) =>
    exec(cmd, { ...BASE_OPTS, cwd: opts.cwd, encoding: 'utf-8' }, (err, stdout, stderr) => {
      if (err) {
        logger.appendLine(`[ERR] ${cmd}: ${stderr}`);
        reject(err);
      } else {
        resolve(stdout.toString());
      }
    })
  );
}

/** Runs a command synchronously and returns stdout. Throws on failure. */
export function runSync(cmd: string, opts: Opts = {}): string {
  return execSync(cmd, { ...BASE_OPTS, cwd: opts.cwd, encoding: 'utf-8' }).toString();
}

export { isWindows };
