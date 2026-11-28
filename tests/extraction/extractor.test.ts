import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EXTRACTION_PROMPT_PATH,
  DefaultMemoryExtraction,
  ExtractionValidationError,
  buildExtractionUserPrompt,
  deduplicateAndMergeCandidates,
  loadSystemPromptFromFile,
  parseAndAdaptExtraction,
  parseAndAdaptExtractionBatch,
  partitionEvidencesIntoBatches,
  rewriteSourceMarkers,
  type SourceEvidence,
} from '../../src/extraction/index.js';
import type { CandidateMemory } from '../../src/domain/memory.js';
import type { MemoryStorage } from '../../src/domain/ports.js';
import type { SourceRef } from '../../src/domain/primitives.js';
import {
  ChatProviderUnavailableError,
  OpenAICompatibleChatProvider,
  createOpenAICompatibleChatProviderFromEnv,
  parseDotEnvContent,
  type ChatCompletionProvider,
  type ChatCompletionRequest,
} from '../../src/providers/llm-chat.js';

const baseAuth = {
  principal_id: 'tester_01',
  actor_type: 'system' as const,
  authorized_company_ids: ['C_TEST_01', 'C_TEST_02'],
  capabilities: ['read' as const],
};

function createStubStorage(
  texts: Record<string, { companyId: string; text: string; page?: number | null; section?: string | null }>,
): Pick<MemoryStorage, 'resolveSources'> {
  return {
    async resolveSources(input) {
      const sources = input.source_refs.map((ref) => {
        const key = ref.type === 'document_chunk' ? ref.chunk_id : ref.message_id;
        const found = texts[key];
        if (!found) {
          return { status: 'MISSING' as const, ref, reason: 'Not found in stub' };
        }
        return {
          status: 'FOUND' as const,
          evidence: {
            ref,
            company_id: found.companyId,
            available_at: '2025-11-05T00:00:00.000Z',
            text: found.text,
            relative_path: `docs/${key}.md`,
            page: found.page ?? 1,
            section: found.section ?? '测试章节',
          },
        };
      });
      const foundCount = sources.filter((s) => s.status === 'FOUND').length;
      if (foundCount === 0) {
        return {
          request_id: input.request_id,
          status: 'NO_MATCH',
          error: { code: 'NO_MATCH', message: 'All missing', retryable: false },
        };
      }
      if (foundCount < sources.length) {
        return {
          request_id: input.request_id,
          status: 'PARTIAL',
          data: { sources },
          error: { code: 'SOURCE_UNAVAILABLE', message: 'Partial missing', retryable: false },
        };
      }
      return { request_id: input.request_id, status: 'OK', data: { sources } };
    },
  };
}

function createScriptedChat(
  responder: (req: ChatCompletionRequest, callIndex: number) => string | Promise<string>,
): { provider: ChatCompletionProvider; calls: ChatCompletionRequest[] } {
  const calls: ChatCompletionRequest[] = [];
  const provider: ChatCompletionProvider = {
    model: 'mock-llm',
    async complete(req) {
      const idx = calls.length;
      calls.push(req);
      return responder(req, idx);
    },
  };
  return { provider, calls };
}

