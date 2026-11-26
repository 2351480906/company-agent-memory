import { DatabaseSync } from 'node:sqlite';
import { applyMigrations, loadMigrations } from './migrations.js';

/** Internal foundation; the future service must complete recovery before exposing reads. */
export function openStorageDatabase(filename: string): DatabaseSync {
  const db = new DatabaseSync(filename, { enableForeignKeyConstraints: true, enableDoubleQuotedStringLiterals: false });
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
    applyMigrations(db, loadMigrations());
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
