import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SourceStorage } from '../../src/storage/source-store.js';
import { openStorageDatabase } from '../../src/storage/database.js';
import { auth } from '../fixtures/contracts.js';
import { temporaryDirectory } from './temp-dir.js';

const stores: SourceStorage[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
});

async function setup() {
  const root = await temporaryDirectory('workbench-read-');
  const db = openStorageDatabase(join(root, 'memory.db'));
  db.exec("INSERT INTO companies VALUES('cmp_001','synthetic','[]','2026','2026'); INSERT INTO companies VALUES('cmp_002','synthetic2','[]','2026','2026')");
  const store = await SourceStorage.open(root, db);
  stores.push(store);
  return { root, db, store };
}

const readAuth: typeof auth = { ...auth, capabilities: ['read'] };
const header = { request_id: 'req_read', subject: { type: 'company' as const, id: 'cmp_001' }, auth: readAuth };
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

async function addDocument(store: SourceStorage, text = 'Synthetic company annual report.') {
  const content = Buffer.from(text);
  const result = await store.ingestDocument({
    ...header, auth,
    operation_id: 'op_document',
    file: { filename: 'annual-report.md', content, sha256: hash(content) },
    metadata: { document_type: 'annual_report', published_at: '2025-03-01T00:00:00.000Z', report_period: '2024' },
  });
  if (result.status !== 'OK') throw new Error('Expected document ingestion');
  return { document_id: result.data.document_id, chunk_id: result.data.chunk_ids[0]! };
}

async function addMemory(store: SourceStorage, ref: { type: 'document_chunk'; document_id: string; chunk_id: string }) {
  return store.commitMemory({
    ...header,
    auth,
    operation_id: 'op_memory_add',
    retrieval_status: 'NO_MATCH',
    proposal: {
      action: 'ADD', subtype: 'new', target_memory_id: null, expected_version: null,
      change_reason: 'Synthetic test memory', evidence_refs: [ref],
      proposed_memory: {
        memory_category: 'company_profile', memory_type: 'company_fact', topic_key: 'main_business',
        title: 'Main business', body: 'Synthetic company makes industrial sensors.[S1]', source_refs: [ref], related_memory_ids: [],
      },
    },
  });
}