describe('Extraction prompt and batching', () => {
  it('loads the formal extraction_v1.1.md prompt with [Sn] and AI-context rules', () => {
    const prompt = loadSystemPromptFromFile(DEFAULT_EXTRACTION_PROMPT_PATH);
    expect(prompt).toContain('[S1]');
    expect(prompt).toContain('source_refs[0]');
    expect(prompt).toContain('AI/Agent 历史回复仅作辅助上下文');
    expect(prompt).toContain('待分析数据');
  });

  it('partitions evidences deterministically without dropping oversized chunks', () => {
    const mk = (id: string, len: number): SourceEvidence => ({
      ref: { type: 'document_chunk', document_id: 'doc_1', chunk_id: id },
      company_id: 'C_TEST_01',
      available_at: '2025-03-20T00:00:00.000Z',
      text: 'x'.repeat(len),
      relative_path: `docs/${id}.md`,
      page: 1,
      section: null,
    });
    const batches = partitionEvidencesIntoBatches([mk('c1', 60), mk('c2', 50), mk('c3', 150), mk('c4', 40)], {
      maxCharsPerBatch: 100,
      maxEvidencesPerBatch: 2,
    });
    expect(batches.map((b) => b.map((e) => (e.ref.type === 'document_chunk' ? e.ref.chunk_id : '')))).toEqual([
      ['c1'],
      ['c2'],
      ['c3'],
      ['c4'],
    ]);
  });

  it('separates document and context sources and injects retry feedback', () => {
    const prompt = buildExtractionUserPrompt({
      companyId: 'C_TEST_01',
      companyName: '星辰精密科技（synthetic）',
      evidences: [
        {
          ref: { type: 'document_chunk', document_id: 'doc_1', chunk_id: 'chk_1' },
          company_id: 'C_TEST_01',
          available_at: '2025-03-20T00:00:00.000Z',
          text: '主营压铸件。',
          relative_path: 'docs/chk_1.md',
          page: 2,
          section: '主营业务',
        },
        {
          ref: { type: 'context_message', context_id: 'ctx_1', message_id: 'msg_1' },
          company_id: 'C_TEST_01',
          available_at: '2026-04-10T00:00:00.000Z',
          text: '审核员指出客户集中度存在风险。',
          relative_path: 'contexts/ctx_1.md',
          page: null,
          section: null,
        },
      ],
      batchIndex: 0,
      batchTotal: 2,
      retryFeedback: 'Fix [S2] index bounds',
    });
    expect(prompt).toContain('第 1 / 2 批');
    expect(prompt).toContain('### 文档分块来源');
    expect(prompt).toContain('### 对话与工作记录来源');
    expect(prompt).toContain('<source_data>');
    expect(prompt).toContain('Fix [S2] index bounds');
  });
});

