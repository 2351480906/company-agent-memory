import { lstat, readdir } from 'node:fs/promises';
import { isAbsolute, join, parse, resolve } from 'node:path';
import { idSchema, relativePathSchema } from '../domain/contracts.js';

export function memoryRelativePath(companyId: string, memoryId: string): string {
  return `companies/${idSchema.parse(companyId)}/memories/${idSchema.parse(memoryId)}.md`;
}

/** Rejects existing links; callers must keep data under exclusive trusted process control. */
export async function resolveDataPath(root: string, relative: string): Promise<string> {
  relativePathSchema.parse(relative);
  const parts = relative.split('/');
  if (parts.some(part => /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw new Error('Unsafe Windows filename');
  if (isAbsolute(relative)) throw new Error('Expected relative path');
  const absolute = resolve(root);
  const target = join(absolute, ...parts);
  const volume = parse(target).root;
  let current = volume;
  for (const part of target.slice(volume.length).split(/[\\/]/)) {
    current = join(current, part);
    try {
      if ((await lstat(current)).isSymbolicLink()) throw new Error('Storage path cannot traverse symbolic links or junctions');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') break;
      throw error;
    }
  }
  // Portable Windows-equivalent identity checks, even on a case-sensitive host.
  current = absolute;
  for (const part of parts) {
    try {
      const aliases = (await readdir(current)).filter(name => name.toLowerCase() === part.toLowerCase());
      if (aliases.some(name => name !== part)) throw new Error('Case-insensitive storage path collision');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') break;
      throw error;
    }
    current = join(current, part);
  }
  return target;
}
