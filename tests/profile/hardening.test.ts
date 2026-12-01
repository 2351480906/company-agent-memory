import { expect, it } from 'vitest';
import type { z } from 'zod';
import type { HistoricalSnapshot, MemoryHit } from '../../src/domain/memory.js';
import { sourceEvidenceSchema, type RetrievalResult } from '../../src/domain/operations.js';
import type { MemoryRetrieval } from '../../src/domain/ports.js';
import type { SourceRef } from '../../src/domain/primitives.js';
import { DefaultCompanyProfile, SynthesisValidationError, parseAndAdaptSynthesis } from '../../src/profile/index.js';
import { buildSynthesisUserPrompt } from '../../src/profile/synthesis-prompt-builder.js';

type SourceEvidence = z.infer<typeof sourceEvidenceSchema>;
const supported = (text: string, citationKeys: string[] = ['MREF_1']) => ({ text, citation_keys: citationKeys });

const auth = {
  principal_id: 'profile_reviewer',
  actor_type: 'system' as const,
  authorized_company_ids: ['cmp_profile'],
  capabilities: ['read' as const],
};
const subject = { type: 'company' as const, id: 'cmp_profile' };
const ref: SourceRef = { type: 'document_chunk', document_id: 'doc_profile', chunk_id: 'chunk_profile' };

function hit(overrides: Partial<MemoryHit['metadata']> & { body?: string } = {}): MemoryHit {
  const { body, ...metadata } = overrides;
  return {
    metadata: {
      memory_id: 'mem_profile',
      company_id: 'cmp_profile',
      memory_category: 'company_profile',
      memory_type: 'company_fact',
      topic_key: 'main_business',
      title: '主营业务',
      source_refs: [ref],
      related_memory_ids: [],
      version: 1,
      lifecycle_status: 'active',
      verification_status: 'verified',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      ...metadata,
    },
    body: body ?? '公司主营精密制造[S1]。',
    match_reason: ['metadata_filter'],
  };
}

function evidence(sourceRef: SourceRef = ref, overrides: Partial<SourceEvidence> = {}): SourceEvidence {
  return {
    ref: sourceRef,
    company_id: 'cmp_profile',
    available_at: '2026-01-01T00:00:00.000Z',
    text: '公司主营精密制造。',
    relative_path: 'companies/cmp_profile/documents/doc_profile/chunks/chunk_profile.md',
    page: null,
    section: null,
    ...overrides,
  };
}

function snapshot(memoryHit: MemoryHit = hit(), overrides: Partial<HistoricalSnapshot> = {}): HistoricalSnapshot {
  return {
    memory_id: memoryHit.metadata.memory_id,
    version: memoryHit.metadata.version,
    changed_at: memoryHit.metadata.updated_at,
    metadata: memoryHit.metadata,
    body: memoryHit.body,
    content_hash: 'a'.repeat(64),
    ...overrides,
  };
}

function result(params: {
  status?: 'OK' | 'PARTIAL';
  hits?: MemoryHit[];
  history?: HistoricalSnapshot[];
  evidence?: SourceEvidence[];
  candidateCount?: number;
} = {}): RetrievalResult {
  const hits = params.hits ?? [hit()];
  const status = params.status ?? 'OK';
  const data = {
    hits,
    history: params.history ?? [],
    evidence: params.evidence ?? [evidence()],
    diagnostics: { candidate_count: params.candidateCount ?? hits.length, fallback_steps: ['complete_metadata_selection'], warnings: status === 'PARTIAL' ? ['Controlled incomplete scope'] : [] },
  };
  if (status === 'PARTIAL') {
    return {
      request_id: 'req_profile_hardening',
      status: 'PARTIAL',
      data,
      error: { code: 'SOURCE_UNAVAILABLE', message: 'Controlled incomplete scope', retryable: false },
    };
  }
  return { request_id: 'req_profile_hardening', status: 'OK', data };
}

function serviceWith(retrievalResult: RetrievalResult, onModelCall?: () => void): DefaultCompanyProfile {
  const retrieval: Pick<MemoryRetrieval, 'retrieveForRead'> = {
    async retrieveForRead(input) { return { ...retrievalResult, request_id: input.request_id }; },
  };
  return new DefaultCompanyProfile({
    retrieval,
    ...(onModelCall ? { chatProvider: { model: 'must-not-run', async complete() { onModelCall(); return '{}'; } } } : {}),
  });
}

const profileRequest = { request_id: 'req_profile_hardening', subject, auth, as_of: null };