describe('Extraction adapter (strict & candidate-level isolation)', () => {
  it('maps tracking_kind, status_suggestions, [S1] markers, and sorts report_periods (tc_003)', () => {
    const allowed: SourceRef[] = [
      { type: 'document_chunk', document_id: 'doc_011', chunk_id: 'chk_003' },
    ];
    const rawJson = JSON.stringify({
      company_profile: null,
      financial_characteristics: null,
      major_event: [
        {
          topic_key: 'regulatory_legal_event',
          title: '收到中国证监会立案告知书',
          body_markdown: '2025年11月4日公司收到证监会《立案告知书》，目前调查尚在进行中[S1]。',
          source_refs: [{ source_type: 'document_chunk', document_id: 'doc_011', chunk_id: 'chk_003' }],
          time_info: {
            event_time: '2025-11-04',
            report_periods: ['2023', '2022'],
            effective_from: null,
            effective_to: null,
            status_as_of: null,
            work_time: null,
          },
        },
      ],
      tracking_issue: [
        {
          topic_key: 'regulatory_attention',
          title: '证监会立案调查进展跟踪',
          body_markdown: '因涉嫌2022-2023年虚增营收被证监会立案，调查进行中[S1]。',
          source_refs: [{ source_type: 'document_chunk', document_id: 'doc_011', chunk_id: 'chk_003' }],
          time_info: {
            event_time: null,
            report_periods: ['2023', '2022'],
            effective_from: null,
            effective_to: null,
            status_as_of: '2025-11-05',
            work_time: null,
          },
          tracking_kind: 'independent_risk',
          tracking_status: 'in_progress',
        },
      ],
      review_record: null,
    });

    const { candidates } = parseAndAdaptExtraction({
      rawText: `\`\`\`json\n${rawJson}\n\`\`\``,
      companyId: 'C_TEST_02',
      allowedSourceRefs: allowed,
    });

    expect(candidates).toHaveLength(2);
    expect(candidates[0]?.memory_type).toBe('event');
    expect(candidates[0]?.report_periods).toEqual(['2022', '2023']);
    expect(candidates[1]?.memory_type).toBe('risk');
    expect(candidates[1]?.status_suggestions?.origin).toBe('extraction');
    expect(candidates[1]?.status_suggestions?.tracking_status).toBe('in_progress');
    expect(candidates[1]?.status_suggestions?.status_as_of).toBe('2025-11-05');
  });

  it('keeps distinct major events with the same topic_key separate (tc_002)', () => {
    const allowed: SourceRef[] = [
      { type: 'document_chunk', document_id: 'doc_002', chunk_id: 'chk_005' },
    ];
    const rawJson = JSON.stringify({
      company_profile: null,
      financial_characteristics: null,
      major_event: [
        {
          topic_key: 'regulatory_legal_event',
          title: '供应商甲公司合同违约诉讼',
          body_markdown: '2025年8月12日收到供应商甲公司合同违约诉讼，涉案4200万元[S1]。',
          source_refs: [{ source_type: 'document_chunk', document_id: 'doc_002', chunk_id: 'chk_005' }],
          time_info: {
            event_time: '2025-08-12',
            report_periods: [],
            effective_from: null,
            effective_to: null,
            status_as_of: null,
            work_time: null,
          },
        },
        {
          topic_key: 'regulatory_legal_event',
          title: '物流服务商乙公司运费纠纷诉讼',
          body_markdown: '2025年9月1日收到物流服务商乙公司运费纠纷诉讼，涉案850万元[S1]。',
          source_refs: [{ source_type: 'document_chunk', document_id: 'doc_002', chunk_id: 'chk_005' }],
          time_info: {
            event_time: '2025-09-01',
            report_periods: [],
            effective_from: null,
            effective_to: null,
            status_as_of: null,
            work_time: null,
          },
        },
      ],
      tracking_issue: null,
      review_record: null,
    });

    const { candidates } = parseAndAdaptExtraction({
      rawText: rawJson,
      companyId: 'C_TEST_01',
      allowedSourceRefs: allowed,
    });
    const deduped = deduplicateAndMergeCandidates(candidates);
    expect(deduped.candidates).toHaveLength(2);
    expect(deduped.droppedDuplicateCount).toBe(0);
  });

  it('rejects hallucinated source_refs, out-of-range [Sn], and unauthorized system fields', () => {
    const allowed: SourceRef[] = [
      { type: 'document_chunk', document_id: 'doc_001', chunk_id: 'chk_001' },
    ];
    const hallucinated = JSON.stringify({
      company_profile: [
        {
          topic_key: 'main_business',
          title: '主营业务',
          body_markdown: '测试正文[S1]',
          source_refs: [{ source_type: 'document_chunk', document_id: 'doc_001', chunk_id: 'chk_FAKE' }],
          time_info: null,
        },
      ],
      financial_characteristics: null,
      major_event: null,
      tracking_issue: null,
      review_record: null,
    });
    expect(() =>
      parseAndAdaptExtraction({ rawText: hallucinated, companyId: 'C_TEST_01', allowedSourceRefs: allowed }),
    ).toThrow(ExtractionValidationError);

    const badMarker = JSON.stringify({
      company_profile: [
        {
          topic_key: 'main_business',
          title: '主营业务',
          body_markdown: '错误越界引用[S2]',
          source_refs: [{ source_type: 'document_chunk', document_id: 'doc_001', chunk_id: 'chk_001' }],
          time_info: null,
        },
      ],
      financial_characteristics: null,
      major_event: null,
      tracking_issue: null,
      review_record: null,
    });
    expect(() =>
      parseAndAdaptExtraction({ rawText: badMarker, companyId: 'C_TEST_01', allowedSourceRefs: allowed }),
    ).toThrow(ExtractionValidationError);
  });

  it('isolates invalid sibling candidates in batch mode while keeping valid ones', () => {
    const allowed: SourceRef[] = [
      { type: 'document_chunk', document_id: 'doc_001', chunk_id: 'chk_001' },
    ];
    const mixedJson = JSON.stringify({
      company_profile: [
        {
          topic_key: 'main_business',
          title: '主营业务',
          body_markdown: '主营精密铝合金压铸件[S1]。',
          source_refs: [{ source_type: 'document_chunk', document_id: 'doc_001', chunk_id: 'chk_001' }],
          time_info: null,
        },
        {
          topic_key: 'nonexistent_topic',
          title: '非法主题',
          body_markdown: '不应通过[S1]。',
          source_refs: [{ source_type: 'document_chunk', document_id: 'doc_001', chunk_id: 'chk_001' }],
          time_info: null,
        },
      ],
      financial_characteristics: null,
      major_event: null,
      tracking_issue: null,
      review_record: null,
    });

    const batch = parseAndAdaptExtractionBatch({
      rawText: mixedJson,
      companyId: 'C_TEST_01',
      allowedSourceRefs: allowed,
    });
    expect(batch.candidates).toHaveLength(1);
    expect(batch.candidates[0]?.topic_key).toBe('main_business');
    expect(batch.dropped).toHaveLength(1);
    expect(batch.dropped[0]?.stage).toBe('schema');
  });
});

