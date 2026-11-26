import { createHash } from 'node:crypto';
import { readFile, writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SourceStorage } from '../../src/storage/source-store.js';
import { openStorageDatabase } from '../../src/storage/database.js';
import { ingestDocumentResultSchema, appendContextResultSchema, resolveSourcesResultSchema } from '../../src/domain/contracts.js';
import { auth } from '../fixtures/contracts.js';
import { temporaryDirectory } from './temp-dir.js';

const stores: SourceStorage[] = [];
afterEach(() => { for (const store of stores.splice(0)) store.close(); });
async function setup() {
  const root = await temporaryDirectory('memory-sources-');
  const db = openStorageDatabase(join(root, 'memory.db'));
  db.exec("INSERT INTO companies VALUES('cmp_001','synthetic','[]','2026','2026'); INSERT INTO companies VALUES('cmp_002','synthetic2','[]','2026','2026')");
  const store = await SourceStorage.open(root, db);
  stores.push(store);
  return { root, db, store };
}
const header = { request_id: 'req_1', subject: { type: 'company' as const, id: 'cmp_001' }, auth };
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
function document(operation_id = 'op_1', filename = 'example.md', text = '【synthetic】主营机器人业务。') {
  const content = new TextEncoder().encode(text);
  return { ...header, operation_id, file: { filename, content, sha256: hash(content) }, metadata: { document_type: 'annual_report' as const, published_at: null, report_period: '2025' } };
}
const context = { ...header, operation_id: 'op_ctx', session_id: 'session_1', source_type: 'real_conversation' as const, messages: [{ message_id: 'msg_1', role: 'user' as const, body: '【synthetic】人工研究意见', source_refs: [], occurred_at: '2020-01-01T00:00:00.000Z' }] };

