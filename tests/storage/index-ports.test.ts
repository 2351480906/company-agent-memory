import { IndexManager } from '../../src/storage/indexes.js';
import { indexInputHash } from '../../src/storage/embeddings.js';
import { memoryIndexText } from '../../src/storage/index-text.js';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SourceStorage } from '../../src/storage/source-store.js';
import { openStorageDatabase } from '../../src/storage/database.js';
import type { EmbeddingDescriptor, EmbeddingProvider } from '../../src/providers/embedding.js';
import type * as c from '../../src/domain/contracts.js';
import { RetrievalService } from '../../src/retrieval/service.js';
import { temporaryDirectory } from './temp-dir.js';

const stores: SourceStorage[] = [];
afterEach(() => { for (const store of stores.splice(0)) store.close(); vi.useRealTimers(); });
const descriptor: EmbeddingDescriptor = {
  model: 'Qwen/Qwen3-Embedding-0.6B', revision: 'c'.repeat(40), runtime: 'controlled-port-test-v1', dimensions: 2,
  document_recipe: 'qwen3-document-plain-v1', query_recipe: 'qwen3-query-instruct-v1',
};
class ControlledProvider implements EmbeddingProvider {
  calls = 0;
  readonly descriptor: EmbeddingDescriptor;
  constructor(value: EmbeddingDescriptor = descriptor) { this.descriptor = value; }
  async embed(texts: readonly string[]): Promise<readonly number[][]> {
    this.calls++;
    return texts.map(() => [3, 4]);
  }
}
const auth: c.AuthContext = { principal_id: 'agent_001', actor_type: 'system', authorized_company_ids: ['cmp_001'], capabilities: ['read', 'write', 'rebuild_indexes'] };
const header = { request_id: 'req', subject: { type: 'company' as const, id: 'cmp_001' }, auth };

async function setup(provider?: EmbeddingProvider) {
  const root = await temporaryDirectory('memory-index-ports-');
  const db = openStorageDatabase(join(root, 'memory.db'));
  db.exec("INSERT INTO companies VALUES('cmp_001','示例公司','[\"示例机器人股份有限公司\"]','2026','2026'); INSERT INTO companies VALUES('cmp_002','other','[]','2026','2026')");
  const store = await SourceStorage.open(root, db, provider ? { embeddingProvider: provider } : {}); stores.push(store);
  const source = await store.appendContext({ ...header, operation_id: 'op_source', session_id: 'session', source_type: 'research_record', messages: [{ message_id: 'msg', role: 'user', body: 'synthetic robotics evidence', occurred_at: '2026-01-01T00:00:00.000Z', source_refs: [] }] });
  if (source.status !== 'OK') throw new Error('Expected source');
  const ref = { type: 'context_message' as const, context_id: source.data.context_id, message_id: 'msg' };
  const input: c.CommitMemoryInput = {
    ...header, operation_id: 'op_add', retrieval_status: 'NO_MATCH',
    proposal: { action: 'ADD', subtype: 'new', target_memory_id: null, expected_version: null, change_reason: 'synthetic', evidence_refs: [ref], proposed_memory: { memory_category: 'company_profile', memory_type: 'company_fact', topic_key: 'main_business', title: '主营业务', body: '主营机器人业务。[S1]', source_refs: [ref], related_memory_ids: [] } },
  };
  return { root, db, store, input, ref };
}
const rebuild = { ...header, scope: 'all' as const };