describe('Intra-batch deduplication and [Sn] reindexing', () => {
  it('rewrites [Sn] markers in a single pass without swap collisions', () => {
    const map = new Map<number, number>([
      [1, 2],
      [2, 1],
    ]);
    expect(rewriteSourceMarkers('营收[S1]，毛利率[S2]。', map)).toBe('营收[S2]，毛利率[S1]。');
  });

  it('merges same-topic financial candidates across chunks and reindexes [Sn]', () => {
    const ref1: SourceRef = { type: 'document_chunk', document_id: 'doc_1', chunk_id: 'chk_1' };
    const ref2: SourceRef = { type: 'document_chunk', document_id: 'doc_2', chunk_id: 'chk_2' };
    const c1: CandidateMemory = {
      candidate_id: 'cand_1',
      company_id: 'C_TEST_01',
      memory_category: 'financial_characteristics',
      memory_type: 'company_fact',
      topic_key: 'revenue_performance',
      title: '营业收入规模与增长',
      body: '2023年营收15.20亿元[S1]。',
      source_refs: [ref1],
      report_periods: ['2023'],
      related_memory_ids: [],
    };
    const c2: CandidateMemory = {
      candidate_id: 'cand_2',
      company_id: 'C_TEST_01',
      memory_category: 'financial_characteristics',
      memory_type: 'company_fact',
      topic_key: 'revenue_performance',
      title: '营业收入规模与增长',
      body: '2024年营收18.60亿元，同比增长22.37%[S1]。',
      source_refs: [ref2],
      report_periods: ['2024'],
      related_memory_ids: [],
    };

    const { candidates, mergedCount } = deduplicateAndMergeCandidates([c1, c2]);
    expect(mergedCount).toBe(1);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.source_refs).toEqual([ref1, ref2]);
    expect(candidates[0]?.report_periods).toEqual(['2023', '2024']);
    expect(candidates[0]?.body).toContain('15.20亿元[S1]');
    expect(candidates[0]?.body).toContain('18.60亿元，同比增长22.37%[S2]');
  });
});

