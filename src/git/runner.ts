import { exec, execSync } from 'child_process';
import { logger } from '../shared/logger';
import { isWindows } from '../shared/platform';

type Opts = { cwd?: string };

const BASE_OPTS = { windowsHide: true } as const;

/** Runs a command asynchronously and resolves with stdout.
 *  On failure, rejects with an Error containing both stdout and stderr — git often writes useful info to both. */
export function run(cmd: string, opts: Opts = {}): Promise<string> {
  return new Promise((resolve, reject) =>
    exec(cmd, { ...BASE_OPTS, cwd: opts.cwd, encoding: 'utf-8' }, (err, stdout, stderr) => {
      if (err) {
        const stderrStr = (stderr ?? '').toString().trim();
        const stdoutStr = (stdout ?? '').toString().trim();
        const detail   = stderrStr || stdoutStr || err.message;
        logger.appendLine(`[ERR] ${cmd}\n  stderr: ${stderrStr}\n  stdout: ${stdoutStr}`);
        reject(new Error(detail));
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
