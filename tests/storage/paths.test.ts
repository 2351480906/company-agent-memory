import { mkdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { memoryRelativePath, resolveDataPath } from '../../src/storage/paths.js';
import { temporaryDirectory } from './temp-dir.js';

describe('storage path boundaries', () => {
  it('maps validated company and memory IDs deterministically', async () => {
    const root = await temporaryDirectory('memory-path-');
    const relative = memoryRelativePath('cmp_001', 'mem_001');
    expect(relative).toBe('companies/cmp_001/memories/mem_001.md');
    expect(await resolveDataPath(root, relative)).toBe(join(root, relative));
    expect(() => memoryRelativePath('../escape', 'mem_001')).toThrow();
    for (const path of ['../escape', '/absolute', 'C:/escape', 'a\\b', 'a/../b', 'a//b', 'a./b', 'CON/file']) await expect(resolveDataPath(root, path)).rejects.toThrow();
  });
  it('rejects symlink/junction traversal including the supplied root', async () => {
    const base = await temporaryDirectory('memory-link-');
    const root = join(base, 'data');
    const outside = join(base, 'outside');
    await mkdir(root); await mkdir(outside);
    await symlink(outside, join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    await expect(resolveDataPath(root, 'linked/test.md')).rejects.toThrow();
    await expect(resolveDataPath(join(root, 'linked'), 'test.md')).rejects.toThrow();
  });
});