describe('DefaultMemoryExtraction port', () => {
  it('enforces entrance gate order: INVALID_INPUT(header) -> UNSUPPORTED_SUBJECT -> FORBIDDEN -> INVALID_INPUT(body)', async () => {
    const { provider } = createScriptedChat(() => '{}');
    const extractor = new DefaultMemoryExtraction({
      storage: createStubStorage({}),
      chatProvider: provider,
      systemPrompt: 'system',
    });

    const userRes = await extractor.extractCandidates({
      request_id: 'req_1',
      subject: { type: 'user', id: 'U_01' },
      auth: baseAuth,
      source_refs: [],
    });
    expect(userRes.status).toBe('UNSUPPORTED_SUBJECT');

    const forbiddenRes = await extractor.extractCandidates({
      request_id: 'req_2',
      subject: { type: 'company', id: 'C_UNAUTHORIZED' },
      auth: baseAuth,
      source_refs: [{ type: 'document_chunk', document_id: 'doc_1', chunk_id: 'chk_1' }],
    });
    expect(forbiddenRes.status).toBe('FORBIDDEN');

    const invalidRes = await extractor.extractCandidates({
      request_id: 'req_3',
      subject: { type: 'company', id: 'C_TEST_01' },
      auth: baseAuth,
      source_refs: [],
    });
    expect(invalidRes.status).toBe('INVALID_INPUT');
  });

  it('returns ERROR/MODEL_UNAVAILABLE when chatProvider is null', async () => {
    const extractor = new DefaultMemoryExtraction({
      storage: createStubStorage({
        chk_1: { companyId: 'C_TEST_01', text: '2024年营收18.6亿元。' },
      }),
      chatProvider: null,
      systemPrompt: 'system',
    });

    const res = await extractor.extractCandidates({
      request_id: 'req_no_model',
      subject: { type: 'company', id: 'C_TEST_01' },
      auth: baseAuth,
      source_refs: [{ type: 'document_chunk', document_id: 'doc_1', chunk_id: 'chk_1' }],
    });
    expect(res.status).toBe('ERROR');
    if (res.status === 'ERROR') {
      expect(res.error.code).toBe('MODEL_UNAVAILABLE');
    }
  });

  it('returns OK with empty candidates on noise-only input (tc_005)', async () => {
    const { provider } = createScriptedChat(() =>
      JSON.stringify({
        company_profile: null,
        financial_characteristics: null,
        major_event: null,
        tracking_issue: null,
        review_record: null,
      }),
    );
    const extractor = new DefaultMemoryExtraction({
      storage: createStubStorage({
        msg_001: { companyId: 'C_TEST_01', text: '你好，今天北交所几点收盘？' },
      }),
      chatProvider: provider,
      systemPrompt: 'system',
    });

    const res = await extractor.extractCandidates({
      request_id: 'req_noise',
      subject: { type: 'company', id: 'C_TEST_01' },
      auth: baseAuth,
      source_refs: [{ type: 'context_message', context_id: 'ctx_002', message_id: 'msg_001' }],
    });

    expect(res.status).toBe('OK');
    if (res.status === 'OK') {
      expect(res.data.candidates).toEqual([]);
      expect(res.data.failures).toEqual([]);
    }
  });

  it('retries with feedback on invalid JSON and succeeds on retry', async () => {
    const { provider, calls } = createScriptedChat((_req, idx) => {
      if (idx === 0) return 'not valid json';
      return JSON.stringify({
        company_profile: [
          {
            topic_key: 'main_business',
            title: '主营业务',
            body_markdown: '公司主营汽车精密压铸件[S1]。',
            source_refs: [{ source_type: 'document_chunk', document_id: 'doc_1', chunk_id: 'chk_1' }],
            time_info: null,
          },
        ],
        financial_characteristics: null,
        major_event: null,
        tracking_issue: null,
        review_record: null,
      });
    });

    const extractor = new DefaultMemoryExtraction({
      storage: createStubStorage({
        chk_1: { companyId: 'C_TEST_01', text: '公司主营汽车精密压铸件。' },
      }),
      chatProvider: provider,
      systemPrompt: 'system',
      maxRetries: 1,
    });

    const res = await extractor.extractCandidates({
      request_id: 'req_retry_ok',
      subject: { type: 'company', id: 'C_TEST_01' },
      auth: baseAuth,
      source_refs: [{ type: 'document_chunk', document_id: 'doc_1', chunk_id: 'chk_1' }],
    });

    expect(calls).toHaveLength(2);
    expect(calls[1]?.messages[1]?.content).toContain('上次输出校验失败');
    expect(res.status).toBe('OK');
    if (res.status === 'OK') {
      expect(res.data.candidates).toHaveLength(1);
    }
  });

  it('returns PARTIAL with valid candidates and failures when one candidate remains invalid after retry', async () => {
    const { provider, calls } = createScriptedChat(() =>
      JSON.stringify({
        company_profile: [
          {
            topic_key: 'main_business',
            title: '主营业务',
            body_markdown: '主营精密铝合金压铸件[S1]。',
            source_refs: [{ source_type: 'document_chunk', document_id: 'doc_1', chunk_id: 'chk_1' }],
            time_info: null,
          },
          {
            topic_key: 'ownership',
            title: '股权结构',
            body_markdown: '伪造来源[S1]。',
            source_refs: [{ source_type: 'document_chunk', document_id: 'doc_1', chunk_id: 'chk_FAKE' }],
            time_info: null,
          },
        ],
        financial_characteristics: null,
        major_event: null,
        tracking_issue: null,
        review_record: null,
      }),
    );

    const extractor = new DefaultMemoryExtraction({
      storage: createStubStorage({
        chk_1: { companyId: 'C_TEST_01', text: '主营精密铝合金压铸件。' },
      }),
      chatProvider: provider,
      systemPrompt: 'system',
      maxRetries: 1,
    });

    const res = await extractor.extractCandidates({
      request_id: 'req_partial_candidate',
      subject: { type: 'company', id: 'C_TEST_01' },
      auth: baseAuth,
      source_refs: [{ type: 'document_chunk', document_id: 'doc_1', chunk_id: 'chk_1' }],
    });

    expect(calls).toHaveLength(2);
    expect(res.status).toBe('PARTIAL');
    if (res.status === 'PARTIAL') {
      expect(res.data.candidates).toHaveLength(1);
      expect(res.data.candidates[0]?.topic_key).toBe('main_business');
      expect(res.data.failures).toHaveLength(1);
      expect(res.data.failures[0]?.stage).toBe('evidence');
    }
  });

  it('runs multi-batch extraction and merges same-topic financial candidates with reindexed [Sn]', async () => {
    const { provider, calls } = createScriptedChat((_req, idx) => {
      if (idx === 0) {
        return JSON.stringify({
          company_profile: null,
          financial_characteristics: [
            {
              topic_key: 'revenue_performance',
              title: '营业收入规模与增长',
              body_markdown: '2023年营业收入15.20亿元[S1]。',
              source_refs: [{ source_type: 'document_chunk', document_id: 'doc_1', chunk_id: 'chk_1' }],
              time_info: {
                event_time: null,
                report_periods: ['2023'],
                effective_from: null,
                effective_to: null,
                status_as_of: null,
                work_time: null,
              },
            },
          ],
          major_event: null,
          tracking_issue: null,
          review_record: null,
        });
      }
      return JSON.stringify({
        company_profile: null,
        financial_characteristics: [
          {
            topic_key: 'revenue_performance',
            title: '营业收入规模与增长',
            body_markdown: '2024年营业收入18.60亿元，同比增长22.37%[S1]。',
            source_refs: [{ source_type: 'document_chunk', document_id: 'doc_2', chunk_id: 'chk_2' }],
            time_info: {
              event_time: null,
              report_periods: ['2024'],
              effective_from: null,
              effective_to: null,
              status_as_of: null,
              work_time: null,
            },
          },
        ],
        major_event: null,
        tracking_issue: null,
        review_record: null,
      });
    });

    const extractor = new DefaultMemoryExtraction({
      storage: createStubStorage({
        chk_1: { companyId: 'C_TEST_01', text: '2023年营收15.20亿元。' },
        chk_2: { companyId: 'C_TEST_01', text: '2024年营收18.60亿元。' },
      }),
      chatProvider: provider,
      systemPrompt: 'system',
      batchOptions: { maxEvidencesPerBatch: 1 },
    });

    const res = await extractor.extractCandidates({
      request_id: 'req_multi_batch',
      subject: { type: 'company', id: 'C_TEST_01' },
      auth: baseAuth,
      source_refs: [
        { type: 'document_chunk', document_id: 'doc_1', chunk_id: 'chk_1' },
        { type: 'document_chunk', document_id: 'doc_2', chunk_id: 'chk_2' },
      ],
    });

    expect(calls).toHaveLength(2);
    expect(res.status).toBe('OK');
    if (res.status === 'OK') {
      expect(res.data.candidates).toHaveLength(1);
      expect(res.data.candidates[0]?.source_refs).toHaveLength(2);
      expect(res.data.candidates[0]?.report_periods).toEqual(['2023', '2024']);
      expect(res.data.candidates[0]?.body).toContain('[S1]');
      expect(res.data.candidates[0]?.body).toContain('[S2]');
    }
  });

  it('rejects cross-company evidence returned by storage and maps provider unavailability', async () => {
    const { provider } = createScriptedChat(() => {
      throw new ChatProviderUnavailableError('DeepSeek HTTP 503', { retryable: false });
    });

    const crossCompanyExtractor = new DefaultMemoryExtraction({
      storage: createStubStorage({
        chk_other: { companyId: 'C_TEST_02', text: '其他公司的敏感资料' },
      }),
      chatProvider: provider,
      systemPrompt: 'system',
    });

    const crossRes = await crossCompanyExtractor.extractCandidates({
      request_id: 'req_cross',
      subject: { type: 'company', id: 'C_TEST_01' },
      auth: baseAuth,
      source_refs: [{ type: 'document_chunk', document_id: 'doc_x', chunk_id: 'chk_other' }],
    });
    expect(crossRes.status).toBe('ERROR');
    if (crossRes.status === 'ERROR') {
      expect(crossRes.error.code).toBe('SOURCE_UNAVAILABLE');
    }

    const modelFailExtractor = new DefaultMemoryExtraction({
      storage: createStubStorage({
        chk_1: { companyId: 'C_TEST_01', text: '合法资料' },
      }),
      chatProvider: provider,
      systemPrompt: 'system',
      maxRetries: 1,
    });
    const modelRes = await modelFailExtractor.extractCandidates({
      request_id: 'req_model_err',
      subject: { type: 'company', id: 'C_TEST_01' },
      auth: baseAuth,
      source_refs: [{ type: 'document_chunk', document_id: 'doc_1', chunk_id: 'chk_1' }],
    });
    expect(modelRes.status).toBe('ERROR');
    if (modelRes.status === 'ERROR') {
      expect(modelRes.error.code).toBe('MODEL_UNAVAILABLE');
      expect(modelRes.error.retryable).toBe(false);
    }
  });

  it('creates OpenAI-compatible provider from DEEPSEEK env vars and returns null when unset', () => {
    expect(createOpenAICompatibleChatProviderFromEnv({})).toBeNull();
    const provider = createOpenAICompatibleChatProviderFromEnv({
      DEEPSEEK_API_KEY: 'sk-test-synthetic-key',
      DEEPSEEK_MODEL: 'deepseek-chat',
    });
    expect(provider?.model).toBe('deepseek-chat');

    const compat = createOpenAICompatibleChatProviderFromEnv({
      LLM_API_KEY: 'sk-test-synthetic-key',
      LLM_BASE_URL: 'https://api.deepseek.com/v1',
      LLM_MODEL: 'deepseek-reasoner',
    });
    expect(compat?.model).toBe('deepseek-reasoner');
  });

  it('parses .env files safely with UTF-8 BOM, comments, quotes, and export prefix', () => {
    const parsed = parseDotEnvContent(
      '\uFEFF' +
        [
          '# comment line',
          'DEEPSEEK_API_KEY="sk-quoted-value"',
          "export DEEPSEEK_MODEL='deepseek-chat'",
          'LLM_BASE_URL=https://api.deepseek.com # inline comment',
          'EMPTY_VALUE=',
        ].join('\r\n'),
    );

    expect(parsed).toEqual({
      DEEPSEEK_API_KEY: 'sk-quoted-value',
      DEEPSEEK_MODEL: 'deepseek-chat',
      LLM_BASE_URL: 'https://api.deepseek.com',
      EMPTY_VALUE: '',
    });
  });

  it('rejects non-HTTP(S) or credential-bearing chat provider endpoints', () => {
    expect(
      () =>
        new OpenAICompatibleChatProvider({
          endpoint: 'file:///etc/passwd',
          apiKey: 'sk-test',
          model: 'deepseek-chat',
        }),
    ).toThrow(/http or https/i);

    expect(
      () =>
        new OpenAICompatibleChatProvider({
          endpoint: 'https://user:pass@api.deepseek.com/v1/chat/completions',
          apiKey: 'sk-test',
          model: 'deepseek-chat',
        }),
    ).toThrow(/credentials/i);
  });

  it('propagates FORBIDDEN/INVALID_INPUT from storage and handles storage exceptions cleanly', async () => {
    const { provider } = createScriptedChat(() => '{}');
    const throwingExtractor = new DefaultMemoryExtraction({
      storage: {
        async resolveSources() {
          throw new Error('disk failure');
        },
      },
      chatProvider: provider,
      systemPrompt: 'system',
    });
    const errRes = await throwingExtractor.extractCandidates({
      request_id: 'req_throw',
      subject: { type: 'company', id: 'C_TEST_01' },
      auth: baseAuth,
      source_refs: [{ type: 'document_chunk', document_id: 'doc_1', chunk_id: 'chk_1' }],
    });
    expect(errRes.status).toBe('ERROR');
    if (errRes.status === 'ERROR') {
      expect(errRes.error.code).toBe('INCONSISTENT_STORAGE');
    }

    const forbiddenStorageExtractor = new DefaultMemoryExtraction({
      storage: {
        async resolveSources(input) {
          return {
            request_id: input.request_id,
            status: 'FORBIDDEN',
            error: { code: 'FORBIDDEN', message: 'Revoked at storage', retryable: false },
          };
        },
      },
      chatProvider: provider,
      systemPrompt: 'system',
    });
    const forbiddenRes = await forbiddenStorageExtractor.extractCandidates({
      request_id: 'req_storage_forbidden',
      subject: { type: 'company', id: 'C_TEST_01' },
      auth: baseAuth,
      source_refs: [{ type: 'document_chunk', document_id: 'doc_1', chunk_id: 'chk_1' }],
    });
    expect(forbiddenRes.status).toBe('FORBIDDEN');
  });

  it('deduplicates repeated input source_refs before calling storage and preserves tracking status_suggestions on dedup', async () => {
    let receivedCount = 0;
    const { provider } = createScriptedChat(() =>
      JSON.stringify({
        company_profile: null,
        financial_characteristics: null,
        major_event: null,
        tracking_issue: [
          {
            topic_key: 'regulatory_attention',
            title: '证监会立案调查进展跟踪',
            body_markdown: '调查正在进行中[S1]。',
            source_refs: [{ source_type: 'document_chunk', document_id: 'doc_1', chunk_id: 'chk_1' }],
            time_info: {
              event_time: null,
              report_periods: [],
              effective_from: null,
              effective_to: null,
              status_as_of: '2025-11-05',
              work_time: null,
            },
            tracking_kind: 'independent_risk',
            tracking_status: 'in_progress',
          },
          {
            topic_key: 'regulatory_attention',
            title: '证监会立案调查进展跟踪',
            body_markdown: '调查正在进行中[S1]。',
            source_refs: [{ source_type: 'document_chunk', document_id: 'doc_1', chunk_id: 'chk_1' }],
            time_info: {
              event_time: null,
              report_periods: [],
              effective_from: null,
              effective_to: null,
              status_as_of: '2025-11-05',
              work_time: null,
            },
            tracking_kind: 'independent_risk',
            tracking_status: 'in_progress',
          },
        ],
        review_record: null,
      }),
    );

    const baseStub = createStubStorage({
      chk_1: { companyId: 'C_TEST_01', text: '证监会立案调查进行中。' },
    });
    const extractor = new DefaultMemoryExtraction({
      storage: {
        async resolveSources(input) {
          receivedCount = input.source_refs.length;
          return baseStub.resolveSources(input);
        },
      },
      chatProvider: provider,
      systemPrompt: 'system',
    });

    const ref: SourceRef = { type: 'document_chunk', document_id: 'doc_1', chunk_id: 'chk_1' };
    const res = await extractor.extractCandidates({
      request_id: 'req_dedup_refs',
      subject: { type: 'company', id: 'C_TEST_01' },
      auth: baseAuth,
      source_refs: [ref, ref],
    });

    expect(receivedCount).toBe(1);
    expect(res.status).toBe('OK');
    if (res.status === 'OK') {
      expect(res.data.candidates).toHaveLength(1);
      expect(res.data.candidates[0]?.status_suggestions?.tracking_status).toBe('in_progress');
    }
  });
});