it.each([
  ['OK candidate_count differs from unique hits', result({ candidateCount: 2 })],
  ['PARTIAL candidate_count is smaller than returned hits', result({ status: 'PARTIAL', candidateCount: 0 })],
  ['inactive hit appears in the active complete scope', result({ hits: [hit({ lifecycle_status: 'invalidated' })] })],
])('rejects inconsistent complete-scope envelope: %s', async (_name, retrievalResult) => {
  const response = await serviceWith(retrievalResult).getCompanyProfile(profileRequest);
  expect(response.status).toBe('ERROR');
  if (response.status === 'ERROR') expect(response.error.code).toBe('INCONSISTENT_STORAGE');
});

it('rejects a hit published after the historical cutoff', async () => {
  const future = hit({ updated_at: '2026-02-01T00:00:00.000Z' });
  const response = await serviceWith(result({ hits: [future], history: [snapshot(future)] })).getCompanyProfile({
    ...profileRequest,
    as_of: '2026-01-15T00:00:00.000Z',
  });
  expect(response.status).toBe('ERROR');
  if (response.status === 'ERROR') expect(response.error.code).toBe('INCONSISTENT_STORAGE');
});

it.each([
  ['missing matching history', []],
  ['cross-company history', [snapshot(hit(), { metadata: hit({ company_id: 'cmp_other' }).metadata })]],
  ['future history', [snapshot(hit(), { changed_at: '2026-02-01T00:00:00.000Z', metadata: hit({ updated_at: '2026-02-01T00:00:00.000Z' }).metadata })]],
  ['duplicate history identity', [snapshot(), snapshot()]],
  ['history body differs from hit', [snapshot(hit(), { body: '被替换的历史正文[S1]。' })]],
])('rejects inconsistent historical envelope: %s', async (_name, history) => {
  const response = await serviceWith(result({ history })).getCompanyProfile({
    ...profileRequest,
    as_of: '2026-01-15T00:00:00.000Z',
  });
  expect(response.status).toBe('ERROR');
  if (response.status === 'ERROR') expect(response.error.code).toBe('INCONSISTENT_STORAGE');
});

it('accepts one matching historical snapshot for each hit', async () => {
  const memoryHit = hit();
  const response = await serviceWith(result({ hits: [memoryHit], history: [snapshot(memoryHit)] })).getCompanyProfile({
    ...profileRequest,
    as_of: '2026-01-15T00:00:00.000Z',
  });
  expect(response.status).toBe('OK');
});

it('does not call the synthesis model when the complete-scope count is inconsistent', async () => {
  let modelCalls = 0;
  const response = await serviceWith(result({ candidateCount: 2 }), () => { modelCalls += 1; }).generateCompanySynthesis({
    request_id: 'req_profile_hardening',
    subject,
    auth,
    query_text: '综合研判',
    as_of: null,
  });
  expect(response.status).toBe('ERROR');
  if (response.status === 'ERROR') expect(response.error.code).toBe('INCONSISTENT_STORAGE');
  expect(modelCalls).toBe(0);
});

it.each([
  ['missing evidence in an OK result', []],
  ['cross-company evidence', [evidence(ref, { company_id: 'cmp_other' })]],
  ['future evidence', [evidence(ref, { available_at: '2026-02-01T00:00:00.000Z' })]],
  ['duplicate evidence', [evidence(), evidence()]],
  ['unrelated extra evidence', [evidence(), evidence({ type: 'document_chunk', document_id: 'doc_extra', chunk_id: 'chunk_extra' })]],
])('rejects inconsistent source evidence: %s', async (_name, sourceEvidence) => {
  const historical = _name === 'future evidence' ? [snapshot()] : [];
  const response = await serviceWith(result({ evidence: sourceEvidence, history: historical })).getCompanyProfile({
    ...profileRequest,
    as_of: _name === 'future evidence' ? '2026-01-15T00:00:00.000Z' : null,
  });
  expect(response.status).toBe('ERROR');
  if (response.status === 'ERROR') expect(response.error.code).toBe('INCONSISTENT_STORAGE');
});

it('allows one verified SourceRef to cover multiple memories', async () => {
  const response = await serviceWith(result({ hits: [hit(), hit({ memory_id: 'mem_shared' })] })).getCompanyProfile(profileRequest);
  expect(response.status).toBe('OK');
});