describe('Storage index ports and publication completion', () => {
  it('enforces subject, company, capability and schema order with zero index writes', async () => {
    const { store, db } = await setup(new ControlledProvider());
    expect(await Reflect.apply(store.rebuildIndexes, store, [{ ...rebuild, subject: { type: 'user', id: 'usr' }, scope: 'invalid' }])).toMatchObject({ status: 'UNSUPPORTED_SUBJECT' });
    expect(await store.rebuildIndexes({ ...rebuild, subject: { type: 'company', id: 'cmp_002' } })).toMatchObject({ status: 'FORBIDDEN' });
    expect(await store.rebuildIndexes({ ...rebuild, auth: { ...auth, capabilities: ['read', 'write'] } })).toMatchObject({ status: 'FORBIDDEN' });
    expect(await Reflect.apply(store.rebuildIndexes, store, [{ ...rebuild, scope: 'invalid' }])).toMatchObject({ status: 'INVALID_INPUT' });
    expect(db.prepare('SELECT count(*) AS n FROM memory_fts').get()?.n).toBe(0);
    expect(db.prepare('SELECT count(*) AS n FROM document_fts').get()?.n).toBe(0);
  });

  it('distinguishes empty, FTS-only, partial and model-unavailable rebuilds', async () => {
    const { store, input } = await setup();
    expect(await store.rebuildIndexes(rebuild)).toMatchObject({ status: 'OK', data: { checked: 0, rebuilt: 0, warnings: [] } });
    expect(await store.commitMemory(input)).toMatchObject({ status: 'PARTIAL', data: { recovery: 'indexes_pending' }, error: { code: 'MODEL_UNAVAILABLE' } });
    expect(await store.rebuildIndexes({ ...rebuild, scope: 'fts' })).toMatchObject({ status: 'OK', data: { checked: 1, rebuilt: 0, warnings: [] } });
    expect(await store.rebuildIndexes(rebuild)).toMatchObject({ status: 'PARTIAL', data: { checked: 2, rebuilt: 0, warnings: [expect.stringContaining('model not configured')] } });
    expect(await store.rebuildIndexes({ ...rebuild, scope: 'embeddings' })).toMatchObject({ status: 'ERROR', error: { code: 'MODEL_UNAVAILABLE' } });
  });

  it('derives OK only after current FTS and vector readiness without rewriting the Writer receipt', async () => {
    const provider = new ControlledProvider(); const { store, db, input } = await setup(provider);
    const first = await store.commitMemory(input);
    expect(first).toMatchObject({ status: 'OK', data: { outcome: 'committed', version: 1, recovery: 'none' } });
    expect(await store.commitMemory(input)).toMatchObject({ status: 'OK', data: { outcome: 'replayed', version: 1, recovery: 'none' } });
    expect(provider.calls).toBe(1);
    expect(db.prepare('SELECT count(*) AS n FROM memory_fts').get()?.n).toBe(1);
    expect(db.prepare('SELECT memory_version FROM memory_embeddings').get()?.memory_version).toBe(1);
    const stored = JSON.parse(String(db.prepare('SELECT receipt_json FROM memory_operations WHERE operation_id=?').get(input.operation_id)?.receipt_json));
    expect(stored).toMatchObject({ status: 'PARTIAL', data: { recovery: 'indexes_pending' } });
    expect(db.prepare('SELECT count(*) AS n FROM memory_events').get()?.n).toBe(1);
  });

  it('converts PARTIAL to replayed OK after reopening with a provider, without new history', async () => {
    const { root, db, store, input } = await setup();
    const first = await store.commitMemory(input);
    if (first.status !== 'PARTIAL' || first.data.outcome === 'skipped') throw new Error('Expected published Memory');
    const before = db.prepare('SELECT * FROM memory_events').get();
    store.close();
    const provider = new ControlledProvider();
    const reopenedDb = openStorageDatabase(join(root, 'memory.db'));
    const reopened = await SourceStorage.open(root, reopenedDb, { embeddingProvider: provider }); stores.push(reopened);
    expect(await reopened.commitMemory(input)).toMatchObject({ status: 'OK', data: { operation_id: input.operation_id, outcome: 'replayed', version: 1, recovery: 'none' } });
    expect(reopenedDb.prepare('SELECT * FROM memory_events').get()).toEqual(before);
    expect(reopenedDb.prepare('SELECT count(*) AS n FROM memory_events').get()?.n).toBe(1);
    expect(provider.calls).toBe(1);
  });

  it('keeps old operation replay PARTIAL after v2 instead of borrowing the current index', async () => {
    const provider = new ControlledProvider(); const { store, db, input } = await setup(provider);
    if (input.proposal.action !== 'ADD') throw new Error('Expected ADD fixture');
    const first = await store.commitMemory(input);
    if (first.status !== 'OK' || first.data.outcome === 'skipped') throw new Error('Expected ADD');
    const update: c.CommitMemoryInput = { ...input, operation_id: 'op_update', retrieval_status: 'OK', proposal: { ...input.proposal, action: 'UPDATE', subtype: 'refine', target_memory_id: first.data.memory_id, expected_version: 1 } };
    expect(await store.commitMemory(update)).toMatchObject({ status: 'OK', data: { version: 2, recovery: 'none' } });
    expect(provider.calls).toBe(1);
    expect(await store.commitMemory(input)).toMatchObject({ status: 'PARTIAL', data: { operation_id: input.operation_id, outcome: 'replayed', version: 1, recovery: 'indexes_pending' } });
    expect(db.prepare('SELECT memory_version FROM memory_fts').get()?.memory_version).toBe(2);
    expect(db.prepare('SELECT memory_version FROM memory_embeddings').get()?.memory_version).toBe(2);
    expect(db.prepare('SELECT count(*) AS n FROM memory_events').get()?.n).toBe(2);
  });

  it('never calls the model for SKIP', async () => {
    const provider = new ControlledProvider(); const { store, input } = await setup(provider);
    const skip: c.CommitMemoryInput = { ...input, proposal: { action: 'SKIP', subtype: 'low_value', target_memory_id: null, expected_version: null, change_reason: 'low value', evidence_refs: [] } };
    expect(await store.commitMemory(skip)).toMatchObject({ status: 'OK', data: { outcome: 'skipped' } });
    expect(provider.calls).toBe(0);
  });

  it('synchronizes parsed document chunks on ingest and replay without changing the parsing receipt', async () => {
    const provider = new ControlledProvider(); const { store, db } = await setup(provider);
    const content = new TextEncoder().encode('公司收到监管问询，主营新能源汽车业务。');
    const input = { ...header, operation_id: 'op_doc', file: { filename: 'report.md', content, sha256: createHash('sha256').update(content).digest('hex') }, metadata: { document_type: 'annual_report' as const, published_at: null, report_period: '2025' as const } };
    const first = await store.ingestDocument(input);
    expect(first).toMatchObject({ status: 'OK', data: { parse_status: 'completed', reused: false } });
    expect(provider.calls).toBe(1);
    expect(db.prepare('SELECT count(*) AS n FROM document_fts').get()?.n).toBe(1);
    expect(db.prepare('SELECT count(*) AS n FROM document_chunk_embeddings').get()?.n).toBe(1);
    expect(await store.ingestDocument(input)).toMatchObject({ status: 'OK', data: { reused: true } });
    expect(await store.ingestDocument({ ...input, operation_id: 'op_doc_alias', file: { ...input.file, filename: 'alias.txt' } })).toMatchObject({ status: 'OK', data: { reused: true } });
    expect(provider.calls).toBe(1);
  });

  it('isolates vectors across private-to-cloud and cloud-generation switches, then rebuilds without formal writes', async () => {
    const localDescriptor: EmbeddingDescriptor = { ...descriptor, revision: 'private-qwen-generation-1' };
    const local = new ControlledProvider(localDescriptor);
    const { root, db, store, input } = await setup(local);
    const committed = await store.commitMemory(input);
    if (committed.status !== 'OK' || committed.data.outcome === 'skipped') throw new Error('Expected Memory publication');
    const content = new TextEncoder().encode('合成机器人资料，主营机器人业务。');
    const document = await store.ingestDocument({
      ...header, operation_id: 'op_switch_document',
      file: { filename: 'switch.md', content, sha256: createHash('sha256').update(content).digest('hex') },
      metadata: { document_type: 'annual_report', published_at: null, report_period: '2025' },
    });
    expect(document).toMatchObject({ status: 'OK', data: { parse_status: 'completed' } });
    const events = db.prepare('SELECT * FROM memory_events ORDER BY rowid').all();
    const memory = db.prepare('SELECT * FROM memories ORDER BY memory_id').all();
    const markdownPath = String(db.prepare('SELECT file_path FROM memories WHERE memory_id=?').get(committed.data.memory_id)?.file_path);
    const markdown = await readFile(join(root, markdownPath));
    expect(db.prepare('SELECT count(*) AS n FROM memory_embeddings WHERE model_revision=?').get(localDescriptor.revision)?.n).toBe(1);
    expect(db.prepare('SELECT count(*) AS n FROM document_chunk_embeddings WHERE model_revision=?').get(localDescriptor.revision)?.n).toBe(1);

    store.close();
    const cloudDescriptor = (revision: string): EmbeddingDescriptor => ({
      model: 'text-embedding-v4', revision, runtime: 'dashscope', dimensions: 2,
      document_recipe: 'qwen3-document-plain-v1', query_recipe: 'qwen3-query-instruct-v1',
    });
    const cloudOne = new ControlledProvider(cloudDescriptor('provider-generation-1'));
    const cloudDb = openStorageDatabase(join(root, 'memory.db'));
    const cloudStore = await SourceStorage.open(root, cloudDb, { embeddingProvider: cloudOne }); stores.push(cloudStore);
    const retrieval = new RetrievalService(cloudStore);
    const filterResult = await retrieval.buildRetrievalFilter({ ...header, mode: 'read', query_text: '机器人', as_of: null, read_scope: 'focused', explicit_conditions: {} });
    if (filterResult.status !== 'OK') throw new Error(JSON.stringify(filterResult));
    const beforeCloudRebuild = await retrieval.retrieveForRead({ ...header, filter: filterResult.data });
    expect(beforeCloudRebuild).toMatchObject({ status: 'PARTIAL', data: { diagnostics: { fallback_steps: expect.arrayContaining(['vector_unavailable']) } } });
    expect(cloudOne.calls).toBe(1); // Current query embedding only; no old Memory/Chunk vectors matched.
    expect(await cloudStore.rebuildIndexes({ ...rebuild, scope: 'embeddings' })).toMatchObject({ status: 'OK', data: { checked: 2, rebuilt: 2 } });
    expect(cloudOne.calls).toBe(3);
    expect(cloudDb.prepare('SELECT DISTINCT model_revision FROM memory_embeddings').all()).toEqual([{ model_revision: 'provider-generation-1' }]);
    expect(cloudDb.prepare('SELECT DISTINCT model_revision FROM document_chunk_embeddings').all()).toEqual([{ model_revision: 'provider-generation-1' }]);
    const afterCloudRebuild = await retrieval.retrieveForRead({ ...header, filter: filterResult.data });
    expect(afterCloudRebuild.status).toBe('OK');

    cloudStore.close();
    const cloudTwo = new ControlledProvider(cloudDescriptor('provider-generation-2'));
    const nextDb = openStorageDatabase(join(root, 'memory.db'));
    const nextStore = await SourceStorage.open(root, nextDb, { embeddingProvider: cloudTwo }); stores.push(nextStore);
    const nextRetrieval = new RetrievalService(nextStore);
    const beforeGenerationRebuild = await nextRetrieval.retrieveForRead({ ...header, filter: filterResult.data });
    expect(beforeGenerationRebuild).toMatchObject({ status: 'PARTIAL', data: { diagnostics: { fallback_steps: expect.arrayContaining(['vector_unavailable']) } } });
    expect(cloudTwo.calls).toBe(1); // Query only; generation 1 vectors are not reused.
    expect(await nextStore.rebuildIndexes({ ...rebuild, scope: 'embeddings' })).toMatchObject({ status: 'OK', data: { checked: 2, rebuilt: 2 } });
    expect(cloudTwo.calls).toBe(3);
    expect(nextDb.prepare('SELECT DISTINCT model_revision FROM memory_embeddings').all()).toEqual([{ model_revision: 'provider-generation-2' }]);
    expect(nextDb.prepare('SELECT DISTINCT model_revision FROM document_chunk_embeddings').all()).toEqual([{ model_revision: 'provider-generation-2' }]);
    expect(nextDb.prepare('SELECT * FROM memory_events ORDER BY rowid').all()).toEqual(events);
    expect(nextDb.prepare('SELECT * FROM memories ORDER BY memory_id').all()).toEqual(memory);
    expect(await readFile(join(root, markdownPath))).toEqual(markdown);
  });

  it('rebuilds missing indexes without changing Markdown, versions, publication times or history', async () => {
    const provider = new ControlledProvider(); const { root, db, store, input } = await setup(provider);
    const first = await store.commitMemory(input);
    if (first.status !== 'OK' || first.data.outcome === 'skipped') throw new Error('Expected ADD');
    const path = String(db.prepare('SELECT file_path FROM memories').get()?.file_path);
    const markdown = await readFile(join(root, path));
    const before = {
      memory: db.prepare('SELECT * FROM memories').get(), events: db.prepare('SELECT * FROM memory_events').all(), operations: db.prepare('SELECT * FROM memory_operations').all(),
    };
    db.exec('DELETE FROM memory_fts; DELETE FROM memory_embeddings');
    expect(await store.rebuildIndexes(rebuild)).toMatchObject({ status: 'OK', data: { checked: 2, rebuilt: 2, warnings: [] } });
    expect(await readFile(join(root, path))).toEqual(markdown);
    expect(db.prepare('SELECT * FROM memories').get()).toEqual(before.memory);
    expect(db.prepare('SELECT * FROM memory_events').all()).toEqual(before.events);
    expect(db.prepare('SELECT * FROM memory_operations').all()).toEqual(before.operations);
  });

  it('keeps scopes independent and refuses to repair a damaged authoritative Memory from its old index', async () => {
    const provider = new ControlledProvider(); const { root, db, store, input } = await setup(provider);
    const first = await store.commitMemory(input);
    if (first.status !== 'OK' || first.data.outcome === 'skipped') throw new Error('Expected ADD');
    db.exec('DELETE FROM memory_fts; DELETE FROM memory_embeddings');
    expect(await store.rebuildIndexes({ ...rebuild, scope: 'embeddings' })).toMatchObject({ status: 'OK', data: { checked: 1, rebuilt: 1 } });
    expect(db.prepare('SELECT count(*) AS n FROM memory_fts').get()?.n).toBe(0);
    db.exec('DELETE FROM memory_embeddings');
    expect(await store.rebuildIndexes({ ...rebuild, scope: 'fts' })).toMatchObject({ status: 'OK', data: { checked: 1, rebuilt: 1 } });
    expect(db.prepare('SELECT count(*) AS n FROM memory_embeddings').get()?.n).toBe(0);
    const path = String(db.prepare('SELECT file_path FROM memories').get()?.file_path);
    await writeFile(join(root, path), 'damaged authoritative bytes');
    expect(await store.rebuildIndexes(rebuild)).toMatchObject({ status: 'ERROR', error: { code: 'INCONSISTENT_STORAGE' } });
    expect(await readFile(join(root, path), 'utf8')).toBe('damaged authoritative bytes');
    expect(db.prepare('SELECT count(*) AS n FROM memory_fts').get()?.n).toBe(1);
  });

  it('keeps publication intact across an FTS schema fault and recovers the same operation', async () => {
    const provider = new ControlledProvider(); const { root, db, store, input } = await setup(provider);
    db.exec('ALTER TABLE memory_fts RENAME TO memory_fts_fault');
    const first = await store.commitMemory(input);
    expect(first).toMatchObject({ status: 'PARTIAL', data: { outcome: 'committed', recovery: 'indexes_pending' }, error: { code: 'INCONSISTENT_STORAGE' } });
    expect(provider.calls).toBe(0);
    const event = db.prepare('SELECT * FROM memory_events').get();
    const path = String(db.prepare('SELECT file_path FROM memories').get()?.file_path);
    const markdown = await readFile(join(root, path));
    db.exec('ALTER TABLE memory_fts_fault RENAME TO memory_fts');
    expect(await store.commitMemory(input)).toMatchObject({ status: 'OK', data: { outcome: 'replayed', version: 1, recovery: 'none' } });
    expect(db.prepare('SELECT * FROM memory_events').get()).toEqual(event);
    expect(await readFile(join(root, path))).toEqual(markdown);
  });

  it('preserves completed FTS counts when the vector transaction fails, then recovers idempotently', async () => {
    const provider = new ControlledProvider(); const { db, store, input } = await setup(provider);
    db.exec("CREATE TRIGGER fail_memory_embedding BEFORE INSERT ON memory_embeddings BEGIN SELECT RAISE(ABORT,'controlled vector failure'); END");
    expect(await store.commitMemory(input)).toMatchObject({ status: 'PARTIAL', data: { recovery: 'indexes_pending' }, error: { code: 'INCONSISTENT_STORAGE' } });
    expect(db.prepare('SELECT count(*) AS n FROM memory_fts').get()?.n).toBe(1);
    expect(db.prepare('SELECT count(*) AS n FROM memory_embeddings').get()?.n).toBe(0);
    expect(await store.rebuildIndexes(rebuild)).toMatchObject({ status: 'PARTIAL', data: { checked: 2, rebuilt: 0 } });
    const event = db.prepare('SELECT * FROM memory_events').get();
    db.exec('DROP TRIGGER fail_memory_embedding');
    expect(await store.commitMemory(input)).toMatchObject({ status: 'OK', data: { outcome: 'replayed', recovery: 'none' } });
    expect(await store.commitMemory(input)).toMatchObject({ status: 'OK', data: { outcome: 'replayed', recovery: 'none' } });
    expect(db.prepare('SELECT * FROM memory_events').get()).toEqual(event);
    expect(provider.calls).toBe(3);
  });

  it('does not change historical as_of snapshots when indexes complete at a later controlled time', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-02-01T00:00:00.000Z'));
    const provider = new ControlledProvider(); const { db, store, input } = await setup(provider);
    const first = await store.commitMemory(input);
    if (first.status !== 'OK' || first.data.outcome === 'skipped') throw new Error('Expected ADD');
    const read = { ...header, memory_id: first.data.memory_id, as_of: '2026-02-01T00:00:00.000Z' };
    const before = await store.getMemory(read);
    const events = db.prepare('SELECT snapshot_json,changed_at FROM memory_events').all();
    db.exec('DELETE FROM memory_fts; DELETE FROM memory_embeddings');
    vi.setSystemTime(new Date('2026-03-01T00:00:00.000Z'));
    expect(await store.rebuildIndexes(rebuild)).toMatchObject({ status: 'OK', data: { rebuilt: 2 } });
    expect(await store.getMemory(read)).toEqual(before);
    expect(db.prepare('SELECT snapshot_json,changed_at FROM memory_events').all()).toEqual(events);
  });

  it('retains damaged sources and unknown files without indexing them as verified content', async () => {
    const provider = new ControlledProvider(); const { root, db, store } = await setup(provider);
    const content = new TextEncoder().encode('监管问询与机器人业务。');
    const ingested = await store.ingestDocument({ ...header, operation_id: 'op_damage_doc', file: { filename: 'source.md', content, sha256: createHash('sha256').update(content).digest('hex') }, metadata: { document_type: 'inquiry_letter', published_at: null, report_period: null } });
    if (ingested.status !== 'OK') throw new Error('Expected parsed Document');
    const original = String(db.prepare('SELECT original_path FROM documents').get()?.original_path);
    db.exec('DELETE FROM document_fts; DELETE FROM document_chunk_embeddings');
    await writeFile(join(root, original), 'damaged source bytes');
    await writeFile(join(root, 'companies/cmp_001/documents/unknown.txt'), 'unregistered bytes');
    expect(await store.rebuildIndexes(rebuild)).toMatchObject({ status: 'ERROR', error: { code: 'INCONSISTENT_STORAGE' } });
    expect(await readFile(join(root, original), 'utf8')).toBe('damaged source bytes');
    expect(await readFile(join(root, 'companies/cmp_001/documents/unknown.txt'), 'utf8')).toBe('unregistered bytes');
    expect(db.prepare('SELECT count(*) AS n FROM document_fts').get()?.n).toBe(0);
    expect(db.prepare('SELECT count(*) AS n FROM document_chunk_embeddings').get()?.n).toBe(0);
  });

  it('returns ERROR rather than a usable partial result for an orphan-only company rebuild', async () => {
    const { db, store } = await setup(new ControlledProvider());
    db.prepare(`INSERT INTO memory_fts(company_id,memory_id,memory_version,content_hash,input_hash,recipe_version,title,topic_label,body)
      VALUES('cmp_001','orphan_memory',1,?,?,'unknown','orphan','orphan','orphan')`).run('a'.repeat(64), 'b'.repeat(64));
    expect(await store.rebuildIndexes({ ...rebuild, scope: 'fts' })).toMatchObject({ status: 'ERROR', error: { code: 'INCONSISTENT_STORAGE' } });
    expect(db.prepare("SELECT count(*) AS n FROM memory_fts WHERE memory_id='orphan_memory'").get()?.n).toBe(1);
  });
  it('withholds both V1 and V2 indexes after real V2 publication with synchronization failures', async () => {
    const provider=new ControlledProvider(); const {store,db,input}=await setup(provider);
    const first=await store.commitMemory(input);if(first.status!=='OK'||first.data.outcome==='skipped')throw new Error('ADD');
    const id=first.data.memory_id;
    const v1=await store.getMemory({...header,memory_id:id});if(v1.status!=='OK')throw new Error('snapshot');
    // Force FTS preflight failure without changing authority or the retained V1 rows.
    const indexes=Reflect.get(store,'indexes') as IndexManager;
    const preflight=vi.spyOn(indexes,'syncMemory').mockResolvedValue({checked:0,available:0,rebuilt:0,warnings:['controlled'],error:{code:'INCONSISTENT_STORAGE',message:'controlled'}});
    if(input.proposal.action!=='ADD')throw new Error('ADD fixture');
    const update:c.CommitMemoryInput={...input,operation_id:'op_v2',retrieval_status:'OK',proposal:{...input.proposal,action:'UPDATE',subtype:'refine',target_memory_id:id,expected_version:1}};
    expect(await store.commitMemory(update)).toMatchObject({status:'PARTIAL',data:{version:2}});
    preflight.mockRestore();
    const v2=await store.getMemory({...header,memory_id:id});if(v2.status!=='OK')throw new Error('snapshot');
    for(const result of [v1,v2]){
      const snap=result.data.snapshot;
      expect(await indexes.readBoundEmbedding({company_id:'cmp_001',memory_id:id,version:snap.version,content_hash:snap.content_hash,input_hash:indexInputHash(memoryIndexText(snap.metadata,snap.body),'memory-title-topic-body-v1'),descriptor})).toBeNull();
      expect(await indexes.readCurrentFts('cmp_001',id,snap.version)).toBeNull();
    }
  });

});
