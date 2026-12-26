import { createHash } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { z } from 'zod';

export const ShaSchema = z.string().regex(/^[a-f0-9]{40}$/u);
export const CoordinateSchema = z.object({ sha: ShaSchema, tree: ShaSchema }).strict();
export type Coordinate = z.infer<typeof CoordinateSchema>;

export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const record = value as Readonly<Record<string, unknown>>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
      .join(',')}}`;
  }
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new Error('Delivery evidence contains an unsupported value.');
  return encoded;
}

export function digestValue(value: unknown): `sha256:${string}` {
  return digestBytes(Buffer.from(stableJson(value), 'utf8'));
}

export function digestBytes(bytes: Uint8Array): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

export function assertPrivateFile(path: string, maxBytes: number): Buffer {
  const metadata = lstatSync(path);
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.nlink !== 1 || (metadata.mode & 0o777) !== 0o600)
    throw new Error('Delivery evidence must be a private regular file.');
  if (metadata.size > maxBytes)
    throw new Error('Delivery evidence size exceeds its bound or differs from retained evidence.');
  const descriptor = openSync(path, 'r');
  try {
    const before = fstatSync(descriptor);
    if (
      before.dev !== metadata.dev ||
      before.ino !== metadata.ino ||
      before.size !== metadata.size ||
      before.mode !== metadata.mode ||
      before.nlink !== metadata.nlink ||
      before.uid !== metadata.uid ||
      before.mtimeMs !== metadata.mtimeMs ||
      before.ctimeMs !== metadata.ctimeMs
    )
      throw new Error('Delivery evidence identity changed before its bounded read.');
    const bytes = Buffer.alloc(metadata.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(descriptor, bytes, offset, bytes.length - offset, offset);
      if (count === 0) throw new Error('Delivery evidence was truncated during its bounded read.');
      offset += count;
    }
    const after = fstatSync(descriptor),
      named = lstatSync(path);
    if (
      after.dev !== before.dev ||
      after.ino !== before.ino ||
      after.size !== before.size ||
      after.mode !== before.mode ||
      after.nlink !== before.nlink ||
      after.uid !== before.uid ||
      after.mtimeMs !== before.mtimeMs ||
      after.ctimeMs !== before.ctimeMs ||
      named.dev !== after.dev ||
      named.ino !== after.ino ||
      named.isSymbolicLink()
    )
      throw new Error('Delivery evidence bytes are missing, corrupt or changed during its bounded read.');
    return bytes;
  } finally {
    closeSync(descriptor);
  }
}
