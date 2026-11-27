import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { openStorageDatabase } from '../../src/storage/database.js';
import { IndexManager, type IndexedDocument, type IndexedMemory } from '../../src/storage/indexes.js';
import { memoryIndexText, safeMatch } from '../../src/storage/index-text.js';
import { encodeEmbedding, indexInputHash } from '../../src/storage/embeddings.js';
import { temporaryDirectory } from './temp-dir.js';
import type { EmbeddingDescriptor, EmbeddingProvider } from '../../src/providers/embedding.js';

const databases: DatabaseSync[] = [];
afterEach(() => { for (const db of databases.splice(0)) db.close(); });

const descriptor: EmbeddingDescriptor = {
  model: 'Qwen/Qwen3-Embedding-0.6B', revision: 'a'.repeat(40), runtime: 'controlled-test-v1', dimensions: 2,
  document_recipe: 'qwen3-document-plain-v1', query_recipe: 'qwen3-query-instruct-v1',
};
class ControlledProvider implements EmbeddingProvider {
  calls = 0;
  fail = false;
  constructor(readonly descriptor: EmbeddingDescriptor) {}
  async embed(texts: readonly string[]): Promise<readonly number[][]> {
    this.calls++;
    if(this.fail) throw new Error("controlled offline");
    return texts.map((_, index) => [index + 3, 4]);
  }
}

