import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { parse, stringify } from 'yaml';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DefaultMemoryExtraction } from '../../src/extraction/index.js';
import type { ChatCompletionProvider } from '../../src/providers/llm-chat.js';
import { openStorageDatabase } from '../../src/storage/database.js';
import { SourceStorage } from '../../src/storage/source-store.js';
import { temporaryDirectory } from '../storage/temp-dir.js';

const stores: SourceStorage[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  vi.useRealTimers();
});

const authA = {
  principal_id: 'analyst_01',
  actor_type: 'system' as const,
  authorized_company_ids: ['cmp_001'],
  capabilities: ['read' as const, 'write' as const],
};

const authB = {
  principal_id: 'analyst_02',
  actor_type: 'system' as const,
  authorized_company_ids: ['cmp_002'],
  capabilities: ['read' as const, 'write' as const],
};

async function createRealStorage() {
  const root = await temporaryDirectory('extraction-storage-int-');
  const db = openStorageDatabase(join(root, 'memory.db'));
  db.exec(
    "INSERT INTO companies VALUES('cmp_001','星辰精密科技（synthetic）','[\"星辰精密\"]','2026','2026');" +
      "INSERT INTO companies VALUES('cmp_002','华明新材（synthetic）','[\"华明新材\"]','2026','2026');",
  );
  const store = await SourceStorage.open(root, db);
  stores.push(store);
  return { root, db, store };
}

