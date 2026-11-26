import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { openSync, writeFileSync, fsyncSync, closeSync, renameSync, unlinkSync } from 'node:fs';
import { z } from 'zod';
import { hashSchema, relativePathSchema } from '../domain/contracts.js';
import { resolveDataPath } from './paths.js';

export const sourceFileSchema = z.object({ path: relativePathSchema, base64: z.string(), hash: hashSchema }).strict();
export type SourceFile = z.infer<typeof sourceFileSchema>;
export function sha256(content: string | Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}
export function sourceFile(path: string, content: string | Uint8Array): SourceFile {
  const bytes = Buffer.from(content);
  return { path, base64: bytes.toString('base64'), hash: sha256(bytes) };
}
/** Sort object keys, preserve all array orders. Internal validated payloads only. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b, 'en')).map(([k,v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  return JSON.stringify(value);
}

export async function materializeFile(root: string, companyId: string, file: SourceFile): Promise<void> {
  if (!file.path.startsWith(`companies/${companyId}/`)) throw new Error('Cross-company file manifest');
  const bytes = Buffer.from(file.base64, 'base64');
  if (sha256(bytes) !== file.hash) throw new Error('Invalid recovery bytes');
  const target = await resolveDataPath(root, file.path);
  await mkdir(dirname(target), { recursive: true });
  await resolveDataPath(root, file.path);
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    const handle = await open(temporary, 'wx');
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
    await rename(temporary, target);
    if (process.platform !== 'win32') {
      const directory = await open(dirname(target), 'r');
      try { await directory.sync(); } finally { await directory.close(); }
    }
  } finally {
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}

export async function readVerified(root: string, path: string, expectedHash: string): Promise<Buffer> {
  const bytes = await readFile(await resolveDataPath(root, path));
  if (sha256(bytes) !== expectedHash) throw new Error('Source file hash mismatch');
  return bytes;
}

/** Final publication critical section only. Path/ownership/parent prepared before entry. */
export function materializeMemorySync(target: string, bytes: Buffer): void {
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    const fd = openSync(temporary, 'wx');
    try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temporary, target);
    if (process.platform !== 'win32') {
      const directory = openSync(dirname(target), 'r');
      try { fsyncSync(directory); } finally { closeSync(directory); }
    }
  } finally {
    try { unlinkSync(temporary); } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
  }
}
