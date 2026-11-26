import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';

export interface Migration { version: number; name: string; sql: string }

export function loadMigrations(): Migration[] {
  const directory = new URL('../../migrations/', import.meta.url);
  return readdirSync(directory).filter(name => name.endsWith('.sql')).sort().map(name => {
    const match = /^(\d+)_([a-z0-9_]+)\.sql$/.exec(name);
    if (!match) throw new Error(`Invalid migration filename: ${name}`);
    return { version: Number(match[1]), name, sql: readFileSync(new URL(name, directory), 'utf8') };
  });
}

/** Trusted, checked-in SQL only. Whole pending batch is atomic, including the ledger. */
export function applyMigrations(db: DatabaseSync, migrations: Migration[]): void {
  migrations.forEach((migration, i) => {
    if (migration.version !== i + 1) throw new Error('Migration versions must be contiguous from 1');
  });
  db.exec('BEGIN IMMEDIATE');
  try {
    const exists = db.prepare("SELECT name FROM sqlite_master WHERE name='schema_migrations'").get();
    if (!exists && db.prepare("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' LIMIT 1").get()) throw new Error('Refusing unmanaged pre-existing database');
    db.exec('CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL) STRICT');
    const applied = db.prepare('SELECT version,name,checksum FROM schema_migrations ORDER BY version').all();
    applied.forEach((row, i) => {
      const expected = migrations[i];
      if (!expected || row.version !== expected.version) throw new Error('Unknown migration version');
      if (row.name !== expected.name || row.checksum !== checksum(expected.sql)) throw new Error('Migration checksum drift');
    });
    for (const migration of migrations.slice(applied.length)) {
      db.exec(migration.sql);
      db.prepare('INSERT INTO schema_migrations VALUES(?,?,?)').run(migration.version, migration.name, checksum(migration.sql));
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function checksum(sql: string): string {
  // Git may check SQL out as CRLF on Windows. Version the logical SQL text consistently.
  return createHash('sha256').update(sql.replaceAll('\r\n', '\n'), 'utf8').digest('hex');
}
