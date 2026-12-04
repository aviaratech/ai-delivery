import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const packageMetadata: unknown = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
if (
  typeof packageMetadata !== 'object' ||
  packageMetadata === null ||
  !('version' in packageMetadata) ||
  typeof packageMetadata.version !== 'string' ||
  !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.test(packageMetadata.version)
)
  throw new Error('The adjacent ai-delivery package identity must contain a stable version.');

export const PACKAGE_VERSION = packageMetadata.version;

const MANAGED_RUNTIME =
  /^(.+)[\\/]marketplace[\\/]versions[\\/][^\\/]+[\\/]plugins[\\/]ai-delivery[\\/]runtime[\\/]dist[\\/]cli\.js$/u;

/** The version the installer says is current, for a runtime running from a managed install; undefined when unknown. */
export function installedPluginVersion(runtimeEntryPath: string): string | undefined {
  const root = MANAGED_RUNTIME.exec(runtimeEntryPath)?.[1];
  if (root === undefined) return undefined;
  try {
    const state: unknown = JSON.parse(readFileSync(join(root, 'state.json'), 'utf8'));
    if (typeof state !== 'object' || state === null || 'pending' in state) return undefined;
    return 'owner' in state &&
      state.owner === '@aviaratech/ai-delivery.plugin@1' &&
      'currentVersion' in state &&
      typeof state.currentVersion === 'string'
      ? state.currentVersion
      : undefined;
  } catch {
    return undefined;
  }
}