function metadata(version = 1) {
  return {
    memory_category: 'company_profile' as const, memory_type: 'company_fact' as const, topic_key: 'main_business', title: '主营业务',
    subject_key: null, source_refs: [{ type: 'context_message' as const, context_id: 'ctx', message_id: 'msg' }], related_memory_ids: [],
    memory_id: 'mem', company_id: 'cmp', version, lifecycle_status: 'active' as const, verification_status: 'unverified' as const,
    risk_status: null, tracking_status: null, status_as_of: null, event_time: null, created_at: '2026-01-01T00:00:00.000Z',
    updated_at: `2026-01-0${version}T00:00:00.000Z`,
  };
}
function memory(version = 1, body = '主营机器人与新能源汽车业务。[S1]'): IndexedMemory {
  return { snapshot: { memory_id: 'mem', version, changed_at: metadata(version).updated_at, metadata: metadata(version), body, content_hash: version === 1 ? 'a'.repeat(64) : 'b'.repeat(64) } };
}
function setup(includeDocument = false, filename = ':memory:') {
  const db = openStorageDatabase(filename); databases.push(db);
  db.prepare('INSERT INTO companies VALUES(?,?,?,?,?)').run('cmp', '示例公司', JSON.stringify(['示例机器人股份有限公司']), '2026', '2026');
  const insert = db.prepare(`INSERT INTO memories(memory_id,company_id,memory_category,memory_type,topic_key,title,file_path,source_refs_json,version,created_at,updated_at,content_hash)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
  const saveMemory = (value: IndexedMemory) => {
    const m = value.snapshot.metadata;
    if (db.prepare('SELECT memory_id FROM memories WHERE memory_id=?').get(m.memory_id)) {
      db.prepare('UPDATE memories SET version=?,updated_at=?,content_hash=?,title=? WHERE memory_id=?').run(m.version, m.updated_at, value.snapshot.content_hash, m.title, m.memory_id);
    } else insert.run(m.memory_id, m.company_id, m.memory_category, m.memory_type, m.topic_key, m.title, `companies/${m.company_id}/memories/${m.memory_id}.md`, JSON.stringify(m.source_refs), m.version, m.created_at, m.updated_at, value.snapshot.content_hash);
  };
  saveMemory(memory());
  if (includeDocument) {
    db.prepare(`INSERT INTO documents(document_id,company_id,filename,document_type,original_path,file_sha256,parse_status,uploaded_at)
      VALUES('doc','cmp','synthetic.md','annual_report','companies/cmp/documents/originals/doc.bin',?,'completed','2026')`).run('c'.repeat(64));
    db.prepare('INSERT INTO document_chunks(chunk_id,document_id,chunk_index,content,chunk_hash) VALUES(?,?,?,?,?)').run('chk', 'doc', 0, '公司收到监管问询，主营机器人。', 'd'.repeat(64));
  }
  return { db, saveMemory };
}
function document(): IndexedDocument {
  return { document_id: 'doc', company_id: 'cmp', chunks: [{ chunk_id: 'chk', chunk_index: 0, content: '公司收到监管问询，主营机器人。', chunk_hash: 'd'.repeat(64), page_start: 1, section: '主营业务' }] };
}
function manager(db: DatabaseSync, provider: EmbeddingProvider | undefined, current = memory(), doc = document()) {
  return new IndexManager({
    db, provider,
    readMemory: async (company, id) => {
      if (company !== current.snapshot.metadata.company_id || id !== current.snapshot.memory_id) throw new Error('Verified Memory not found in selected company');
      return structuredClone(current);
    },
    readDocument: async (company, id) => {
      if (company !== doc.company_id || id !== doc.document_id) throw new Error('Verified Document not found in selected company');
      return structuredClone(doc);
    },
  });
}
function binding(current: IndexedMemory, provider: EmbeddingProvider) {
  const snapshot = current.snapshot;
  return {
    company_id: snapshot.metadata.company_id, memory_id: snapshot.memory_id, version: snapshot.version,
    content_hash: snapshot.content_hash,
    input_hash: indexInputHash(memoryIndexText(snapshot.metadata, snapshot.body), 'memory-title-topic-body-v1'),
    descriptor: provider.descriptor,
  };
}

describe('version-bound SQLite index manager', () => {
  it('builds real FTS/vector bindings and reuses a fully ready current index', async () => {
    const { db } = setup(); const provider = new ControlledProvider(descriptor); const indexes = manager(db, provider);
    const current = memory();
    expect(await indexes.syncMemory('cmp', 'mem', 1, 'all')).toMatchObject({ checked: 2, rebuilt: 2, available: 2, warnings: [] });
    expect(provider.calls).toBe(1);
    expect(await indexes.syncMemory('cmp', 'mem', 1, 'all')).toMatchObject({ checked: 2, rebuilt: 0, available: 2, warnings: [] });
    expect(provider.calls).toBe(1);
    const match = safeMatch('机器人');
    expect(db.prepare('SELECT memory_id,bm25(memory_fts) AS score FROM memory_fts WHERE memory_fts MATCH ?').get(match)).toMatchObject({ memory_id: 'mem' });
    expect(db.prepare('SELECT memory_id FROM memory_fts WHERE memory_fts MATCH ?').get(safeMatch('监管问询'))).toBeUndefined();
    const vector = await indexes.readBoundEmbedding(binding(current, provider));
    expect(vector?.[0]).toBeCloseTo(0.6, 6);
    expect(await indexes.readBoundEmbedding({ ...binding(current, provider), version: 2 })).toBeNull();
    expect(await indexes.readBoundEmbedding({ ...binding(current, provider), content_hash: 'f'.repeat(64) })).toBeNull();
  });

  it('rebinds unchanged input to a new version but never lets the old binding borrow it', async () => {
    const { db, saveMemory } = setup(); const provider = new ControlledProvider(descriptor); let current = memory();
    const indexes = new IndexManager({ db, provider, readMemory: async () => structuredClone(current), readDocument: async () => document() });
    await indexes.syncMemory('cmp', 'mem', 1, 'embeddings');
    const first = db.prepare('SELECT embedding_vector FROM memory_embeddings').get()?.embedding_vector;
    current = memory(2, memory().snapshot.body); saveMemory(current);
    expect(await indexes.syncMemory('cmp', 'mem', 2, 'embeddings')).toMatchObject({ rebuilt: 1, available: 1 });
    expect(provider.calls).toBe(1);
    expect(db.prepare('SELECT memory_version,content_hash FROM memory_embeddings').get()).toMatchObject({ memory_version: 2, content_hash: current.snapshot.content_hash });
    expect(db.prepare('SELECT embedding_vector FROM memory_embeddings').get()?.embedding_vector).toEqual(first);
    expect(await indexes.readBoundEmbedding(binding(memory(), provider))).toBeNull();
    current = memory(3, '改变后的主营业务。[S1]'); saveMemory(current);
    await indexes.syncMemory('cmp', 'mem', 3, 'embeddings');
    expect(provider.calls).toBe(2);
  });

  it.each(['memory_version', 'content_hash', 'input_hash', 'model_revision', 'runtime_config', 'embedding_dim'] as const)('rejects a vector with mismatched %s', async field => {
    const { db } = setup(); const provider = new ControlledProvider(descriptor); const indexes = manager(db, provider); const current = memory();
    await indexes.syncMemory('cmp', 'mem', 1, 'embeddings');
    if (field === 'embedding_dim') {
      db.prepare('UPDATE memory_embeddings SET embedding_dim=1,embedding_vector=? WHERE memory_id=?').run(encodeEmbedding([1]), 'mem');
    } else {
      const value = field === 'memory_version' ? 2 : field === 'content_hash' ? 'e'.repeat(64) : field === 'input_hash' ? 'f'.repeat(64) : 'mismatch';
      db.prepare(`UPDATE memory_embeddings SET ${field}=? WHERE memory_id=?`).run(value, 'mem');
    }
    expect(await indexes.readBoundEmbedding(binding(current, provider))).toBeNull();
    expect(await indexes.syncMemory('cmp', 'mem', 1, 'embeddings')).toMatchObject({ rebuilt: 1, available: 1 });
  });

  it('repairs missing, duplicate and polluted FTS rows without touching authority', async () => {
    const { db } = setup(); const provider = new ControlledProvider(descriptor); const indexes = manager(db, provider);
    const before = db.prepare('SELECT * FROM memories').get();
    await indexes.syncMemory('cmp', 'mem', 1, 'fts');
    db.prepare('INSERT INTO memory_fts SELECT * FROM memory_fts').run();
    expect(await indexes.syncMemory('cmp', 'mem', 1, 'fts')).toMatchObject({ rebuilt: 1 });
    expect(db.prepare('SELECT count(*) AS n FROM memory_fts').get()?.n).toBe(1);
    db.prepare("UPDATE memory_fts SET body='污染' WHERE memory_id='mem'").run();
    expect((await indexes.syncMemory('cmp', 'mem', 1, 'fts')).rebuilt).toBe(1);
    db.prepare("DELETE FROM memory_fts WHERE memory_id='mem'").run();
    expect((await indexes.syncMemory('cmp', 'mem', 1, 'fts')).rebuilt).toBe(1);
    expect(db.prepare('SELECT * FROM memories').get()).toEqual(before);
  });

  it('builds document FTS and vectors from verified chunk identity', async () => {
    const { db } = setup(true); const provider = new ControlledProvider(descriptor); const indexes = manager(db, provider);
    expect(await indexes.syncDocument('cmp', 'doc', 'all')).toMatchObject({ checked: 2, rebuilt: 2, available: 2, warnings: [] });
    expect(db.prepare('SELECT chunk_id FROM document_fts WHERE document_fts MATCH ?').get(safeMatch('监管问询'))).toMatchObject({ chunk_id: 'chk' });
    const row = db.prepare('SELECT company_id,document_id,chunk_index,chunk_hash,input_hash,model_revision FROM document_chunk_embeddings').get();
    expect(row).toMatchObject({ company_id: 'cmp', document_id: 'doc', chunk_index: 0, chunk_hash: 'd'.repeat(64), model_revision: descriptor.revision });
    expect((await indexes.syncDocument('cmp', 'doc', 'all')).rebuilt).toBe(0);
    db.prepare("UPDATE document_chunk_embeddings SET chunk_index=9 WHERE chunk_id='chk'").run();
    expect((await indexes.syncDocument('cmp', 'doc', 'all')).rebuilt).toBe(1);
  });

  it('invalidates indexes when model revision or company dictionary changes', async () => {
    const { db } = setup(); const first = new ControlledProvider(descriptor); const indexes = manager(db, first);
    await indexes.syncMemory('cmp', 'mem', 1, 'all');
    const changedProvider = new ControlledProvider({ ...descriptor, revision: 'b'.repeat(40) });
    const changed = manager(db, changedProvider);
    expect(await changed.readBoundEmbedding(binding(memory(), changedProvider))).toBeNull();
    expect((await changed.syncMemory('cmp', 'mem', 1, 'all')).rebuilt).toBe(1);
    db.prepare('UPDATE companies SET aliases_json=? WHERE company_id=?').run(JSON.stringify(['新增企业别名']), 'cmp');
    expect((await changed.syncMemory('cmp', 'mem', 1, 'fts')).rebuilt).toBe(1);
  });

  it('regenerates a corrupted persisted vector instead of accepting its hash fields', async () => {
    const { db } = setup(); const provider = new ControlledProvider(descriptor); const indexes = manager(db, provider);
    await indexes.syncMemory('cmp', 'mem', 1, 'embeddings');
    db.prepare("UPDATE memory_embeddings SET embedding_vector=? WHERE memory_id='mem'").run(randomBytes(8));
    expect(await indexes.readBoundEmbedding(binding(memory(), provider))).toBeNull();
    expect((await indexes.syncMemory('cmp', 'mem', 1, 'embeddings')).rebuilt).toBe(1);
    expect(provider.calls).toBe(2);
  });

  it('keeps FTS usable when no model is configured and reports embeddings unavailable', async () => {
    const { db } = setup(); const indexes = manager(db, undefined);
    expect(await indexes.syncMemory('cmp', 'mem', 1, 'fts')).toMatchObject({ available: 1, warnings: [] });
    expect(await indexes.syncMemory('cmp', 'mem', 1, 'all')).toMatchObject({ checked: 2, available: 1, rebuilt: 0 });
    expect((await indexes.syncMemory('cmp', 'mem', 1, 'all')).error?.code).toBe('MODEL_UNAVAILABLE');
    expect(await indexes.readBoundEmbedding({ ...binding(memory(), { descriptor } as EmbeddingProvider) })).toBeNull();
  });

  it('checks real rebuild counts and excludes unexplained cross-company derived rows', async () => {
    const { db } = setup(true); const provider = new ControlledProvider(descriptor); const indexes = manager(db, provider);
    expect(await indexes.rebuild('cmp', 'all')).toMatchObject({ checked: 4, rebuilt: 4, available: 4, warnings: [] });
    expect(await indexes.rebuild('cmp', 'all')).toMatchObject({ checked: 4, rebuilt: 0, available: 4, warnings: [] });
    db.prepare(`INSERT INTO memory_fts(company_id,memory_id,memory_version,content_hash,input_hash,recipe_version,title,topic_label,body)
      VALUES('cmp','unknown',1,? ,? ,'unknown','orphan','orphan','orphan')`).run('a'.repeat(64), 'b'.repeat(64));
    const report = await indexes.rebuild('cmp', 'all');
    expect(report.warnings.join('\n')).toContain('orphan');
    expect(report.checked).toBe(4);
    expect(db.prepare("SELECT count(*) AS n FROM memory_fts WHERE memory_id='unknown'").get()?.n).toBe(1);
  });

  it.each(['embeddings', 'all'] as const)('reports and retains Memory and Chunk vector cross-company bindings in %s scope', async scope => {
    const { db } = setup(true); const provider = new ControlledProvider(descriptor); const indexes = manager(db, provider);
    db.prepare('INSERT INTO companies VALUES(?,?,?,?,?)').run('other', 'Other Company', '[]', '2026', '2026');
    db.prepare(`INSERT INTO memories(memory_id,company_id,memory_category,memory_type,topic_key,title,file_path,source_refs_json,version,created_at,updated_at,content_hash)
      VALUES('other_mem','other','company_profile','company_fact','main_business','Other','companies/other/memories/other_mem.md','[{"type":"context_message","context_id":"other_ctx","message_id":"other_msg"}]',1,'2026','2026',?)`).run('e'.repeat(64));
    db.prepare(`INSERT INTO documents(document_id,company_id,filename,document_type,original_path,file_sha256,parse_status,uploaded_at)
      VALUES('other_doc','other','other.md','annual_report','companies/other/documents/originals/other_doc.bin',?,'completed','2026')`).run('f'.repeat(64));
    db.prepare('INSERT INTO document_chunks(chunk_id,document_id,chunk_index,content,chunk_hash) VALUES(?,?,?,?,?)').run('other_chk', 'other_doc', 0, 'Other content', 'a'.repeat(64));
    const runtime = JSON.stringify({ runtime: descriptor.runtime, dimensions: descriptor.dimensions, document_recipe: descriptor.document_recipe, query_recipe: descriptor.query_recipe });
    db.prepare(`INSERT INTO memory_embeddings(embedding_id,memory_id,embedding_model,embedding_dim,embedding_vector,input_hash,created_at,company_id,memory_version,content_hash,recipe_version,model_revision,runtime_config)
      VALUES('orphan_memory_vector','other_mem',?,?,?,?,'2026','cmp',1,?,'test',?,?)`).run(descriptor.model, 2, encodeEmbedding([0.6, 0.8]), 'b'.repeat(64), 'c'.repeat(64), descriptor.revision, runtime);
    db.prepare(`INSERT INTO document_chunk_embeddings(embedding_id,chunk_id,embedding_model,embedding_dim,embedding_vector,input_hash,created_at,company_id,document_id,chunk_index,chunk_hash,recipe_version,model_revision,runtime_config)
      VALUES('orphan_chunk_vector','other_chk',?,?,?,?,'2026','cmp','other_doc',0,?,'test',?,?)`).run(descriptor.model, 2, encodeEmbedding([0.6, 0.8]), 'b'.repeat(64), 'c'.repeat(64), descriptor.revision, runtime);
    const report = await indexes.rebuild('cmp', scope);
    expect(report.warnings.join('\n')).toContain('other_mem');
    expect(report.warnings.join('\n')).toContain('other_chk');
    expect(report.available).toBe(scope === 'all' ? 4 : 2);
    expect(db.prepare("SELECT count(*) AS n FROM memory_embeddings WHERE embedding_id='orphan_memory_vector'").get()?.n).toBe(1);
    expect(db.prepare("SELECT count(*) AS n FROM document_chunk_embeddings WHERE embedding_id='orphan_chunk_vector'").get()?.n).toBe(1);
  });

  it('counts completed Document FTS separately from a failed vector transaction', async () => {
    const { db } = setup(true); const provider = new ControlledProvider(descriptor); const indexes = manager(db, provider);
    db.exec("CREATE TRIGGER fail_chunk_embedding BEFORE INSERT ON document_chunk_embeddings BEGIN SELECT RAISE(ABORT,'controlled chunk vector failure'); END");
    expect(await indexes.syncDocument('cmp', 'doc', 'all')).toMatchObject({ checked: 2, rebuilt: 1, available: 1, error: { code: 'INCONSISTENT_STORAGE' } });
    db.exec('DROP TRIGGER fail_chunk_embedding');
    expect(await indexes.syncDocument('cmp', 'doc', 'all')).toMatchObject({ checked: 2, rebuilt: 1, available: 2, warnings: [] });
  });

  it('stops on real shared FTS corruption instead of repairing other companies implicitly', async () => {
    const root = await temporaryDirectory('memory-fts-corruption-');
    const filename = join(root, 'memory.db');
    const { db } = setup(false, filename); const provider = new ControlledProvider(descriptor); const indexes = manager(db, provider);
    await indexes.syncMemory('cmp', 'mem', 1, 'fts');
    const segment = db.prepare('SELECT id,block FROM memory_fts_data WHERE length(block)>0 ORDER BY length(block) DESC LIMIT 1').get();
    if (!segment || typeof segment.id !== 'number' || !(segment.block instanceof Uint8Array)) throw new Error('Expected a real FTS segment');
    const original = Buffer.from(segment.block);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.close(); databases.splice(databases.indexOf(db), 1);
    const bytes = await readFile(filename);
    const offset = bytes.indexOf(original);
    if (offset < 0 || bytes.lastIndexOf(original) !== offset) throw new Error('FTS segment must have one unambiguous on-disk occurrence');
    const damaged = randomBytes(original.byteLength);
    damaged.copy(bytes, offset);
    await writeFile(filename, bytes);

    const reopened = openStorageDatabase(filename); databases.push(reopened);
    const report = await manager(reopened, provider).rebuild('cmp', 'fts');
    expect(report).toMatchObject({ checked: 0, available: 0, error: { code: 'INCONSISTENT_STORAGE' } });
    expect(report.warnings.join('\n')).toContain('integrity');
    const persisted = reopened.prepare('SELECT block FROM memory_fts_data WHERE id=?').get(segment.id)?.block;
    if (!(persisted instanceof Uint8Array)) throw new Error('Missing corrupted segment');
    expect(Buffer.from(persisted).equals(damaged)).toBe(true);
  });
  it.each(['memory', 'chunk'] as const)('rejects legal unit BLOB substitution and regenerates %s', async kind => {
    const { db } = setup(true); const provider = new ControlledProvider(descriptor); const indexes = manager(db, provider);
    const sync = () => kind === 'memory' ? indexes.syncMemory('cmp','mem',1,'embeddings') : indexes.syncDocument('cmp','doc','embeddings');
    await sync(); const calls = provider.calls;
    const table = kind === 'memory' ? 'memory_embeddings' : 'document_chunk_embeddings';
    db.prepare(`UPDATE ${table} SET embedding_vector=?`).run(encodeEmbedding([0.8,0.6]));
    if(kind === 'memory') expect(await indexes.readBoundEmbedding(binding(memory(),provider))).toBeNull();
    provider.fail = true;
    expect(await sync()).toMatchObject({available:0,error:{code:'MODEL_UNAVAILABLE'}});
    provider.fail = false;
    expect(await sync()).toMatchObject({rebuilt:1,available:1});
    expect(provider.calls).toBeGreaterThan(calls);
    expect(await sync()).toMatchObject({rebuilt:0,available:1});
  });
  it('rejects retained V1 after V2 publication and failed synchronization', async () => {
    const {db,saveMemory}=setup(); const provider=new ControlledProvider(descriptor); let current=memory();
    const indexes=new IndexManager({db,provider,readMemory:async()=>current,readDocument:async()=>document()});
    await indexes.syncMemory('cmp','mem',1,'all');
    expect(await indexes.readCurrentFts('cmp','mem',1)).not.toBeNull();
    current=memory(2,'V2 changed content [S1]');saveMemory(current);provider.fail=true;
    await indexes.syncMemory('cmp','mem',2,'embeddings');
    expect(await indexes.readBoundEmbedding(binding(memory(),provider))).toBeNull();
    expect(await indexes.readBoundEmbedding(binding(current,provider))).toBeNull();
    expect(await indexes.readCurrentFts('cmp','mem',1)).toBeNull();
    expect(await indexes.readCurrentFts('cmp','mem',2)).toBeNull();
  });

  it.each(['memory','chunk'] as const)('rejects swapped %s vectors and unsigned legacy rows', async kind => {
    const {db,saveMemory}=setup(true); const first=memory(); const second=structuredClone(first);
    second.snapshot.memory_id='mem2';second.snapshot.metadata.memory_id='mem2';second.snapshot.body='second [S1]';saveMemory(second);
    const doc=document();doc.chunks.push({...doc.chunks[0]!,chunk_id:'chk2',chunk_index:1,content:'second'});
    db.prepare('INSERT INTO document_chunks(chunk_id,document_id,chunk_index,content,chunk_hash) VALUES(?,?,?,?,?)').run('chk2','doc',1,'second',doc.chunks[1]!.chunk_hash);
    const provider=new ControlledProvider(descriptor);
    provider.embed=async texts=>{provider.calls++;if(provider.fail)throw new Error('offline');return texts.map(t=>t.includes('second')?[4,3]:[3,4]);};
    const indexes=new IndexManager({db,provider,readMemory:async(_c,id)=>id==='mem'?first:second,readDocument:async()=>doc});
    const sync=async()=>kind==='chunk'?indexes.syncDocument('cmp','doc','embeddings'):Promise.all(['mem','mem2'].map(id=>indexes.syncMemory('cmp',id,1,'embeddings')));
    await sync();
    const table=kind==='memory'?'memory_embeddings':'document_chunk_embeddings';
    const rows=db.prepare(`SELECT embedding_id,embedding_vector FROM ${table} ORDER BY embedding_id`).all();
    db.prepare(`UPDATE ${table} SET embedding_vector=? WHERE embedding_id=?`).run(rows[1]!.embedding_vector!,rows[0]!.embedding_id!);
    db.prepare(`UPDATE ${table} SET embedding_vector=? WHERE embedding_id=?`).run(rows[0]!.embedding_vector!,rows[1]!.embedding_id!);
    provider.fail=true;
    for(const result of [await sync()].flat())expect(result).toMatchObject({available:0,error:{code:'MODEL_UNAVAILABLE'}});
    provider.fail=false;await sync();const calls=provider.calls;await sync();expect(provider.calls).toBe(calls);
    db.exec(`UPDATE ${table} SET vector_digest=NULL`);provider.fail=true;
    for(const result of [await sync()].flat())expect(result.available).toBe(0);
    expect(db.prepare(`SELECT vector_digest FROM ${table}`).get()?.vector_digest).toBeNull();
    provider.fail=false;await sync();expect(provider.calls).toBeGreaterThan(calls);
  });

  it.each(['memory','chunk'] as const)('rolls back %s vector replacement during INSERT and rebuilds after fault removal', async kind => {
    const {db}=setup(true); const provider=new ControlledProvider(descriptor); const authority=memory(); const indexes=manager(db,provider,authority);
    const table=kind==='memory'?'memory_embeddings':'document_chunk_embeddings';
    const before={memories:db.prepare('SELECT * FROM memories').all(),events:db.prepare('SELECT * FROM memory_events').all(),authority:structuredClone(authority)};
    const wrong=encodeEmbedding([0.8,0.6]).toString('hex');
    db.exec(`CREATE TRIGGER corrupt_vector AFTER INSERT ON ${table} BEGIN UPDATE ${table} SET embedding_vector=X'${wrong}' WHERE embedding_id=NEW.embedding_id; END`);
    const sync=()=>kind==='memory'?indexes.syncMemory('cmp','mem',1,'embeddings'):indexes.syncDocument('cmp','doc','embeddings');
    expect(await sync()).toMatchObject({available:0,rebuilt:0,error:{code:'INCONSISTENT_STORAGE'}});
    expect(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n).toBe(0);
    db.exec('DROP TRIGGER corrupt_vector');
    expect(await sync()).toMatchObject({available:1,rebuilt:1,warnings:[]});
    const row=db.prepare(`SELECT embedding_vector,vector_digest FROM ${table}`).get()!;
    expect(Buffer.from(row.embedding_vector as Uint8Array)).toEqual(encodeEmbedding([0.6,0.8]));
    expect(row.vector_digest).toMatch(/^[a-f0-9]{64}$/);
    expect(db.prepare('SELECT * FROM memories').all()).toEqual(before.memories);
    expect(db.prepare('SELECT * FROM memory_events').all()).toEqual(before.events);
    expect(authority).toEqual(before.authority);
  });

});

describe('authorized FTS ranking adapter', () => {
  it('returns actual SQLite scores within verified candidate rows using company aliases', async () => {
    const { db, saveMemory } = setup();
    const a = memory(1, '示例机器人股份有限公司 alpha alpha。[S1]');
    const b = memory(1, '示例机器人股份有限公司 beta。[S1]');
    b.snapshot.memory_id = b.snapshot.metadata.memory_id = 'memB';
    saveMemory(a); saveMemory(b);
    const indexes = new IndexManager({ db, provider: undefined, readMemory: async (_, id) => structuredClone(id === 'mem' ? a : b), readDocument: async () => document() });
    await indexes.syncMemory('cmp', 'mem', 1, 'fts');
    await indexes.syncMemory('cmp', 'memB', 1, 'fts');
    db.prepare("INSERT INTO memory_fts SELECT 'other',memory_id,memory_version,content_hash,input_hash,recipe_version,title,topic_label,body FROM memory_fts WHERE memory_id='mem'").run();
    const query = safeMatch('示例机器人股份有限公司', ['示例机器人股份有限公司']);
    const expected = db.prepare('SELECT memory_id,memory_version AS version,bm25(memory_fts) AS score FROM memory_fts WHERE company_id=? AND memory_fts MATCH ? ORDER BY score,memory_id COLLATE BINARY,version').all('cmp',query).map(row => ({...row}));
    expect(await indexes.rankCurrentFts('cmp', [b.snapshot,a.snapshot], '示例机器人股份有限公司')).toEqual({ matches: expected, missing: [] });
    expect((await indexes.rankCurrentFts('cmp', [b.snapshot], '示例机器人股份有限公司')).matches).toEqual(expected.filter(row => row.memory_id === 'memB'));
    expect(await indexes.rankCurrentFts('cmp', [a.snapshot], '!!')).toEqual({matches: [], missing: []});
    db.prepare("UPDATE memory_fts SET body='damaged' WHERE company_id='cmp' AND memory_id='mem'").run();
    expect(await indexes.rankCurrentFts('cmp', [a.snapshot], 'alpha')).toEqual({matches: [],missing: ['mem']});
  });

  it('rejects mismatched authority and never borrows a current row for historical candidates', async () => {
    const { db, saveMemory } = setup(); const current = memory(2); saveMemory(current);
    const indexes = manager(db, undefined, current);
    await indexes.syncMemory('cmp','mem',2,'fts');
    expect(await indexes.rankCurrentFts('cmp',[memory().snapshot],'机器人')).toEqual({matches: [],missing: ['mem']});
    await expect(indexes.rankCurrentFts('other',[current.snapshot],'机器人')).rejects.toThrow();
    await expect(indexes.rankCurrentFts('cmp',[{...current.snapshot,body:'forged'}],'机器人')).rejects.toThrow();
  });

  it('explains unavailable vector bindings without returning unverified vectors', async () => {
    const { db } = setup(); const provider = new ControlledProvider(descriptor); const indexes = manager(db,provider);
    const value = binding(memory(),provider);
    expect(indexes.explainUnavailableEmbedding(value)).toBe('missing');
    await indexes.syncMemory('cmp','mem',1,'embeddings');
    expect(indexes.explainUnavailableEmbedding({...value,descriptor:{...descriptor,revision:'b'.repeat(40)}})).toBe('binding_mismatch');
    db.prepare('UPDATE memory_embeddings SET vector_digest=?').run('f'.repeat(64));
    expect(indexes.explainUnavailableEmbedding(value)).toBe('integrity_failure');
  });

  it('propagates FTS SQL failures rather than reporting missing candidate indexes', async () => {
    const { db } = setup(); const indexes = manager(db,undefined);
    db.exec('DROP TABLE memory_fts');
    await expect(indexes.rankCurrentFts('cmp',[memory().snapshot],'机器人')).rejects.toThrow();
  });
});