describe('Storage-owned workbench reads', () => {
  it('marks the verified source catalog PARTIAL when a visible document is not parsed', async () => {
    const { store } = await setup();
    await addDocument(store);
    const bytes = Buffer.from('%PDF synthetic pending');
    const pending = await store.ingestDocument({
      ...header, auth, operation_id: 'op_pending_pdf',
      file: { filename: 'pending.pdf', content: bytes, sha256: hash(bytes) },
      metadata: { document_type: 'annual_report', published_at: null, report_period: '2025' },
    });
    expect(pending.status).toBe('PARTIAL');
    const result = await store.listCompanySources({ ...header, as_of: null });
    expect(result).toMatchObject({
      status: 'PARTIAL', error: { code: 'SOURCE_UNAVAILABLE' },
      data: { sources: [{ source_kind: 'document' }] },
    });
    if (result.status === 'PARTIAL') expect(result.data.sources).toHaveLength(1);
  });

  it('lists published event history only through the requested cutoff', async () => {
    const { store } = await setup();
    const start = Date.now() + 5_000;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(start);
    const ref = await addDocument(store);
    vi.setSystemTime(start + 5_000);
    const first = await addMemory(store, { type: 'document_chunk', ...ref });
    if (first.status !== 'PARTIAL' || first.data.outcome === 'skipped') throw new Error(`Expected published Memory: ${JSON.stringify(first)}`);
    const firstSnapshot = await store.getMemory({ ...header, memory_id: first.data.memory_id });
    if (firstSnapshot.status !== 'OK') throw new Error('Expected first Memory snapshot');
    const cutoff = firstSnapshot.data.snapshot.changed_at;

    vi.setSystemTime(start + 10_000);
    const second = await store.commitMemory({
      ...header, auth, operation_id: 'op_memory_update', retrieval_status: 'OK',
      proposal: {
        action: 'UPDATE', subtype: 'refine', target_memory_id: first.data.memory_id, expected_version: 1,
        change_reason: 'Synthetic refinement', evidence_refs: [{ type: 'document_chunk', ...ref }],
        proposed_memory: {
          memory_category: 'company_profile', memory_type: 'company_fact', topic_key: 'main_business',
          title: 'Main business', body: 'Synthetic company makes industrial sensors and controls.[S1]',
          source_refs: [{ type: 'document_chunk', ...ref }], related_memory_ids: [],
        },
      },
    });
    expect(second.status).toBe('PARTIAL');

    const historical = await store.listCompanyEvents({ ...header, as_of: cutoff });
    expect(historical).toMatchObject({ status: 'OK', data: { events: [{ action: 'ADD', to_version: 1 }] } });
    if (!('data' in historical) || !historical.data) throw new Error('Expected historical event list');
    expect(historical.data.events).toHaveLength(1);
    const current = await store.listCompanyEvents({ ...header, as_of: null });
    expect(current).toMatchObject({ status: 'OK', data: { events: [{ action: 'ADD', to_version: 1 }, { action: 'UPDATE', to_version: 2 }] } });
  });

  it('fails closed for historical events whose publication timestamp is unaudited', async () => {
    const { store, db } = await setup();
    const ref = await addDocument(store);
    const added = await addMemory(store, { type: 'document_chunk', ...ref });
    if (added.status !== 'PARTIAL' || added.data.outcome === 'skipped') throw new Error('Expected published Memory');
    const snapshot = await store.getMemory({ ...header, memory_id: added.data.memory_id });
    if (snapshot.status !== 'OK') throw new Error('Expected current snapshot');
    db.prepare("UPDATE memory_operations SET publication_scheme='legacy_v004' WHERE operation_id='op_memory_add'").run();
    expect(await store.listCompanyEvents({ ...header, as_of: snapshot.data.snapshot.changed_at })).toMatchObject({
      status: 'ERROR', error: { code: 'INCONSISTENT_STORAGE' },
    });
  });

  it('fails closed for historical events with a publication clock regression or missing snapshot', async () => {
    const { store, db } = await setup();
    const ref = await addDocument(store);
    const added = await addMemory(store, { type: 'document_chunk', ...ref });
    if (added.status !== 'PARTIAL' || added.data.outcome === 'skipped') throw new Error('Expected published Memory');
    const first = await store.getMemory({ ...header, memory_id: added.data.memory_id });
    if (first.status !== 'OK') throw new Error('Expected first snapshot');
    const second = await store.commitMemory({
      ...header, auth, operation_id: 'op_memory_update', retrieval_status: 'OK',
      proposal: {
        action: 'UPDATE', subtype: 'refine', target_memory_id: added.data.memory_id, expected_version: 1,
        change_reason: 'Synthetic refinement', evidence_refs: [{ type: 'document_chunk', ...ref }],
        proposed_memory: { memory_category: 'company_profile', memory_type: 'company_fact', topic_key: 'main_business', title: 'Main business', body: 'Updated synthetic body.[S1]', source_refs: [{ type: 'document_chunk', ...ref }], related_memory_ids: [] },
      },
    });
    expect(second.status).toBe('PARTIAL');
    const updated = await store.getMemory({ ...header, memory_id: added.data.memory_id });
    if (updated.status !== 'OK') throw new Error('Expected updated snapshot');
    db.prepare('UPDATE memory_events SET changed_at=? WHERE memory_id=? AND to_version=2').run('2020-01-01T00:00:00.000Z', added.data.memory_id);
    expect(await store.listCompanyEvents({ ...header, as_of: updated.data.snapshot.changed_at })).toMatchObject({
      status: 'ERROR', error: { code: 'INCONSISTENT_STORAGE', message: 'Cross-Memory publication clock regression; historical selection withheld' },
    });

    db.prepare('UPDATE memory_events SET changed_at=? WHERE memory_id=? AND to_version=2').run(updated.data.snapshot.changed_at, added.data.memory_id);
    db.prepare('DELETE FROM memory_events WHERE memory_id=? AND to_version=1').run(added.data.memory_id);
    expect(await store.listCompanyEvents({ ...header, as_of: updated.data.snapshot.changed_at })).toMatchObject({
      status: 'ERROR', error: { code: 'MISSING_SNAPSHOT' },
    });
  });

  it('lists verified document and context sources without crossing company authorization', async () => {
    const { store, db, root } = await setup();
    const doc = await addDocument(store);
    const context = await store.appendContext({
      ...header, auth, operation_id: 'op_context', session_id: 'session_1', source_type: 'research_record',
      messages: [{ message_id: 'msg_1', role: 'user', body: 'Synthetic analyst note.', source_refs: [], occurred_at: '2026-01-01T00:00:00.000Z' }],
    });
    if (context.status !== 'OK') throw new Error('Expected context');

    const result = await store.listCompanySources({ ...header, as_of: null });
    if (result.status !== 'OK') throw new Error(`Source listing failed: ${JSON.stringify(result)}`);
    expect(result).toMatchObject({
      status: 'OK',
      data: { sources: [
        { source_kind: 'document', document_id: doc.document_id, segments: [{ source_ref: { type: 'document_chunk', document_id: doc.document_id, chunk_id: doc.chunk_id }, text: 'Synthetic company annual report.' }] },
        { source_kind: 'context', context_id: context.data.context_id, segments: [{ source_ref: { type: 'context_message', context_id: context.data.context_id, message_id: 'msg_1' }, text: 'Synthetic analyst note.' }] },
      ] },
    });

    const denied = await store.listCompanySources({ ...header, auth: { ...readAuth, authorized_company_ids: ['cmp_002'] } });
    expect(denied).toMatchObject({ status: 'FORBIDDEN', error: { code: 'FORBIDDEN' } });

    const parsedPath = db.prepare('SELECT parsed_path FROM documents WHERE document_id=?').get(doc.document_id)?.parsed_path as string;
    await writeFile(join(root, parsedPath), 'corrupt authority');
    expect(await store.listCompanySources({ ...header, as_of: null })).toMatchObject({ status: 'ERROR', error: { code: 'INCONSISTENT_STORAGE' } });
  });
});
