// Aditya: original-document storage. Files are written once and never overwritten (plan: originals stay unchanged).
// shortcut: local disk only (on-prem and dev); add an S3-compatible implementation with the same put/get/remove for cloud (Week 7).
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';

export function createLocalStorage(rootDir) {
  const root = resolve(rootDir);
  const pathFor = (key) => {
    const full = resolve(root, key);
    if (!full.startsWith(root + sep)) throw new Error(`Invalid storage key: ${key}`);
    return full;
  };
  return {
    async put(key, buffer) {
      const path = pathFor(key);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, buffer, { flag: 'wx' });
    },
    get: (key) => readFile(pathFor(key)),
    // Only for cleaning up a file whose database row was never created.
    remove: (key) => rm(pathFor(key), { force: true }),
  };
}