it('retains untraceable formal memories in a partial Profile with an explicit gap', async () => {
  const missingRef: SourceRef = { type: 'document_chunk', document_id: 'doc_missing', chunk_id: 'chunk_missing' };
  const response = await serviceWith(result({
    status: 'PARTIAL',
    hits: [hit(), hit({ memory_id: 'mem_missing', source_refs: [missingRef] })],
    candidateCount: 2,
  })).getCompanyProfile(profileRequest);
  expect(response.status).toBe('PARTIAL');
  if (response.status === 'PARTIAL') {
    expect(response.data.source_memories).toContainEqual({ memory_id: 'mem_missing', version: 1 });
    expect(response.data.information_gaps.some((gap) => gap.includes('mem_missing@1') && gap.includes('不可追溯'))).toBe(true);
    expect(response.data.body).toContain('【来源不可追溯】');
  }
});

it('passes only fully traceable memories to partial Synthesis', async () => {
  const missingRef: SourceRef = { type: 'document_chunk', document_id: 'doc_missing', chunk_id: 'chunk_missing' };
  let prompt = '';
  const retrievalResult = result({
    status: 'PARTIAL',
    hits: [hit(), hit({ memory_id: 'mem_missing', source_refs: [missingRef] })],
    candidateCount: 2,
  });
  const retrieval: Pick<MemoryRetrieval, 'retrieveForRead'> = {
    async retrieveForRead(input) { return { ...retrievalResult, request_id: input.request_id }; },
  };
  const service = new DefaultCompanyProfile({
    retrieval,
    synthesisSystemPrompt: 'system',
    chatProvider: {
      model: 'controlled',
      async complete(input) {
        prompt = input.messages[1]?.content ?? '';
        return JSON.stringify({
          as_of_info: supported('当前'),
          overall_stance: supported('基于可追溯记忆。'),
          cross_dimension_clues: [],
          highlights_and_risks: { highlights: [], risks_and_concerns: [] },
          information_gaps: [],
          follow_up_focus: [],
          cited_memory_refs: [{ memory_id: 'mem_profile', version: 1, memory_category: 'company_profile', topic_key: 'main_business' }],
        });
      },
    },
  });
  const response = await service.generateCompanySynthesis({
    request_id: 'req_partial_safe_subset', subject, auth, query_text: '综合研判', as_of: null,
  });
  expect(response.status).toBe('PARTIAL');
  expect(prompt).toContain('mem_profile');
  expect(prompt).not.toContain('- memory_id: mem_missing');
  expect(prompt).not.toContain('[mem_missing@v1]');
});

it('does not call the model when a partial result has no traceable memory', async () => {
  let modelCalls = 0;
  const response = await serviceWith(result({ status: 'PARTIAL', evidence: [] }), () => { modelCalls += 1; }).generateCompanySynthesis({
    request_id: 'req_partial_no_safe_memory', subject, auth, query_text: '综合研判', as_of: null,
  });
  expect(response.status).toBe('ERROR');
  expect(modelCalls).toBe(0);
});

it('deterministically reports coverage and gaps for all 41 frozen topics', async () => {
  const emptyResult: RetrievalResult = {
    request_id: 'req_all_topics',
    status: 'NO_MATCH',
    data: { hits: [], history: [], evidence: [], diagnostics: { candidate_count: 0, fallback_steps: ['complete_metadata_selection'], warnings: [] } },
    error: { code: 'NO_MATCH', message: 'No formal memories', retryable: false },
  };
  const response = await serviceWith(emptyResult).getCompanyProfile({ ...profileRequest, request_id: 'req_all_topics' });
  expect(response.status).toBe('OK');
  if (response.status === 'OK') {
    expect(response.data.body).toContain('主题覆盖：0/41');
    for (const topic of ['identity', 'rd_investment', 'other_material_event', 'other_tracking', 'followup_action']) {
      expect(response.data.body).toContain(topic);
    }
    expect(response.data.information_gaps.some((gap) => gap.includes('未记录不等于不存在'))).toBe(true);
  }
});

