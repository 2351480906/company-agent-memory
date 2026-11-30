import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DefaultMemoryExtraction } from '../../src/extraction/index.js';
import type { ChatCompletionProvider } from '../../src/providers/llm-chat.js';
import { openStorageDatabase } from '../../src/storage/database.js';
import { SourceStorage } from '../../src/storage/source-store.js';
import { temporaryDirectory } from '../storage/temp-dir.js';

const stores: SourceStorage[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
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