describe('real source storage ports', () => {
  it('ingests real bytes and resolves evidence, with stable replay and conflict checks', async () => {
    const { store, root, db } = await setup();
    const input = document();
    const result = await store.ingestDocument(input);
    expect(ingestDocumentResultSchema.safeParse(result).success).toBe(true);
    if (result.status !== 'OK') throw new Error('Expected ingestion');
    const ref = { type: 'document_chunk' as const, document_id: result.data.document_id, chunk_id: result.data.chunk_ids[0]! };
    const evidence = await store.resolveSources({ ...header, source_refs: [ref], as_of: null });
    expect(resolveSourcesResultSchema.safeParse(evidence).success).toBe(true);
    expect(evidence).toMatchObject({ status: 'OK', data: { sources: [{ status: 'FOUND', evidence: { text: new TextDecoder().decode(input.file.content) } }] } });
    const path = db.prepare('SELECT original_path FROM documents').get()?.original_path as string;
    expect(await readFile(join(root, path))).toEqual(Buffer.from(input.file.content));
    expect(await store.ingestDocument({ ...input, request_id: 'req_retry' })).toMatchObject({ status: 'OK', data: { ...result.data, reused: true } });
    expect(await store.ingestDocument(document('op_1', 'changed.md'))).toMatchObject({ status: 'ERROR', error: { code: 'IDEMPOTENCY_CONFLICT' } });
    expect(db.prepare('SELECT count(*) AS n FROM documents').get()?.n).toBe(1);
  });
  it('preserves binary originals without fake chunks', async () => {
    const { store } = await setup();
    const result = await store.ingestDocument(document('op_pdf', 'report.pdf', '%PDF synthetic input'));
    expect(result).toMatchObject({ status: 'PARTIAL', data: { parse_status: 'pending', chunk_ids: [] } });
    expect(ingestDocumentResultSchema.safeParse(result).success).toBe(true);
  });
  it('rejects unsupported/unauthorized subjects, unsafe paths and mismatched hashes', async () => {
    const { store, db } = await setup();
    expect(await store.ingestDocument({ ...document(), subject: { type: 'user', id: 'usr_1' } })).toMatchObject({ status: 'UNSUPPORTED_SUBJECT' });
    expect(await store.ingestDocument({ ...document(), subject: { type: 'company', id: 'cmp_002' } })).toMatchObject({ status: 'FORBIDDEN' });
    for (const filename of ['../escape.md', 'C:/escape.md', 'CON.md']) expect(await store.ingestDocument(document('op_bad', filename))).toMatchObject({ status: 'INVALID_INPUT' });
    expect(await store.ingestDocument({ ...document(), file: { ...document().file, sha256: 'a'.repeat(64) } })).toMatchObject({ status: 'INVALID_INPUT' });
    expect(db.prepare('SELECT count(*) AS n FROM documents').get()?.n).toBe(0);
  });
  it('appends stable messages, and old operation replay never overwrites later content', async () => {
    const { store, db } = await setup();
    const first = await store.appendContext(context);
    expect(appendContextResultSchema.safeParse(first).success).toBe(true);
    if (first.status !== 'OK') throw new Error('Expected context');
    const next = { ...context, operation_id: 'op_ctx2', context_id: first.data.context_id, messages: [{ ...context.messages[0]!, message_id: 'msg_2', body: '追加意见' }] };
    expect(await store.appendContext(next)).toMatchObject({ status: 'OK', data: { message_ids: ['msg_2'] } });
    expect(await store.appendContext(context)).toMatchObject({ status: 'OK', data: { reused: true } });
    const source_refs = ['msg_1', 'msg_2'].map(message_id => ({ type: 'context_message' as const, context_id: first.data.context_id, message_id }));
    expect(await store.resolveSources({ ...header, source_refs, as_of: null })).toMatchObject({ status: 'OK', data: { sources: [{ status: 'FOUND' }, { status: 'FOUND' }] } });
    expect(await store.appendContext({ ...next, operation_id: 'op_ctx3', messages: [{ ...next.messages[0]!, body: 'tampered' }] })).toMatchObject({ status: 'ERROR', error: { code: 'IDEMPOTENCY_CONFLICT' } });
    expect(db.prepare('SELECT count(*) AS n FROM contexts').get()?.n).toBe(1);
    expect(await store.resolveSources({ ...header, source_refs, as_of: '2021-01-01T00:00:00.000Z' })).toMatchObject({ status: 'NO_MATCH' });
  });
  it('distinguishes partial/missing, cross-company references and damaged files', async () => {
    const { store, db, root } = await setup();
    const first = await store.appendContext(context);
    if (first.status !== 'OK') throw new Error('Expected context');
    const ref = { type: 'context_message' as const, context_id: first.data.context_id, message_id: 'msg_1' };
    expect(await store.resolveSources({ ...header, source_refs: [ref, { ...ref, message_id: 'msg_missing' }], as_of: null })).toMatchObject({ status: 'PARTIAL' });
    expect(await store.resolveSources({ ...header, auth: { ...auth, authorized_company_ids: ['cmp_002'] }, subject: { type: 'company', id: 'cmp_002' }, source_refs: [ref], as_of: null })).toMatchObject({ status: 'FORBIDDEN' });
    const path = db.prepare('SELECT file_path FROM contexts').get()?.file_path as string;
    await writeFile(join(root, path), 'corrupt');
    expect(await store.resolveSources({ ...header, source_refs: [ref], as_of: null })).toMatchObject({ status: 'ERROR', error: { code: 'INCONSISTENT_STORAGE' } });
  });
  it('recovers interrupted file materialization on reopen, then replays the original operation', async () => {
    const { store, root, db } = await setup();
    const blocker = join(root, 'companies');
    await writeFile(blocker, 'intentional test obstruction');
    expect(await store.ingestDocument(document())).toMatchObject({ status: 'ERROR', error: { code: 'INCONSISTENT_STORAGE' } });
    expect(db.prepare('SELECT count(*) AS n FROM source_operations WHERE files_json IS NOT NULL').get()?.n).toBe(1);
    store.close();
    // Exact test-owned file, not recursive cleanup.
    await unlink(blocker);
    const reopenedDb = openStorageDatabase(join(root, 'memory.db'));
    const reopened = await SourceStorage.open(root, reopenedDb); stores.push(reopened);
    expect(await reopened.ingestDocument(document())).toMatchObject({ status: 'OK', data: { reused: true } });
    expect(reopenedDb.prepare('SELECT count(*) AS n FROM documents').get()?.n).toBe(1);
    expect(reopenedDb.prepare('SELECT count(*) AS n FROM source_operations WHERE files_json IS NOT NULL').get()?.n).toBe(0);
  });
  it('uses system availability time to hide later context messages at a historical cutoff', async () => {
    const { store } = await setup();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
      const first = await store.appendContext(context);
      if (first.status !== 'OK') throw new Error('Expected context');
      vi.setSystemTime(new Date('2026-02-01T00:00:00.000Z'));
      await store.appendContext({ ...context, operation_id: 'op_later', context_id: first.data.context_id, messages: [{ ...context.messages[0]!, message_id: 'msg_2' }] });
      const refs = ['msg_1', 'msg_2'].map(message_id => ({ type: 'context_message' as const, context_id: first.data.context_id, message_id }));
      expect(await store.resolveSources({ ...header, source_refs: refs, as_of: '2026-01-15T00:00:00.000Z' })).toMatchObject({ status: 'PARTIAL', data: { sources: [{ status: 'FOUND' }, { status: 'UNAVAILABLE_AS_OF' }] } });
    } finally { vi.useRealTimers(); }
  });
  it('checks real context evidence refs, session binding, duplicates and missing parsers', async () => {
    const { store } = await setup();
    expect(await store.appendContext({ ...context, messages: [context.messages[0]!, context.messages[0]!] })).toMatchObject({ status: 'INVALID_INPUT' });
    expect(await store.appendContext({ ...context, messages: [{ ...context.messages[0]!, source_refs: [{ type: 'context_message', context_id: 'missing', message_id: 'missing' }] }] })).toMatchObject({ status: 'INVALID_INPUT' });
    const first = await store.appendContext(context);
    if (first.status !== 'OK') throw new Error('Expected context');
    expect(await store.appendContext({ ...context, operation_id: 'new_op', context_id: first.data.context_id, session_id: 'changed' })).toMatchObject({ status: 'INVALID_INPUT' });
    const result = await store.ingestDocument({ ...document('op_invalid'), file: { filename: 'broken.txt', content: new Uint8Array([0xff]), sha256: hash(new Uint8Array([0xff])) } });
    expect(result).toMatchObject({ status: 'PARTIAL', data: { parse_status: 'failed', chunk_ids: [] } });
  });
  it('does not classify corrupted persisted metadata as invalid caller input', async () => {
    const { store, db } = await setup();
    const ingested = await store.ingestDocument(document());
    if (ingested.status !== 'OK') throw new Error('Expected document');
    db.exec("UPDATE documents SET parsed_at='invalid_date'");
    expect(await store.resolveSources({ ...header, as_of: null, source_refs: [{ type: 'document_chunk', document_id: ingested.data.document_id, chunk_id: ingested.data.chunk_ids[0]! }] })).toMatchObject({ status: 'ERROR', error: { code: 'INCONSISTENT_STORAGE' } });
  });
});