it('injects deterministic verification, tracking, and unresolved-risk limitations before Synthesis', async () => {
  const hits = [
    hit({ memory_id: 'mem_disputed', verification_status: 'disputed' }),
    hit({
      memory_id: 'mem_tracking', memory_category: 'tracking_issue', memory_type: 'regulatory_issue',
      topic_key: 'regulatory_attention', tracking_status: 'pending', status_as_of: '2026-01-01',
    }),
    hit({
      memory_id: 'mem_risk_open', memory_category: 'tracking_issue', memory_type: 'risk',
      topic_key: 'legal_compliance_followup', risk_status: 'identified',
    }),
    hit({
      memory_id: 'mem_risk_resolved', memory_category: 'tracking_issue', memory_type: 'risk',
      topic_key: 'other_tracking', risk_status: 'resolved',
    }),
  ];
  const retrievalResult = result({ hits, candidateCount: hits.length });
  const retrieval: Pick<MemoryRetrieval, 'retrieveForRead'> = {
    async retrieveForRead(input) { return { ...retrievalResult, request_id: input.request_id }; },
  };
  let prompt = '';
  const service = new DefaultCompanyProfile({
    retrieval,
    synthesisSystemPrompt: 'system',
    chatProvider: {
      model: 'controlled',
      async complete(input) {
        prompt = input.messages[1]?.content ?? '';
        return JSON.stringify({
          as_of_info: supported('当前'), overall_stance: supported('受限观察。'), cross_dimension_clues: [],
          highlights_and_risks: { highlights: [], risks_and_concerns: [] }, information_gaps: [], follow_up_focus: [],
          cited_memory_refs: [{ memory_id: 'mem_disputed', version: 1, memory_category: 'company_profile', topic_key: 'main_business' }],
        });
      },
    },
  });
  const response = await service.generateCompanySynthesis({ request_id: 'req_deterministic_limits', subject, auth, query_text: '研判', as_of: null });
  expect(response.status).toBe('OK');
  expect(prompt).toContain('主题覆盖：4/41');
  expect(prompt).toContain('mem_disputed@v1');
  expect(prompt).toContain('tracking=pending');
  expect(prompt).toContain('risk=identified');
  expect(prompt).not.toContain('未决风险：mem_risk_resolved');
  if (response.status === 'OK') {
    expect(response.data.body).toContain('已记录事项见本报告的信息缺口与限定说明');
    expect(response.data.body).not.toContain('暂无明确未决风险或争议记载');
    expect(response.data.body).toContain('未决风险：mem_risk_open');
  }
});

it('places trusted partial-scope diagnostics in the prompt before model invocation', async () => {
  let prompt = '';
  const partial = result({ status: 'PARTIAL', candidateCount: 3 });
  const service = new DefaultCompanyProfile({
    retrieval: { async retrieveForRead(input) { return { ...partial, request_id: input.request_id }; } },
    synthesisSystemPrompt: 'system',
    chatProvider: { model: 'controlled', async complete(input) {
      prompt = input.messages[1]?.content ?? '';
      return JSON.stringify({
        as_of_info: supported('当前'), overall_stance: supported('部分范围观察。'), cross_dimension_clues: [],
        highlights_and_risks: { highlights: [], risks_and_concerns: [] }, information_gaps: [], follow_up_focus: [],
        cited_memory_refs: [{ memory_id: 'mem_profile', version: 1, memory_category: 'company_profile', topic_key: 'main_business' }],
      });
    } },
  });
  const response = await service.generateCompanySynthesis({ request_id: 'req_partial_scope', subject, auth, query_text: '研判', as_of: null });
  expect(response.status).toBe('PARTIAL');
  expect(prompt).toContain('检索范围不完整');
  if (response.status === 'PARTIAL') expect(response.data.body).toContain('检索范围不完整');
});

it.each([
  '根据 mem_FAKE@v9，公司存在问题。',
  '根据 mem_profile@v9，公司存在问题。',
  '根据合法的 mem_profile@v1，存在未声明引用。',
  '原文包含 MREF_1 且不作为引用。',
])('rejects direct or colliding Memory citation text: %s', (text) => {
  const passage = supported(text);
  expect(() => parseAndAdaptSynthesis({
    rawText: JSON.stringify({
      as_of_info: passage, overall_stance: supported('观察结论'), cross_dimension_clues: [],
      highlights_and_risks: { highlights: [], risks_and_concerns: [] }, information_gaps: [], follow_up_focus: [],
      cited_memory_refs: [{ memory_id: 'mem_profile', version: 1, memory_category: 'company_profile', topic_key: 'main_business' }],
    }),
    companyId: 'cmp_profile', asOf: null, allowedHits: [hit()],
  })).toThrow(SynthesisValidationError);
});

it('isolates source MREF markers in query, Memory title, and body before assigning citation keys', () => {
  const prompt = buildSynthesisUserPrompt({
    companyId: 'cmp_profile', queryText: '原问题包含 MREF_1 与 MREF_2', asOf: null,
    hits: [hit({ memory_id: 'mem_a', title: '标题 MREF_1', body: '正文 MREF_2' }), hit({ memory_id: 'mem_b', title: '另一个标题', body: '正文 MREF_1' })],
  });
  expect(prompt).toContain('citation_key: MREF_1, memory_id: mem_a');
  expect(prompt).toContain('citation_key: MREF_2, memory_id: mem_b');
  expect(prompt).not.toContain('原问题包含 MREF_1 与 MREF_2');
  expect(prompt).not.toContain('标题 MREF_1');
  expect(prompt).not.toContain('正文 MREF_2');
  expect(prompt).toContain('[原文引用标记已隔离]');
});

