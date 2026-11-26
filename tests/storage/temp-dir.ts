import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { afterEach } from 'vitest';

const directories: string[] = [];
export async function temporaryDirectory(prefix: string): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), prefix));
  directories.push(path);
  return path;
}
afterEach(async () => {
  for (const path of directories.splice(0)) {
    const inside = relative(resolve(tmpdir()), resolve(path));
    if (!inside || inside.startsWith('..') || isAbsolute(inside)) throw new Error('Unsafe test cleanup target');
    await rm(path, { recursive: true, force: true });
  }
});
