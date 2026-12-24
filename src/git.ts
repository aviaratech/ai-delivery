import { execFileSync, spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';

import { GIT_EXECUTABLE, inertGitArguments, gitEnvironment } from './gitProcess.js';

import { DeliveryError } from './errors.js';

export function git(cwd: string, ...args: string[]): string {
  try {
    return execFileSync(GIT_EXECUTABLE, [...inertGitArguments(cwd), ...args], {
      env: gitEnvironment(),
      cwd,
      encoding: 'utf8',
      maxBuffer: 4 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (cause) {
    const error = cause as Error & { stderr?: Buffer | string };
    const detail = String(error.stderr ?? '').trim();
    throw new DeliveryError(`git ${args[0] ?? ''} failed${detail ? `: ${detail}` : ''}`);
  }
}

export function gitExitCode(cwd: string, ...args: string[]): number {
  const result = spawnSync(GIT_EXECUTABLE, [...inertGitArguments(cwd), ...args], {
    env: gitEnvironment(),
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

export function gitCommonDir(cwd: string): string {
  return realpathSync(resolve(cwd, git(cwd, 'rev-parse', '--git-common-dir')));
}