it('rejects numeric-leading explicit Memory ID/version text', () => {
  const passage = supported('根据 123@v9 得出结论。');
  expect(() => parseAndAdaptSynthesis({
    rawText: JSON.stringify({
      as_of_info: supported('当前'), overall_stance: passage, cross_dimension_clues: [],
      highlights_and_risks: { highlights: [], risks_and_concerns: [] }, information_gaps: [], follow_up_focus: [],
      cited_memory_refs: [{ memory_id: 'mem_profile', version: 1, memory_category: 'company_profile', topic_key: 'main_business' }],
    }),
    companyId: 'cmp_profile', asOf: null, allowedHits: [hit()],
  })).toThrow(SynthesisValidationError);
});

it('rejects free-form synthesis facts that are not bound to a paragraph citation key', () => {
  expect(() => parseAndAdaptSynthesis({
    rawText: JSON.stringify({
      as_of_info: '当前', overall_stance: '未经段落绑定的事实。', cross_dimension_clues: [],
      highlights_and_risks: { highlights: [], risks_and_concerns: [] }, information_gaps: [], follow_up_focus: [],
      cited_memory_refs: [{ memory_id: 'mem_profile', version: 1, memory_category: 'company_profile', topic_key: 'main_business' }],
    }),
    companyId: 'cmp_profile', asOf: null, allowedHits: [hit()],
  })).toThrow(SynthesisValidationError);
});

it.each([
  ['unknown paragraph citation key', supported('事实', ['MREF_2']), [hit()], null],
  ['future Memory citation', supported('未来事实'), [hit({ updated_at: '2026-02-01T00:00:00.000Z' })], '2026-01-15T00:00:00.000Z'],
] as const)('rejects invalid paragraph citation binding: %s', (_name, stance, allowedHits, asOf) => {
  expect(() => parseAndAdaptSynthesis({
    rawText: JSON.stringify({
      as_of_info: stance, overall_stance: stance, cross_dimension_clues: [],
      highlights_and_risks: { highlights: [], risks_and_concerns: [] }, information_gaps: [], follow_up_focus: [],
      cited_memory_refs: [{ memory_id: 'mem_profile', version: 1, memory_category: 'company_profile', topic_key: 'main_business' }],
    }),
    companyId: 'cmp_profile', asOf, allowedHits,
  })).toThrow(SynthesisValidationError);
});

it('rejects a citation inventory that contains a Memory unused by every paragraph', () => {
  expect(() => parseAndAdaptSynthesis({
    rawText: JSON.stringify({
      as_of_info: supported('当前'), overall_stance: supported('事实'), cross_dimension_clues: [],
      highlights_and_risks: { highlights: [], risks_and_concerns: [] }, information_gaps: [], follow_up_focus: [],
      cited_memory_refs: [
        { memory_id: 'mem_profile', version: 1, memory_category: 'company_profile', topic_key: 'main_business' },
        { memory_id: 'mem_unused', version: 1, memory_category: 'company_profile', topic_key: 'main_business' },
      ],
    }),
    companyId: 'cmp_profile', asOf: null, allowedHits: [hit(), hit({ memory_id: 'mem_unused' })],
  })).toThrow(SynthesisValidationError);
});

it('enforces the trusted retry hard cap', () => {
  expect(() => new DefaultCompanyProfile({
    retrieval: { async retrieveForRead() { throw new Error('unused'); } },
    maxRetries: 3,
  })).toThrow(/maxRetries/);
});

it('rejects an oversized complete model input before any provider call', async () => {
  let modelCalls = 0;
  const retrievalResult = result();
  const service = new DefaultCompanyProfile({
    retrieval: { async retrieveForRead(input) { return { ...retrievalResult, request_id: input.request_id }; } },
    synthesisSystemPrompt: 'trusted system prompt',
    chatProvider: { model: 'controlled', async complete() { modelCalls += 1; return '{}'; } },
    maxSynthesisInputBytes: 1024,
  });
  const response = await service.generateCompanySynthesis({
    request_id: 'req_budget_limit', subject, auth, query_text: '长问题'.repeat(1000), as_of: null,
  });
  expect(response.status).toBe('ERROR');
  if (response.status === 'ERROR') {
    expect(response.error.code).toBe('SOURCE_UNAVAILABLE');
    expect(response.error.message).toContain('UTF-8');
  }
  expect(modelCalls).toBe(0);
});
