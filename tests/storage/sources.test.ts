import { createHash } from 'node:crypto';
import { readFile, writeFile, unlink, mkdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SourceStorage } from '../../src/storage/source-store.js';
import * as sourceFiles from '../../src/storage/source-files.js';
import { openStorageDatabase } from '../../src/storage/database.js';
import { applyMigrations, loadMigrations } from '../../src/storage/migrations.js';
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
    const obstruction = vi.spyOn(sourceFiles, 'materializeFile').mockRejectedValueOnce(new Error('Injected file write failure'));
    expect(await store.ingestDocument(document())).toMatchObject({ status: 'ERROR', error: { code: 'INCONSISTENT_STORAGE' } });
    expect(db.prepare('SELECT count(*) AS n FROM source_operations WHERE files_json IS NOT NULL').get()?.n).toBe(1);
    store.close();
    obstruction.mockRestore();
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
  it('deduplicates company bytes across operation IDs and filenames without changing metadata or times', async () => {
    const { store, db } = await setup();
    const first = await store.ingestDocument(document());
    if (first.status !== 'OK') throw new Error('Expected document');
    const before = db.prepare('SELECT * FROM documents').get();
    expect(await store.ingestDocument(document('op_alias', 'renamed.txt'))).toMatchObject({ status: 'OK', data: { ...first.data, reused: true } });
    expect(await store.ingestDocument(document('op_alias', 'renamed.txt'))).toMatchObject({ status: 'OK', data: { ...first.data, reused: true } });
    expect(db.prepare('SELECT * FROM documents').get()).toEqual(before);
    expect(db.prepare('SELECT count(*) AS n FROM source_operations').get()?.n).toBe(2);
    expect(await store.ingestDocument({ ...document('op_conflict'), metadata: { ...document().metadata, report_period: '2024' } })).toMatchObject({ status: 'INVALID_INPUT' });
    const other = await store.ingestDocument({ ...document('op_other'), subject: { type: 'company', id: 'cmp_002' }, auth: { ...auth, authorized_company_ids: ['cmp_002'] } });
    if (other.status !== 'OK') throw new Error('Expected independent document');
    expect(other.data.document_id).not.toBe(first.data.document_id);
    expect(db.prepare('SELECT count(*) AS n FROM documents').get()?.n).toBe(2);
  });
  it('reuses pending and failed parsing rather than reparsing a filename alias', async () => {
    const { store } = await setup();
    const first = await store.ingestDocument(document('op_binary', 'binary.pdf'));
    if (first.status !== 'PARTIAL') throw new Error('Expected pending');
    expect(await store.ingestDocument(document('op_binary_alias', 'binary.md'))).toMatchObject({ status: 'PARTIAL', data: { ...first.data, reused: true } });
  });
  it('rejects context and company case aliases portably and keeps original evidence readable', async () => {
    const { store, db } = await setup();
    expect(await store.appendContext({ ...context, context_id: 'ctx_A' })).toMatchObject({ status: 'OK' });
    expect((await store.appendContext({ ...context, operation_id: 'op_case', context_id: 'ctx_a' })).status).not.toBe('OK');
    db.exec("INSERT INTO companies VALUES('CMP_001','case alias','[]','2026','2026')");
    expect((await store.appendContext({ ...context, operation_id: 'op_company_case', subject: { type: 'company', id: 'CMP_001' }, auth: { ...auth, authorized_company_ids: ['CMP_001'] } })).status).not.toBe('OK');
    expect(await store.resolveSources({ ...header, source_refs: [{ type: 'context_message', context_id: 'ctx_A', message_id: 'msg_1' }], as_of: null })).toMatchObject({ status: 'OK' });
    expect(db.prepare('SELECT count(*) AS n FROM contexts').get()?.n).toBe(1);
  });
  it.each(['delete', 'corrupt'] as const)('refuses document and context receipt replay after file %s', async mode => {
    const { store, db, root } = await setup();
    await store.ingestDocument(document()); await store.appendContext(context);
    for (const path of [db.prepare('SELECT original_path AS path FROM documents').get()?.path, db.prepare('SELECT file_path AS path FROM contexts').get()?.path]) {
      const file = join(root, path as string);
      if (mode === 'delete') await unlink(file); else await writeFile(file, 'damaged');
    }
    for (const result of [await store.ingestDocument(document()), await store.ingestDocument(document('op_reuse')), await store.appendContext(context)]) expect(result).toMatchObject({ status: 'ERROR', error: { code: 'INCONSISTENT_STORAGE' } });
    expect(db.prepare('SELECT count(*) AS n FROM documents').get()?.n).toBe(1);
    expect(db.prepare('SELECT count(*) AS n FROM contexts').get()?.n).toBe(1);
  });
  it('detects chunk ID swaps even when ordered concatenation is unchanged', async () => {
    const { store, db } = await setup();
    const input = document('op_long', 'long.txt', 'a'.repeat(1600) + 'b'.repeat(20));
    const first = await store.ingestDocument(input);
    if (first.status !== 'OK') throw new Error('Expected document');
    const [a,b] = first.data.chunk_ids;
    db.prepare('UPDATE document_chunks SET chunk_id=? WHERE chunk_id=?').run('temporary_id', a!);
    db.prepare('UPDATE document_chunks SET chunk_id=? WHERE chunk_id=?').run(a!, b!);
    db.prepare('UPDATE document_chunks SET chunk_id=? WHERE chunk_id=?').run(b!, 'temporary_id');
    expect(await store.ingestDocument(input)).toMatchObject({ status: 'ERROR', error: { code: 'INCONSISTENT_STORAGE' } });
    expect(await store.resolveSources({ ...header, as_of: null, source_refs: [{ type: 'document_chunk', document_id: first.data.document_id, chunk_id: a! }] })).toMatchObject({ status: 'ERROR', error: { code: 'INCONSISTENT_STORAGE' } });
  });
  it('upgrades a v002 database and verifies legacy chunks before hash backfill', async () => {
    const root = await temporaryDirectory('memory-legacy-');
    const filename = join(root, 'memory.db');
    const legacy = new DatabaseSync(filename);
    applyMigrations(legacy, loadMigrations().slice(0,2));
    const input = document();
    const text = new TextDecoder().decode(input.file.content);
    const original = 'companies/cmp_001/documents/originals/doc_legacy.bin';
    const parsed = 'companies/cmp_001/documents/parsed/doc_legacy.md';
    for (const path of ['originals', 'parsed']) await mkdir(join(root, 'companies/cmp_001/documents', path), { recursive: true });
    await writeFile(join(root, original), input.file.content); await writeFile(join(root, parsed), text);
    legacy.exec("INSERT INTO companies VALUES('cmp_001','synthetic','[]','2026','2026')");
    const now = '2026-01-01T00:00:00.000Z';
    legacy.prepare('INSERT INTO documents(document_id,company_id,filename,document_type,report_period,original_path,parsed_path,file_sha256,parse_status,parser_version,uploaded_at,parsed_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run('doc_legacy','cmp_001','example.md','annual_report','2025',original,parsed,input.file.sha256,'completed','utf8-codepoints-1600-v1',now,now);
    legacy.prepare('INSERT INTO document_chunks(chunk_id,document_id,chunk_index,content) VALUES(?,?,?,?)').run('chk_legacy','doc_legacy',0,text);
    const receipt = { request_id: 'req_1', status: 'OK', data: { document_id: 'doc_legacy', chunk_ids: ['chk_legacy'], parse_status: 'completed', parse_error: null, reused: false } };
    legacy.prepare('INSERT INTO source_operations VALUES(?,?,?,?,?,?,NULL)').run('cmp_001','agent_001','old_op','document','not_used',JSON.stringify(receipt));
    legacy.close();
    const db = openStorageDatabase(filename), store = await SourceStorage.open(root, db); stores.push(store);
    expect(db.prepare('SELECT chunk_hash FROM document_chunks').get()?.chunk_hash).toBeNull();
    expect(await store.ingestDocument(document('new_op'))).toMatchObject({ status: 'OK', data: { document_id: 'doc_legacy', chunk_ids: ['chk_legacy'], reused: true } });
    expect(db.prepare('SELECT chunk_hash FROM document_chunks').get()?.chunk_hash).toBe(input.file.sha256);
    expect(db.prepare('SELECT uploaded_at FROM documents').get()?.uploaded_at).toBe(now);
  });
  it('rejects unowned targets and validates messages on replay even with a matching updated file hash', async () => {
    const { store, db, root } = await setup();
    await mkdir(join(root, 'companies/cmp_001/contexts'), { recursive: true });
    const orphan = join(root, 'companies/cmp_001/contexts/ctx_orphan.md');
    await writeFile(orphan, 'unowned');
    expect(await store.appendContext({ ...context, context_id: 'ctx_orphan' })).toMatchObject({ status: 'ERROR' });
    expect((await readFile(orphan)).toString()).toBe('unowned');
    const first = await store.appendContext(context);
    if (first.status !== 'OK') throw new Error('Expected Context');
    const path = db.prepare('SELECT file_path FROM contexts').get()?.file_path as string;
    const old = await readFile(join(root,path), 'utf8');
    const changed = old.replace('【synthetic】人工研究意见', 'changed message content');
    await writeFile(join(root,path), changed);
    db.prepare('UPDATE contexts SET content_hash=?').run(sourceFiles.sha256(changed));
    expect(await store.appendContext(context)).toMatchObject({ status: 'ERROR', error: { code: 'INCONSISTENT_STORAGE' } });
  });
  it.each(['chunk_delete','parsed_delete','chunk_content','chunk_order'] as const)('rejects replay after %s', async mutation => {
    const { store, db, root } = await setup();
    const first = await store.ingestDocument(document());
    if (first.status !== 'OK') throw new Error('Expected document');
    if (mutation === 'chunk_delete') db.exec('DELETE FROM document_chunks');
    if (mutation === 'chunk_content') db.exec("UPDATE document_chunks SET content='changed'");
    if (mutation === 'chunk_order') db.exec('UPDATE document_chunks SET chunk_index=7');
    if (mutation === 'parsed_delete') await unlink(join(root, db.prepare('SELECT parsed_path FROM documents').get()?.parsed_path as string));
    expect(await store.ingestDocument(document())).toMatchObject({ status: 'ERROR', error: { code: 'INCONSISTENT_STORAGE' } });
    expect(await store.ingestDocument(document('new_operation'))).toMatchObject({ status: 'ERROR', error: { code: 'INCONSISTENT_STORAGE' } });
    expect(db.prepare('SELECT count(*) AS n FROM documents').get()?.n).toBe(1);
  });
  it('rejects a document receipt redirected to another valid same-company source', async () => {
    const { store, db } = await setup();
    await store.ingestDocument(document());
    await store.ingestDocument(document('op_other', 'other.md', 'different document bytes'));
    db.exec("UPDATE source_operations SET result_json=(SELECT result_json FROM source_operations WHERE operation_id='op_other') WHERE operation_id='op_1'");
    expect(await store.ingestDocument(document())).toMatchObject({ status: 'ERROR', error: { code: 'INCONSISTENT_STORAGE' } });
  });
  it('rejects a Context receipt redirected away from the explicitly requested context', async () => {
    const { store, db } = await setup();
    const first = { ...context, context_id: 'ctx_first' };
    await store.appendContext(first);
    await store.appendContext({ ...context, operation_id: 'op_other', context_id: 'ctx_second' });
    db.exec("UPDATE source_operations SET result_json=(SELECT result_json FROM source_operations WHERE operation_id='op_other') WHERE operation_id='op_ctx'");
    expect(await store.appendContext(first)).toMatchObject({ status: 'ERROR', error: { code: 'INCONSISTENT_STORAGE' } });
  });
});