describe('MemoryExtraction + real SourceStorage integration', () => {
  it.each(['document-instead-of-context', 'duplicate-context'] as const)('rejects an invalid initial Context trust record set: %s', async fault => {
    const { store } = await createRealStorage();
    const ingest = async (id: string) => {
      const content = Buffer.from(`【synthetic】${id}资料。`);
      const result = await store.ingestDocument({ request_id: `req_${id}`, operation_id: `op_${id}`, subject: { type: 'company', id: 'cmp_001' }, auth: authA, file: { filename: `${id}.md`, content, sha256: createHash('sha256').update(content).digest('hex') }, metadata: { document_type: 'basic_info', published_at: null, report_period: null } });
      if (result.status !== 'OK') throw new Error(JSON.stringify(result));
      return { type: 'document_chunk' as const, document_id: result.data.document_id, chunk_id: result.data.chunk_ids[0]! };
    };
    const requestedDoc = await ingest('requested_doc');
    const extraDoc = await ingest('extra_doc');
    const appended = await store.appendContext({ request_id: 'req_initial_ctx', operation_id: 'op_initial_ctx', subject: { type: 'company', id: 'cmp_001' }, auth: authA, session_id: 'sess_initial', source_type: 'real_conversation', messages: [{ message_id: 'msg_initial', role: 'assistant', body: '【synthetic】辅助说明。', source_refs: [requestedDoc], occurred_at: '2026-04-10T09:00:00.000Z' }] });
    if (appended.status !== 'OK') throw new Error(JSON.stringify(appended));
    const contextRef = { type: 'context_message' as const, context_id: appended.data.context_id, message_id: 'msg_initial' };
    const documentResult = await store.resolveSources({ request_id: 'req_initial_trust', subject: { type: 'company', id: 'cmp_001' }, auth: authA, source_refs: [requestedDoc], as_of: null });
    if (documentResult.status !== 'OK' || documentResult.data.sources[0]?.status !== 'FOUND') throw new Error('Expected verified document evidence');
    const documentEvidence = documentResult.data.sources[0].evidence;
    let sourceReads = 0;
    let modelCalls = 0;
    const storage = {
      async resolveSources(input: Parameters<SourceStorage['resolveSources']>[0]) {
        sourceReads++;
        return store.resolveSources(input);
      },
      async resolveContextTrust(input: Parameters<SourceStorage['resolveContextTrust']>[0]) {
        const actual = await store.resolveContextTrust(input);
        if (actual.status !== 'OK') return actual;
        const record = actual.data.records[0]!;
        return { ...actual, data: { records: fault === 'document-instead-of-context'
          ? [{ ...record, ref: requestedDoc, evidence: documentEvidence, independent_refs: [extraDoc] }]
          : [record, { ...record, role: 'user' as const, independent_refs: [extraDoc] }] } };
      },
    };
    const result = await new DefaultMemoryExtraction({ storage, maxRetries: 0, chatProvider: { model: 'controlled', async complete() { modelCalls++; return '{}'; } } }).extractCandidates({ request_id: 'req_bad_initial_trust', subject: { type: 'company', id: 'cmp_001' }, auth: authA, source_refs: [requestedDoc, contextRef] });
    expect(result).toMatchObject({ status: 'ERROR', error: { code: 'INCONSISTENT_STORAGE' } });
    expect('data' in result).toBe(false);
    expect(sourceReads).toBe(1);
    expect(modelCalls).toBe(0);
  });

  it('enforces real recursive availability, company isolation, missing backing and depth limits', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const { store, db, root } = await createRealStorage();
    const append = async (id: string, role: 'user' | 'assistant', sourceRefs: Array<{ type: 'context_message'; context_id: string; message_id: string }>) => {
      const result = await store.appendContext({ request_id: `req_${id}`, operation_id: `op_${id}`, subject: { type: 'company', id: 'cmp_001' }, auth: authA, session_id: `sess_${id}`, source_type: 'research_record', messages: [{ message_id: `msg_${id}`, role, body: `【synthetic】${id}`, source_refs: sourceRefs, occurred_at: new Date().toISOString() }] });
      if (result.status !== 'OK') throw new Error(JSON.stringify(result));
      return { type: 'context_message' as const, context_id: result.data.context_id, message_id: `msg_${id}` };
    };
    const human = await append('human', 'user', []);
    vi.setSystemTime(new Date('2026-02-01T00:00:00.000Z'));
    const assistant = await append('assistant', 'assistant', [human]);
    const request = { request_id: 'req_trust', subject: { type: 'company' as const, id: 'cmp_001' }, auth: authA, source_refs: [assistant], as_of: null };
    expect(await store.resolveContextTrust(request)).toMatchObject({ status: 'OK', data: { records: [{ independent_refs: [human] }] } });
    expect(await store.resolveContextTrust({ ...request, as_of: '2026-01-15T00:00:00.000Z' })).toMatchObject({ status: 'ERROR', error: { code: 'SOURCE_UNAVAILABLE' } });
    expect(await store.resolveContextTrust({ ...request, subject: { type: 'company', id: 'cmp_002' }, auth: authB })).toMatchObject({ status: 'FORBIDDEN' });
    const row = db.prepare('SELECT file_path FROM contexts WHERE context_id=?').get(human.context_id);
    if (typeof row?.file_path !== 'string') throw new Error('Missing context path');
    await unlink(join(root, row.file_path));
    expect(await store.resolveContextTrust(request)).toMatchObject({ status: 'ERROR' });

    const bottom = await append('bottom', 'user', []);
    let prior = bottom;
    for (let index = 0; index < 9; index++) prior = await append(`deep_${index}`, 'assistant', [prior]);
    expect(await store.resolveContextTrust({ ...request, source_refs: [prior] })).toMatchObject({ status: 'ERROR', error: { code: 'SOURCE_UNAVAILABLE' } });
  });

  it('rejects a cyclic Context backing graph inside the real Storage read gate', async () => {
    const { store, db, root } = await createRealStorage();
    const make = async (id: string, refs: Array<{ type: 'context_message'; context_id: string; message_id: string }>) => {
      const result = await store.appendContext({ request_id: `req_${id}`, operation_id: `op_${id}`, subject: { type: 'company', id: 'cmp_001' }, auth: authA, session_id: `sess_${id}`, source_type: 'real_conversation', messages: [{ message_id: `msg_${id}`, role: 'assistant', body: '【synthetic】循环资料', source_refs: refs, occurred_at: new Date().toISOString() }] });
      if (result.status !== 'OK') throw new Error(JSON.stringify(result));
      return { type: 'context_message' as const, context_id: result.data.context_id, message_id: `msg_${id}` };
    };
    const first = await make('cycle_first', []);
    const second = await make('cycle_second', [first]);
    const row = db.prepare('SELECT file_path FROM contexts WHERE context_id=?').get(first.context_id);
    if (typeof row?.file_path !== 'string') throw new Error('Missing context path');
    const file = join(root, row.file_path);
    const parsed = parse((await readFile(file, 'utf8')).replace(/^---\n/, '').replace(/---\n$/, '')) as { messages: Array<{ source_refs: unknown[] }> };
    parsed.messages[0]!.source_refs = [second];
    const changed = `---\n${stringify(parsed, { schema: 'core', aliasDuplicateObjects: false, lineWidth: 0 })}---\n`;
    await writeFile(file, changed);
    db.prepare('UPDATE contexts SET content_hash=? WHERE context_id=?').run(createHash('sha256').update(changed).digest('hex'), first.context_id);
    expect(await store.resolveContextTrust({ request_id: 'req_cycle', subject: { type: 'company', id: 'cmp_001' }, auth: authA, source_refs: [second], as_of: null })).toMatchObject({ status: 'ERROR', error: { code: 'SOURCE_UNAVAILABLE' } });
  });
  it.each(['wrong-ref', 'wrong-company', 'wrong-request', 'duplicate', 'malformed', 'throw', 'forbidden'] as const)('fails closed before Prompt when backing adapter returns %s', async fault => {
    const { store } = await createRealStorage();
    const bytes = Buffer.from('【synthetic】主营精密铸件。');
    const doc = await store.ingestDocument({ request_id: 'req_back_doc', operation_id: 'op_back_doc', subject: { type: 'company', id: 'cmp_001' }, auth: authA, file: { filename: 'back.md', content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'basic_info', published_at: null, report_period: null } });
    if (doc.status !== 'OK') throw new Error(JSON.stringify(doc));
    const docRef = { type: 'document_chunk' as const, document_id: doc.data.document_id, chunk_id: doc.data.chunk_ids[0]! };
    const context = await store.appendContext({ request_id: 'req_back_ctx', operation_id: 'op_back_ctx', subject: { type: 'company', id: 'cmp_001' }, auth: authA, session_id: 'sess_back', source_type: 'real_conversation', messages: [{ message_id: 'msg_back', role: 'assistant', body: '据资料，公司主营精密铸件。', source_refs: [docRef], occurred_at: '2026-04-10T09:00:00.000Z' }] });
    if (context.status !== 'OK') throw new Error(JSON.stringify(context));
    const ref = { type: 'context_message' as const, context_id: context.data.context_id, message_id: 'msg_back' };
    let modelCalls = 0;
    const storage = {
      resolveContextTrust: store.resolveContextTrust.bind(store),
      async resolveSources(input: Parameters<SourceStorage['resolveSources']>[0]) {
        if (input.source_refs[0]?.type === 'context_message') return store.resolveSources(input);
        if (fault === 'throw') throw new Error('Backing read failed');
        if (fault === 'forbidden') return { request_id: input.request_id, status: 'FORBIDDEN', error: { code: 'FORBIDDEN', message: 'Denied', retryable: false } } as Awaited<ReturnType<SourceStorage['resolveSources']>>;
        if (fault === 'malformed') return { request_id: input.request_id, status: 'OK', data: { sources: [{ status: 'FOUND' }] } } as Awaited<ReturnType<SourceStorage['resolveSources']>>;
        const actual = await store.resolveSources(input);
        if (actual.status !== 'OK' || actual.data.sources[0]?.status !== 'FOUND') throw new Error('Expected verified document');
        const evidence = actual.data.sources[0].evidence;
        if (fault === 'wrong-request') return { ...actual, request_id: 'other_request' };
        if (fault === 'duplicate') return { ...actual, data: { sources: [actual.data.sources[0], actual.data.sources[0]] } };
        return { ...actual, data: { sources: [{ status: 'FOUND', evidence: fault === 'wrong-ref' ? { ...evidence, ref: { ...docRef, chunk_id: 'unrequested' } } : { ...evidence, company_id: 'cmp_002' } }] } } as Awaited<ReturnType<SourceStorage['resolveSources']>>;
      },
    };
    const result = await new DefaultMemoryExtraction({ storage, maxRetries: 0, chatProvider: { model: 'controlled', async complete() { modelCalls++; return '{}'; } } }).extractCandidates({ request_id: 'req_back_bad', subject: { type: 'company', id: 'cmp_001' }, auth: authA, source_refs: [ref] });
    expect(modelCalls).toBe(0);
    expect(result.status).toBe(fault === 'forbidden' ? 'FORBIDDEN' : 'ERROR');
  });
  it('does not accept an unbacked assistant message as independent evidence', async () => {
    const { store } = await createRealStorage();
    const appended = await store.appendContext({ request_id: 'req_ai_ctx', operation_id: 'op_ai_ctx', subject: { type: 'company', id: 'cmp_001' }, auth: authA, session_id: 'sess_ai', source_type: 'real_conversation', messages: [{ message_id: 'msg_ai', role: 'assistant', body: '公司收入增长20%。', source_refs: [], occurred_at: '2026-04-10T09:00:00.000Z' }] });
    if (appended.status !== 'OK') throw new Error('Expected context');
    const ref = { type: 'context_message' as const, context_id: appended.data.context_id, message_id: 'msg_ai' };
    const chatProvider: ChatCompletionProvider = { model: 'controlled', async complete() { return JSON.stringify({ company_profile: [{ topic_key: 'main_business', title: '收入', body_markdown: '公司收入增长20%[S1]。', source_refs: [{ source_type: 'context_message', context_id: ref.context_id, message_id: ref.message_id }], time_info: null }], financial_characteristics: null, major_event: null, tracking_issue: null, review_record: null }); } };
    const result = await new DefaultMemoryExtraction({ storage: store, chatProvider, maxRetries: 0 }).extractCandidates({ request_id: 'req_ai_extract', subject: { type: 'company', id: 'cmp_001' }, auth: authA, source_refs: [ref] });
    expect(result.status).toBe('ERROR');
  });

  it('exposes verified backing document to extraction while keeping assistant citation auxiliary', async () => {
    const { store } = await createRealStorage();
    const content = Buffer.from('【synthetic】公司主营压铸件。');
    const ingested = await store.ingestDocument({ request_id: 'req_doc_back', operation_id: 'op_doc_back', subject: { type: 'company', id: 'cmp_001' }, auth: authA, file: { filename: 'backing.md', content, sha256: createHash('sha256').update(content).digest('hex') }, metadata: { document_type: 'basic_info', published_at: null, report_period: null } });
    if (ingested.status !== 'OK') throw new Error('Expected document');
    const docRef = { type: 'document_chunk' as const, document_id: ingested.data.document_id, chunk_id: ingested.data.chunk_ids[0]! };
    const appended = await store.appendContext({ request_id: 'req_ctx_back', operation_id: 'op_ctx_back', subject: { type: 'company', id: 'cmp_001' }, auth: authA, session_id: 'sess_back', source_type: 'real_conversation', messages: [{ message_id: 'msg_ai', role: 'assistant', body: '公司主营压铸件。', source_refs: [docRef], occurred_at: '2026-04-10T09:00:00.000Z' }] });
    if (appended.status !== 'OK') throw new Error('Expected context');
    const ctxRef = { type: 'context_message' as const, context_id: appended.data.context_id, message_id: 'msg_ai' };
    let prompt = '';
    const chatProvider: ChatCompletionProvider = { model: 'controlled', async complete(req) { prompt = req.messages[1]?.content ?? ''; return JSON.stringify({ company_profile: [{ topic_key: 'main_business', title: '主营业务', body_markdown: '公司主营压铸件[S1]。', source_refs: [{ source_type: 'document_chunk', document_id: docRef.document_id, chunk_id: docRef.chunk_id }], time_info: null }], financial_characteristics: null, major_event: null, tracking_issue: null, review_record: null }); } };
    const result = await new DefaultMemoryExtraction({ storage: store, chatProvider, maxRetries: 0 }).extractCandidates({ request_id: 'req_extract_back', subject: { type: 'company', id: 'cmp_001' }, auth: authA, source_refs: [ctxRef] });
    expect(prompt).toContain(docRef.chunk_id);
    expect(result.status).toBe('OK');
    if (result.status === 'OK') expect(result.data.candidates[0]?.source_refs).toEqual([docRef]);
  });
  it('resolves real ingested document chunks and appended context messages end-to-end', async () => {
    const { store } = await createRealStorage();
    const docText =
      '【synthetic 测试材料】2024年度，星辰精密实现营业收入18.60亿元，较2023年度的15.20亿元同比增长22.37%；前五大客户占比68.50%。';
    const docBytes = Buffer.from(docText, 'utf8');
    const docSha = createHash('sha256').update(docBytes).digest('hex');

    const ingested = await store.ingestDocument({
      request_id: 'req_ingest',
      operation_id: 'op_ingest_1',
      subject: { type: 'company', id: 'cmp_001' },
      auth: authA,
      file: { filename: '2024-annual-synthetic.md', content: docBytes, sha256: docSha },
      metadata: {
        document_type: 'annual_report',
        published_at: '2025-03-20T00:00:00.000Z',
        report_period: '2024',
      },
    });
    expect(ingested.status).toBe('OK');
    if (ingested.status !== 'OK') throw new Error('Expected OK ingest');
    const docId = ingested.data.document_id;
    const chunkId = ingested.data.chunk_ids[0]!;

    const appended = await store.appendContext({
      request_id: 'req_ctx',
      operation_id: 'op_ctx_1',
      subject: { type: 'company', id: 'cmp_001' },
      auth: authA,
      session_id: 'sess_review_01',
      source_type: 'research_record',
      messages: [
        {
          message_id: 'msg_review_01',
          role: 'user',
          body: '【synthetic 核查记录】2026-04-10 核查第一大客户采购切换记录，发现其已引入两家备选供应商，公司自述的稳定性尚不能直接采信。',
          source_refs: [{ type: 'document_chunk', document_id: docId, chunk_id: chunkId }],
          occurred_at: '2026-04-10T09:00:00.000Z',
        },
      ],
    });
    expect(appended.status).toBe('OK');
    if (appended.status !== 'OK') throw new Error('Expected OK context');
    const contextId = appended.data.context_id;

    let observedPrompt = '';
    const chatProvider: ChatCompletionProvider = {
      model: 'controlled-extraction-test',
      async complete(req) {
        observedPrompt = req.messages[1]?.content ?? '';
        return JSON.stringify({
          company_profile: null,
          financial_characteristics: [
            {
              topic_key: 'revenue_performance',
              title: '营业收入规模与增长',
              body_markdown: '2024年度实现营业收入18.60亿元，较2023年度的15.20亿元同比增长22.37%[S1]。',
              source_refs: [{ source_type: 'document_chunk', document_id: docId, chunk_id: chunkId }],
              time_info: {
                event_time: null,
                report_periods: ['2023', '2024'],
                effective_from: null,
                effective_to: null,
                status_as_of: null,
                work_time: null,
              },
            },
          ],
          major_event: null,
          tracking_issue: null,
          review_record: [
            {
              topic_key: 'verification_result',
              title: '第一大客户稳定性核查发现',
              body_markdown: '审核员核查发现第一大客户已引入两家备选供应商，公司自述稳定性尚不能直接采信[S1]。',
              source_refs: [{ source_type: 'context_message', context_id: contextId, message_id: 'msg_review_01' }],
              time_info: {
                event_time: null,
                report_periods: [],
                effective_from: null,
                effective_to: null,
                status_as_of: null,
                work_time: '2026-04-10',
              },
            },
          ],
        });
      },
    };

    const extractor = new DefaultMemoryExtraction({
      storage: store,
      chatProvider,
    });

    const result = await extractor.extractCandidates({
      request_id: 'req_extract_int',
      subject: { type: 'company', id: 'cmp_001' },
      auth: authA,
      source_refs: [
        { type: 'document_chunk', document_id: docId, chunk_id: chunkId },
        { type: 'context_message', context_id: contextId, message_id: 'msg_review_01' },
      ],
    });

    expect(observedPrompt).toContain(docId);
    expect(observedPrompt).toContain(chunkId);
    expect(observedPrompt).toContain(contextId);
    expect(observedPrompt).toContain('18.60亿元');
    expect(observedPrompt).toContain('两家备选供应商');

    expect(result.status).toBe('OK');
    if (result.status === 'OK') {
      expect(result.data.candidates).toHaveLength(2);
      expect(result.data.candidates[0]?.company_id).toBe('cmp_001');
      expect(result.data.candidates[0]?.report_periods).toEqual(['2023', '2024']);
      expect(result.data.candidates[1]?.work_time).toBe('2026-04-10');
      expect(result.data.failures).toEqual([]);
    }
  });

  it('prevents cross-company source leakage and handles partial missing source_refs faithfully', async () => {
    const { store } = await createRealStorage();
    const docBytes = Buffer.from('【synthetic】星辰精密主营新能源汽车压铸件。', 'utf8');
    const ingested = await store.ingestDocument({
      request_id: 'req_ingest_a',
      operation_id: 'op_ingest_a',
      subject: { type: 'company', id: 'cmp_001' },
      auth: authA,
      file: {
        filename: 'profile-a.md',
        content: docBytes,
        sha256: createHash('sha256').update(docBytes).digest('hex'),
      },
      metadata: { document_type: 'basic_info', published_at: null, report_period: null },
    });
    if (ingested.status !== 'OK') throw new Error('Expected OK ingest');
    const docId = ingested.data.document_id;
    const chunkId = ingested.data.chunk_ids[0]!;

    let llmCalls = 0;
    const chatProvider: ChatCompletionProvider = {
      model: 'controlled-test',
      async complete() {
        llmCalls++;
        return JSON.stringify({
          company_profile: [
            {
              topic_key: 'main_business',
              title: '主营业务',
              body_markdown: '主营新能源汽车压铸件[S1]。',
              source_refs: [{ source_type: 'document_chunk', document_id: docId, chunk_id: chunkId }],
              time_info: null,
            },
          ],
          financial_characteristics: null,
          major_event: null,
          tracking_issue: null,
          review_record: null,
        });
      },
    };

    const extractor = new DefaultMemoryExtraction({ storage: store, chatProvider });

    // 公司 B 试图读取公司 A 的来源 -> 真实 SourceStorage 返回 FORBIDDEN，提取层忠实透传且零泄漏、不调用 LLM
    const crossCompany = await extractor.extractCandidates({
      request_id: 'req_cross_storage',
      subject: { type: 'company', id: 'cmp_002' },
      auth: authB,
      source_refs: [{ type: 'document_chunk', document_id: docId, chunk_id: chunkId }],
    });
    expect(crossCompany.status).toBe('FORBIDDEN');
    expect(llmCalls).toBe(0);

    // 公司 A 混合传入 1 个真实来源 + 1 个不存在来源 -> 返回 PARTIAL 并保留 read failure
    const partial = await extractor.extractCandidates({
      request_id: 'req_partial_storage',
      subject: { type: 'company', id: 'cmp_001' },
      auth: authA,
      source_refs: [
        { type: 'document_chunk', document_id: docId, chunk_id: chunkId },
        { type: 'document_chunk', document_id: docId, chunk_id: 'chk_missing_999' },
      ],
    });
    expect(llmCalls).toBe(1);
    expect(partial.status).toBe('PARTIAL');
    if (partial.status === 'PARTIAL') {
      expect(partial.data.candidates).toHaveLength(1);
      expect(partial.data.failures).toHaveLength(1);
      expect(partial.data.failures[0]?.stage).toBe('read');
    }

    // 未在 Storage 中登记的企业 -> 透传 INVALID_INPUT 而不是非法包装成 ERROR
    const unregistered = await extractor.extractCandidates({
      request_id: 'req_unregistered',
      subject: { type: 'company', id: 'cmp_unregistered' },
      auth: { ...authA, authorized_company_ids: ['cmp_unregistered'] },
      source_refs: [{ type: 'document_chunk', document_id: docId, chunk_id: chunkId }],
    });
    expect(unregistered.status).toBe('INVALID_INPUT');
  });
});
