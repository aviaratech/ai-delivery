import { execFile } from 'node:child_process';
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

import { DeliveryError } from '../errors.js';

/** This package's repository/API contract currently supports github.com only. */
export function assertSupportedAuthorHost(env: NodeJS.ProcessEnv): void {
  if (env.GH_HOST !== undefined && env.GH_HOST.trim().toLowerCase() !== 'github.com')
    throw new DeliveryError('GitHub delivery supports github.com only; the selected GH_HOST is unsupported.');
}

export function machineAuthorEligible(reference: string, env: NodeJS.ProcessEnv): boolean {
  // A present but empty explicit value is an invalid selection, not permission
  // to silently change actors. Custom references always require their value.
  return reference === 'GH_TOKEN' && env.GH_TOKEN === undefined;
}

export const MACHINE_AUTH_ENV_NAMES = [
  'HOME',
  'USER',
  'LOGNAME',
  'PATH',
  'LANG',
  'LC_ALL',
  'GH_HOST',
  'GH_CONFIG_DIR',
  'XDG_CONFIG_HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'SystemRoot',
] as const;

function executable(env: NodeJS.ProcessEnv): string {
  for (const directory of (env.PATH ?? '').split(delimiter)) {
    // Never use cwd or a shell profile to recover a GUI's missing PATH.
    if (!isAbsolute(directory)) continue;
    try {
      const path = realpathSync(join(directory, process.platform === 'win32' ? 'gh.exe' : 'gh'));
      if (!statSync(path).isFile()) continue;
      accessSync(path, constants.X_OK);
      return path;
    } catch {
      /* Continue only the explicitly supplied PATH search. */
    }
  }
  throw new DeliveryError(
    'GitHub CLI gh is unavailable on this process PATH; verify the native host launch environment.',
  );
}

function sessionEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const name of MACHINE_AUTH_ENV_NAMES) if (env[name] !== undefined) result[name] = env[name];
  for (const name of ['HOME', 'GH_CONFIG_DIR', 'XDG_CONFIG_HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA']) {
    if (result[name] !== undefined && (!isAbsolute(result[name]!) || !statDirectory(result[name]!)))
      throw new DeliveryError('Machine GitHub session home/configuration selector is unavailable or invalid.');
  }
  if (process.platform !== 'win32' && result.HOME === undefined)
    throw new DeliveryError('Machine GitHub session requires the native process HOME; verify its launch environment.');
  if (process.platform === 'win32' && result.APPDATA === undefined && result.HOME === undefined)
    throw new DeliveryError('Machine GitHub session requires the native process home/configuration environment.');
  return {
    ...result,
    GH_HOST: 'github.com',
    GH_PROMPT_DISABLED: '1',
    GH_NO_UPDATE_NOTIFIER: '1',
    GH_NO_EXTENSION_UPDATE_NOTIFIER: '1',
    GH_TELEMETRY: '0',
  };
}

function statDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

async function capture(path: string, args: string[], env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    execFile(
      path,
      args,
      {
        env,
        cwd: env.HOME ?? env.APPDATA,
        encoding: 'utf8',
        maxBuffer: 64 * 1024,
        ...(signal === undefined ? {} : { signal }),
      },
      (error, stdout) => {
        // stderr and Error may contain a token, keyring path or upstream body.
        // Keep capture private; never return them or attach them as an error cause.
        if (error !== null)
          reject(
            new DeliveryError('Machine GitHub session lookup failed; verify gh and the selected github.com account.'),
          );
        else resolve(stdout);
      },
    );
  });
}

/** Privately supplies only the selected existing session to the auth client. */
export async function withMachineAuthorCredential<T>(
  env: NodeJS.ProcessEnv,
  signal: AbortSignal | undefined,
  use: (token: string, selected: { executable: string }) => Promise<T>,
): Promise<T> {
  assertSupportedAuthorHost(env);
  const selectedEnvironment = sessionEnvironment(env);
  const path = executable(selectedEnvironment);
  // The token command reads the active account from local config with no network call;
  // the GET /user readback in the client is the identity check.
  const token = (
    await capture(path, ['auth', 'token', '--hostname', 'github.com'], selectedEnvironment, signal)
  ).trim();
  if (!/^[A-Za-z0-9_-]{1,4096}$/u.test(token))
    throw new DeliveryError('Machine GitHub session token is unavailable or invalid; verify the selected account.');
  return use(token, { executable: path });
}
