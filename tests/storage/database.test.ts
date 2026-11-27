import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyMigrations, loadMigrations } from '../../src/storage/migrations.js';
import { openStorageDatabase } from '../../src/storage/database.js';
import { temporaryDirectory } from './temp-dir.js';
import { categoryTopics } from '../../src/domain/contracts.js';

describe('real SQLite foundation, not Writer integration', () => {
  it('creates a reusable on-disk schema with FK, JSON, FTS and representative indexes', async () => {
    const file = join(await temporaryDirectory('memory-db-'), 'memory.db');
    let db = openStorageDatabase(file);
    try {
      expect(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys).toBe(1);
      for (const name of ['companies', 'documents', 'document_chunks', 'contexts', 'memories', 'memory_events', 'document_chunk_embeddings', 'memory_embeddings', 'memory_fts', 'document_fts', 'legacy_memory_fts', 'legacy_document_fts']) expect(db.prepare('SELECT name FROM sqlite_master WHERE name=?').get(name)).toBeDefined();
      db.prepare('INSERT INTO memory_fts(memory_id,title,body) VALUES(?,?,?)').run('mem', 'robot', 'synthetic robot');
      expect(db.prepare("SELECT memory_id FROM memory_fts WHERE memory_fts MATCH ?").get('robot')?.memory_id).toBe('mem');
      const plan = db.prepare("EXPLAIN QUERY PLAN SELECT memory_id FROM memories WHERE company_id=? AND lifecycle_status='active' AND memory_category=? AND topic_key=?").all('cmp', 'company_profile', 'identity');
      expect(JSON.stringify(plan)).toContain('idx_memories_company_category_topic');
    } finally { db.close(); }
    db = openStorageDatabase(file);
    try { expect(db.prepare('SELECT count(*) AS n FROM schema_migrations').get()?.n).toBe(8); } finally { db.close(); }
  });
  it('enforces basic identity, metadata combinations and event version constraints', () => {
    const db = openStorageDatabase(':memory:');
    try {
      db.exec("INSERT INTO companies VALUES('cmp','synthetic','[]','2026','2026')");
      const insert = db.prepare(`INSERT INTO memories(memory_id,company_id,memory_category,memory_type,topic_key,title,file_path,source_refs_json,created_at,updated_at) VALUES(?,?,?,?,?,'synthetic','companies/cmp/memories/m.md','[{"type":"document_chunk","document_id":"doc","chunk_id":"chk"}]','2026','2026')`);
      insert.run('mem', 'cmp', 'company_profile', 'company_fact', 'identity');
      expect(() => insert.run('bad', 'other', 'company_profile', 'company_fact', 'identity')).toThrow();
      expect(() => insert.run('bad', 'cmp', 'company_profile', 'event', 'identity')).toThrow();
      expect(() => insert.run('bad', 'cmp', 'company_profile', 'company_fact', 'profitability')).toThrow();
      for (const sql of ["UPDATE memories SET source_refs_json='[]'", "UPDATE memories SET related_memory_ids_json='{}'", "UPDATE memories SET risk_status='resolved'", "UPDATE memories SET tracking_status='waiting'", "UPDATE memories SET version=0"]) expect(() => db.exec(sql)).toThrow();
      const embedding = db.prepare('INSERT INTO memory_embeddings(embedding_id,memory_id,embedding_model,embedding_dim,embedding_vector,input_hash,created_at) VALUES(?,?,?,?,?,?,?)');
      expect(() => embedding.run('emb', 'mem', 'synthetic', 2, new Uint8Array(4), 'a'.repeat(64), '2026')).toThrow();
      expect(() => embedding.run('emb', 'mem', 'synthetic', 2, new Uint8Array(8), 'bad_hash', '2026')).toThrow();
      embedding.run('emb', 'mem', 'synthetic', 2, new Uint8Array(8), 'a'.repeat(64), '2026');
      const event = db.prepare(`INSERT INTO memory_events(event_id,operation_id,company_id,memory_id,action,subtype,from_version,to_version,snapshot_json,change_reason,evidence_refs_json,actor_type,principal_id,changed_at) VALUES(?,?,?,?,?,?,?,?,?,'synthetic','[{}]','human','p','2026')`);
      event.run('e1', 'op1', 'cmp', 'mem', 'ADD', 'new', null, 1, '{}');
      expect(() => event.run('e2', 'op2', 'cmp', 'mem', 'ADD', 'new', null, 1, '{}')).toThrow();
      expect(() => event.run('e2', 'op2', 'cmp', 'mem', 'UPDATE', 'new', 1, 2, '{}')).toThrow();
      expect(() => event.run('e2', 'op2', 'cmp', 'mem', 'UPDATE', 'refine', 1, 3, '{}')).toThrow();
      expect(() => event.run('e2', 'op2', 'other', 'mem', 'UPDATE', 'refine', 1, 2, '{}')).toThrow();
    } finally { db.close(); }
  });
  it('rolls back failed migrations and rejects checksum drift and unknown versions', () => {
    const db = new DatabaseSync(':memory:');
    const first = { version: 1, name: 'one', sql: 'CREATE TABLE example(id TEXT);' };
    try {
      expect(() => applyMigrations(db, [first, { version: 2, name: 'broken', sql: 'CREATE TABLE partial(id TEXT); BROKEN SQL;' }])).toThrow();
      expect(db.prepare("SELECT name FROM sqlite_master WHERE name='example'").get()).toBeUndefined();
      applyMigrations(db, [first]);
      expect(() => applyMigrations(db, [{ ...first, sql: first.sql + ' ' }])).toThrow(/checksum|drift/i);
      expect(() => applyMigrations(db, [])).toThrow(/unknown|version/i);
      db.exec('BEGIN');
      expect(() => applyMigrations(db, [first])).toThrow();
      db.exec('ROLLBACK');
      expect(loadMigrations()).toHaveLength(8);
    } finally { db.close(); }
  });
  it('does not silently adopt an unmanaged pre-existing database', () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('CREATE TABLE legacy(id TEXT)');
      expect(() => applyMigrations(db, loadMigrations())).toThrow(/unmanaged/i);
      expect(db.prepare("SELECT name FROM sqlite_master WHERE name='schema_migrations'").get()).toBeUndefined();
    } finally { db.close(); }
  });
  it('upgrades 006 without blessing legacy indexes or changing authoritative history', async () => {
    const file = join(await temporaryDirectory('memory-index-migration-'), 'memory.db');
    const legacy = new DatabaseSync(file, { enableForeignKeyConstraints: true });
    applyMigrations(legacy, loadMigrations().slice(0, 6));
    legacy.exec("INSERT INTO companies VALUES('cmp','synthetic','[]','2026','2026')");
    legacy.prepare(`INSERT INTO memories(memory_id,company_id,memory_category,memory_type,topic_key,title,file_path,source_refs_json,created_at,updated_at,content_hash)
      VALUES('mem','cmp','company_profile','company_fact','identity','Synthetic','companies/cmp/memories/mem.md','[{}]','2026','2026',?)`).run('a'.repeat(64));
    legacy.prepare(`INSERT INTO memory_events(event_id,operation_id,company_id,memory_id,action,subtype,from_version,to_version,snapshot_json,change_reason,evidence_refs_json,actor_type,principal_id,changed_at)
      VALUES('evt','op','cmp','mem','ADD','new',NULL,1,'{}','synthetic','[{}]','human','principal','2026')`).run();
    legacy.prepare(`INSERT INTO memory_operations(company_id,principal_id,operation_id,payload_hash,receipt_json,published)
      VALUES('cmp','principal','op',?,'{}',1)`).run('b'.repeat(64));
    legacy.prepare(`INSERT INTO memory_embeddings(embedding_id,memory_id,embedding_model,embedding_dim,embedding_vector,input_hash,created_at)
      VALUES('emb','mem','legacy',2,? ,?,'2026')`).run(new Uint8Array(8), 'c'.repeat(64));
    legacy.prepare('INSERT INTO memory_fts(memory_id,title,body) VALUES(?,?,?)').run('mem', 'legacy', 'legacy');
    const before = {
      memory: legacy.prepare('SELECT * FROM memories').get(), event: legacy.prepare('SELECT * FROM memory_events').get(), operation: legacy.prepare('SELECT * FROM memory_operations').get(),
    };
    legacy.close();

    let db = openStorageDatabase(file);
    try {
      expect(db.prepare('SELECT count(*) AS n FROM schema_migrations').get()?.n).toBe(8);
      expect(db.prepare('SELECT * FROM memories').get()).toEqual(before.memory);
      expect(db.prepare('SELECT * FROM memory_events').get()).toEqual(before.event);
      expect(db.prepare('SELECT * FROM memory_operations').get()).toEqual(before.operation);
      expect(db.prepare('SELECT count(*) AS n FROM memory_fts').get()?.n).toBe(0);
      expect(db.prepare('SELECT count(*) AS n FROM legacy_memory_fts').get()?.n).toBe(1);
      const binding = db.prepare('SELECT memory_version,content_hash,recipe_version,company_id,model_revision,runtime_config FROM memory_embeddings').get();
      expect(binding).toMatchObject({ memory_version: null, content_hash: null, recipe_version: null, company_id: null, model_revision: null, runtime_config: null });
    } finally { db.close(); }
    db = openStorageDatabase(file);
    try { expect(db.prepare('SELECT count(*) AS n FROM schema_migrations').get()?.n).toBe(8); } finally { db.close(); }
  });
  it('keeps all 41 frozen topics and five object types compatible with the SQL projection', () => {
    const db = openStorageDatabase(':memory:');
    try {
      db.exec("INSERT INTO companies VALUES('cmp','synthetic','[]','2026','2026')");
      const insert = db.prepare(`INSERT INTO memories(memory_id,company_id,memory_category,memory_type,topic_key,title,file_path,source_refs_json,created_at,updated_at) VALUES(?,'cmp',?,?,?,'synthetic',?,'[{}]','2026','2026')`);
      for (const [category, topics] of Object.entries(categoryTopics)) {
        const types = category === 'tracking_issue' ? ['regulatory_issue', 'risk'] : [category === 'major_event' ? 'event' : category === 'review_record' ? 'review_record' : 'company_fact'];
        for (const topic of topics) for (const type of types) {
          const id = `${topic}_${type}`;
          expect(() => insert.run(id, category, type, topic, `${id}.md`)).not.toThrow();
          expect(() => insert.run(`bad_${id}`, category, 'invalid_type', topic, `bad_${id}.md`)).toThrow();
        }
      }
    } finally { db.close(); }
  });
});
