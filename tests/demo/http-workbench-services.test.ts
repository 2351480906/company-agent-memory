import { describe, expect, it, vi } from 'vitest';
import { createHttpWorkbenchServices } from '../../web/src/services/http-workbench-services.js';

const trustedDirectory = [{ company_id: 'company-1', company_name: '测试企业', aliases: [] }];
const trustedCitation = {
  citation_id: 'C1', source_kind: 'long_term_memory', memory_id: 'mem_1', version: 1,
  source_ref: { type: 'document_chunk', document_id: 'doc_1', chunk_id: 'chunk_1' },
  evidence: { ref: { type: 'document_chunk', document_id: 'doc_1', chunk_id: 'chunk_1' }, company_id: 'company-1', available_at: '2026-01-01T00:00:00.000Z', text: '证据', relative_path: 'companies/company-1/documents/a.md', page: 1, section: null },
};
const trustedSourceCitation = {
  citation_id: 'C1', source_kind: 'source_evidence',
  source_ref: { type: 'document_chunk', document_id: 'doc_1', chunk_id: 'chunk_1' },
  evidence: trustedCitation.evidence,
};
const trustedAgentResult = {
  request_id: 'req_1', company_id: 'company-1', status: 'OK', retrieval_status: 'OK', answer_kind: 'long_term_memory', answer: '有证据支持[C1]。', citations: [trustedCitation], diagnostics: [],
};
const trustedRef = { type: 'document_chunk' as const, document_id: 'doc_1', chunk_id: 'chunk_1' };
const trustedSnapshot = {
  memory_id: 'mem_1', version: 1, changed_at: '2026-01-01T00:00:00.000Z',
  metadata: { memory_category: 'company_profile', memory_type: 'company_fact', topic_key: 'identity', title: '企业身份', source_refs: [trustedRef], related_memory_ids: [], memory_id: 'mem_1', company_id: 'company-1', version: 1, lifecycle_status: 'active', verification_status: 'unverified', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' },
  body: '企业身份记录 [S1]。', content_hash: 'a'.repeat(64),
};
const trustedEvent = {
  event_id: 'event_1', operation_id: 'op_1', company_id: 'company-1', memory_id: 'mem_1', action: 'ADD', subtype: 'new',
  from_version: null, to_version: 1, snapshot: trustedSnapshot, change_reason: '首次记录', evidence_refs: [trustedRef],
  actor: { actor_type: 'system', principal_id: 'agent_1' }, changed_at: '2026-01-01T00:00:00.000Z',
};
function mockAgentResponse(result: unknown, directory = trustedDirectory) {
  return vi.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'ephemeral' }) })
    .mockResolvedValueOnce({ ok: true, json: async () => directory })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ results: [result] }) });
}

describe('HTTP WorkbenchServices', () => {
  it('forwards prior conversation turns with the Agent request', async () => {
    const fetchMock = mockAgentResponse(trustedAgentResult);
    const services = createHttpWorkbenchServices({ fetch: fetchMock as unknown as typeof fetch });
    const conversationHistory = [
      { role: 'user' as const, text: '上一轮问题' },
      { role: 'assistant' as const, text: '上一轮回答' },
    ];
    await services.agent.runAgentTurn({ text: '继续追问', sessionCompanyIds: ['company-1'], asOf: null, conversationHistory });
    expect(JSON.parse(fetchMock.mock.calls[2]![1]!.body as string)).toMatchObject({
      company_ids: ['company-1'], text: '继续追问', conversation_history: conversationHistory,
    });
  });

  it('loads the trusted backend profile and builds a real read-only profile view', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'ephemeral' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => trustedDirectory })
      .mockResolvedValueOnce({ ok: true, json: async () => ({
        request_id: 'req_profile', status: 'OK', data: {
          company_id: 'company-1', generated_at: '2026-12-01T00:00:00.000Z', as_of: null,
          source_memories: [], body: '正式后端画像正文。', information_gaps: ['主营业务'], stale: false,
        },
      }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ request_id: 'req_events', status: 'OK', data: { events: [] } }) });
    const services = createHttpWorkbenchServices({ fetch: fetchMock as unknown as typeof fetch });
    const result = await services.query.getCompanyProfile('company-1', null);
    expect(result.status).toBe('OK');
    expect(result.data?.company.company_id).toBe('company-1');
    expect(result.data?.stale).toBe(false);
    expect(result.data?.memories).toEqual([]);
    expect(services.librarySupported).toBe(true);
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([
      '/api/session', '/api/companies', '/api/companies/company-1/profile', '/api/companies/company-1/events',
    ]);
  });

  it('preserves PARTIAL event history when exporting a valid Profile response', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'ephemeral' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => trustedDirectory })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ request_id: 'req_profile', status: 'OK', data: {
        company_id: 'company-1', generated_at: '2026-12-01T00:00:00.000Z', as_of: null,
        source_memories: [], body: '正式后端画像正文。', information_gaps: [], stale: false,
      } }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ request_id: 'req_events', status: 'PARTIAL', data: { events: [] }, error: { code: 'SOURCE_UNAVAILABLE', message: '事件历史部分缺失', retryable: true } }) });
    const services = createHttpWorkbenchServices({ fetch: fetchMock as unknown as typeof fetch });
    const result = await services.query.buildProfileMarkdown('company-1', null);
    expect(result.status).toBe('PARTIAL');
    expect(result.error?.message).toBe('事件历史部分缺失');
    expect(result.data?.content).toContain('正式后端画像正文');
    expect(result.data?.content).toContain('完整性限定：部分结果');
  });

  it('preserves official Profile information gaps as limitations in the mapped view and export', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'ephemeral' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => trustedDirectory })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ request_id: 'req_profile', status: 'OK', data: {
        company_id: 'company-1', generated_at: '2026-12-01T00:00:00.000Z', as_of: null,
        source_memories: [], body: '正式后端画像正文。', information_gaps: ['原始来源有争议，尚未核实'], stale: false,
      } }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ request_id: 'req_events', status: 'OK', data: { events: [] } }) })
      .mockResolvedValueOnce({ ok: true, json: async () => trustedDirectory })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ request_id: 'req_profile2', status: 'OK', data: {
        company_id: 'company-1', generated_at: '2026-12-01T00:00:00.000Z', as_of: null,
        source_memories: [], body: '正式后端画像正文。', information_gaps: ['原始来源有争议，尚未核实'], stale: false,
      } }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ request_id: 'req_events2', status: 'OK', data: { events: [] } }) });
    const services = createHttpWorkbenchServices({ fetch: fetchMock as unknown as typeof fetch });
    const profile = await services.query.getCompanyProfile('company-1', null);
    expect(profile.data?.backend_information_gaps).toEqual(['原始来源有争议，尚未核实']);
    expect(profile.data?.data_incomplete).toBe(true);
    const exported = await services.query.buildProfileMarkdown('company-1', null);
    expect(exported.status).toBe('OK');
    expect(exported.data?.content).toContain('风险信息可能不完整');
    expect(exported.data?.content).toContain('- 原始来源有争议，尚未核实');
  });

  it('keeps PARTIAL formal Profile memories aligned with source_memories while exposing all verified historical snapshots for filters', async () => {
    const asOf = '2026-01-02T00:00:00.000Z';
    const additionalEvent = {
      ...trustedEvent,
      event_id: 'event_2', operation_id: 'op_2', memory_id: 'mem_2', changed_at: asOf,
      snapshot: {
        ...trustedSnapshot,
        memory_id: 'mem_2', changed_at: asOf,
        metadata: { ...trustedSnapshot.metadata, memory_id: 'mem_2', updated_at: asOf, title: '额外已核验记忆' },
      },
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'ephemeral' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => trustedDirectory })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ request_id: 'req_profile', status: 'PARTIAL', data: {
        company_id: 'company-1', generated_at: asOf, as_of: asOf,
        source_memories: [{ memory_id: 'mem_1', version: 1 }], body: '正式画像只引用mem_1。', information_gaps: ['mem_2证据不可用'], stale: false,
      }, error: { code: 'SOURCE_UNAVAILABLE', message: '部分画像证据缺失', retryable: true } }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ request_id: 'req_events', status: 'OK', data: { events: [trustedEvent, additionalEvent] } }) });
    const services = createHttpWorkbenchServices({ fetch: fetchMock as unknown as typeof fetch });
    const result = await services.query.getCompanyProfile('company-1', asOf);
    expect(result.status).toBe('PARTIAL');
    expect(result.data?.memories.map((record) => record.memory_id)).toEqual(['mem_1']);
    expect(result.data?.library_memories.map((record) => record.memory_id)).toEqual(['mem_1', 'mem_2']);
    expect(result.data?.memories.every((record) => record.is_as_of_historical)).toBe(true);
    expect(result.data?.library_memories.every((record) => record.is_as_of_historical)).toBe(true);
    expect(result.data?.backend_information_gaps).toEqual(['mem_2证据不可用']);
  });

  it('does not invoke synthesis on automatic page load and only posts after an explicit request', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'ephemeral' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => trustedDirectory })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ request_id: 'req_synthesis', status: 'OK', data: {
        company_id: 'company-1', generated_at: '2026-12-01T00:00:00.000Z', as_of: null,
        source_memories: [{ memory_id: 'mem_1', version: 1 }], body: '基于正式记忆形成的观察。', information_gaps: [],
      } }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ request_id: 'req_events', status: 'OK', data: { events: [trustedEvent] } }) });
    const services = createHttpWorkbenchServices({ fetch: fetchMock as unknown as typeof fetch });
    expect((await services.query.getCompanySynthesis('company-1', null, undefined)).status).toBe('NO_MATCH');
    expect(fetchMock).not.toHaveBeenCalled();
    const result = await services.query.getCompanySynthesis('company-1', null, '企业综合观察');
    expect(result.status).toBe('OK');
    expect(result.data?.is_derived_non_memory).toBe(true);
    expect(result.data?.source_memories).toEqual([{ memory_id: 'mem_1', version: 1 }]);
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([
      '/api/session', '/api/companies', '/api/companies/company-1/synthesis', '/api/companies/company-1/events',
    ]);
  });

  it('loads a company-scoped Memory version from the backend and preserves its event chain', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'ephemeral' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ request_id: 'req_events', status: 'OK', data: { events: [trustedEvent] } }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ request_id: 'req_memory', status: 'OK', data: { snapshot: trustedSnapshot, is_current: true } }) });
    const services = createHttpWorkbenchServices({ fetch: fetchMock as unknown as typeof fetch });
    const result = await services.query.getMemoryRecord('company-1', 'mem_1', null);
    expect(result.status).toBe('OK');
    expect(result.data?.current).toMatchObject({ memory_id: 'mem_1', version: 1, body: '企业身份记录 [S1]。', source_refs: [{ marker: '[S1]' }] });
    expect(result.data?.versions.map((item) => item.version)).toEqual([1]);
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([
      '/api/session', '/api/companies/company-1/events', '/api/companies/company-1/memories/mem_1',
    ]);
  });

  it('maps real source catalog entries and rejects cross-company source rows', async () => {
    const source = { source_kind: 'document', company_id: 'company-1', document_id: 'doc_1', title: '年报.md', document_type: 'annual_report', published_at: null, report_period: '2025', available_at: '2026-01-01T00:00:00.000Z', segments: [{ source_ref: { type: 'document_chunk', document_id: 'doc_1', chunk_id: 'chunk_1' }, available_at: '2026-01-01T00:00:00.000Z', text: '原文证据', page: 1, section: '主营业务' }] };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'ephemeral' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ request_id: 'req_sources', status: 'OK', data: { sources: [source] } }) });
    const services = createHttpWorkbenchServices({ fetch: fetchMock as unknown as typeof fetch });
    const result = await services.query.listSources('company-1', null);
    expect(result.status).toBe('OK');
    expect(result.data?.[0]?.segments[0]).toMatchObject({ text: '原文证据', page: 1, source_ref: { kind: 'document_chunk', document_id: 'doc_1', chunk_id: 'chunk_1' } });
    const crossCompany = createHttpWorkbenchServices({ fetch: vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'ephemeral' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ request_id: 'req_sources', status: 'OK', data: { sources: [{ ...source, company_id: 'company-2' }] } }) }) as unknown as typeof fetch });
    expect((await crossCompany.query.listSources('company-1', null)).status).toBe('ERROR');
  });

  it('rejects future events and source segments beyond the requested historical cutoff', async () => {
    const cutoff = '2025-12-31T00:00:00.000Z';
    const events = createHttpWorkbenchServices({ fetch: vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'ephemeral' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ request_id: 'req_events', status: 'OK', data: { events: [trustedEvent] } }) }) as unknown as typeof fetch });
    expect((await events.query.listMemoryEvents('company-1', cutoff)).status).toBe('ERROR');

    const futureSource = { source_kind: 'document', company_id: 'company-1', document_id: 'doc_1', title: '年报.md', document_type: 'annual_report', published_at: null, report_period: '2025', available_at: '2026-01-01T00:00:00.000Z', segments: [{ source_ref: trustedRef, available_at: '2026-01-01T00:00:00.000Z', text: '原文证据', page: 1, section: '主营业务' }] };
    const sources = createHttpWorkbenchServices({ fetch: vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'ephemeral' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ request_id: 'req_sources', status: 'OK', data: { sources: [futureSource] } }) }) as unknown as typeof fetch });
    expect((await sources.query.listSources('company-1', cutoff)).status).toBe('ERROR');
  });

  it('rejects a Memory detail whose selected version conflicts with the verified event snapshot', async () => {
    const conflicting = { ...trustedSnapshot, body: '同版本却出现了不同正文 [S1]。' };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'ephemeral' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ request_id: 'req_events', status: 'OK', data: { events: [trustedEvent] } }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ request_id: 'req_memory', status: 'OK', data: { snapshot: conflicting, is_current: true } }) });
    const services = createHttpWorkbenchServices({ fetch: fetchMock as unknown as typeof fetch });
    expect((await services.query.getMemoryRecord('company-1', 'mem_1', null)).status).toBe('ERROR');
  });

  it('rejects a resolved source whose evidence bytes or availability time differ from the verified catalog', async () => {
    const resolved = { ...trustedCitation.evidence, text: '与目录不一致的证据', available_at: '2026-01-02T00:00:00.000Z' };
    const catalog = { source_kind: 'document', company_id: 'company-1', document_id: 'doc_1', title: '年报.md', document_type: 'annual_report', published_at: null, report_period: '2025', available_at: '2026-01-01T00:00:00.000Z', segments: [{ source_ref: trustedRef, available_at: '2026-01-01T00:00:00.000Z', text: '证据', page: 1, section: null }] };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'ephemeral' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ request_id: 'req_resolve', status: 'OK', data: { sources: [{ status: 'FOUND', evidence: resolved }] } }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ request_id: 'req_catalog', status: 'OK', data: { sources: [catalog] } }) });
    const services = createHttpWorkbenchServices({ fetch: fetchMock as unknown as typeof fetch });
    const anchor = `src:${encodeURIComponent(JSON.stringify(trustedRef))}`;
    expect((await services.query.resolveAnchor('company-1', anchor, null)).status).toBe('ERROR');
  });

  it('obtains a same-origin token and maps research status and citations', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'ephemeral' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({
        request_id: 'req_1', company_id: 'company-1', status: 'OK', retrieval_status: 'OK', answer_kind: 'long_term_memory', answer: '有证据支持 [C1]',
        citations: [{ citation_id: 'C1', source_kind: 'long_term_memory', memory_id: 'mem_1', version: 2, source_ref: { type: 'document_chunk', document_id: 'doc_1', chunk_id: 'chunk_1' }, evidence: { ref: { type: 'document_chunk', document_id: 'doc_1', chunk_id: 'chunk_1' }, company_id: 'company-1', available_at: '2026-01-01T00:00:00.000Z', text: '证据', relative_path: 'companies/company-1/documents/a.md', page: 1, section: null } }], diagnostics: [],
      }) });
    const services = createHttpWorkbenchServices({ fetch: fetchMock as unknown as typeof fetch });
    const result = await services.query.searchMemories({ company_id: 'company-1', query_text: '问题', as_of: null, category: 'all', topic_key: 'all', verified_only: false, verification_status: 'all', lifecycle_status: 'all', tracking_status: 'all', risk_status: 'all', report_period: 'all' });
    expect(result.status).toBe('OK');
    expect(result.answer).toContain('[C1]');
    expect(result.citations[0]?.memory_id).toBe('mem_1');
    expect(fetchMock.mock.calls[1]?.[0]).toContain('/api/companies/company-1/search');
  });

  it('never reports manual edits or verification as successful', async () => {
    const services = createHttpWorkbenchServices({ fetch: vi.fn() as unknown as typeof fetch });
    const edit = await services.mutation.editMemoryVersion({ company_id: 'company-1', memory_id: 'mem_1', expected_version: 1, title: 't', body: 'b', verification_status: 'unverified', change_reason: 'reason' });
    const verify = await services.mutation.confirmMemoryVerification({ company_id: 'company-1', memory_id: 'mem_1', expected_version: 1, review_note: 'note' });
    expect(edit.status).toBe('ERROR');
    expect(verify.status).toBe('ERROR');
    expect(services.mode).toBe('production');
    expect(services.librarySupported).toBe(true);
    expect(services.attachmentsSupported).toBe(false);
  });

  it('preserves an outbound-denied Agent turn as FORBIDDEN instead of a successful answer', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'ephemeral' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => trustedDirectory })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ results: [{ request_id: 'req_1', company_id: 'company-1', status: 'FORBIDDEN', citations: [], diagnostics: [], error: { code: 'FORBIDDEN', message: 'Model outbound policy denies company data' } }] }) });
    const services = createHttpWorkbenchServices({ fetch: fetchMock as unknown as typeof fetch });
    const result = await services.agent.runAgentTurn({ text: 'query', sessionCompanyIds: ['company-1'], asOf: null });
    expect(result.status).toBe('FORBIDDEN');
    expect(result.data).toBeUndefined();
  });

  it('preserves PARTIAL research status, underlying NO_MATCH retrieval status, and source-only citation identity', async () => {
    const sourceCitation = {
      citation_id: 'C1', source_kind: 'source_evidence',
      source_ref: { type: 'document_chunk', document_id: 'doc_1', chunk_id: 'chunk_1' },
      evidence: { ref: { type: 'document_chunk', document_id: 'doc_1', chunk_id: 'chunk_1' }, company_id: 'company-1', available_at: '2026-01-01T00:00:00.000Z', text: '原始报告证据', relative_path: 'companies/company-1/documents/a.md', page: 1, section: '经营情况' },
    };
    const partial = {
      request_id: 'req_1', company_id: 'company-1', status: 'PARTIAL', retrieval_status: 'NO_MATCH', answer_kind: 'source_evidence',
      answer: '原始资料提到相关事项[C1]。', citations: [sourceCitation], diagnostics: ['检索无长期记忆，使用原始资料'],
      error: { code: 'SOURCE_UNAVAILABLE', message: '部分来源不可用', retryable: true },
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'ephemeral' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => partial });
    const services = createHttpWorkbenchServices({ fetch: fetchMock as unknown as typeof fetch });
    const result = await services.query.searchMemories({ company_id: 'company-1', query_text: '问题', as_of: null, category: 'all', topic_key: 'all', verified_only: false, verification_status: 'all', lifecycle_status: 'all', tracking_status: 'all', risk_status: 'all', report_period: 'all' });
    expect(result.status).toBe('PARTIAL');
    expect(result.retrieval_status).toBe('NO_MATCH');
    expect(result.answer_kind).toBe('source_evidence');
    expect(result.citations[0]).toMatchObject({ citation_id: 'C1', source_kind: 'source_evidence', source_ref: { kind: 'document_chunk', document_id: 'doc_1', chunk_id: 'chunk_1' } });
    expect(result.citations[0]).not.toHaveProperty('memory_id');
    expect(result.error?.message).toBe('部分来源不可用');
    expect(result.error?.retryable).toBe(true);
  });

  it('preserves PARTIAL and NO_MATCH retrieval metadata on an Agent turn without converting it to OK', async () => {
    const sourceCitation = {
      citation_id: 'C1', source_kind: 'source_evidence',
      source_ref: { type: 'context_message', context_id: 'ctx_1', message_id: 'msg_1' },
      evidence: { ref: { type: 'context_message', context_id: 'ctx_1', message_id: 'msg_1' }, company_id: 'company-1', available_at: '2026-01-01T00:00:00.000Z', text: '人工记录', relative_path: 'companies/company-1/contexts/a.md', page: null, section: null },
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'ephemeral' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => trustedDirectory })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ results: [{
        request_id: 'req_1', company_id: 'company-1', status: 'PARTIAL', retrieval_status: 'NO_MATCH', answer_kind: 'source_evidence',
        answer: '人工记录提及该事项[C1]。', citations: [sourceCitation], diagnostics: ['使用来源兜底'], error: { code: 'SOURCE_UNAVAILABLE', message: '部分来源缺失', retryable: true },
      }] }) });
    const services = createHttpWorkbenchServices({ fetch: fetchMock as unknown as typeof fetch });
    const result = await services.agent.runAgentTurn({ text: '问题', sessionCompanyIds: ['company-1'], asOf: null });
    expect(result.status).toBe('PARTIAL');
    expect(result.error?.message).toBe('部分来源缺失');
    expect(result.error?.retryable).toBe(true);
    expect(result.data?.assistant_message).toMatchObject({ answer_kind: 'source_evidence', result_status: 'PARTIAL', retrieval_status: 'NO_MATCH', error: { retryable: true } });
    expect(result.data?.assistant_message.citations?.[0]).toMatchObject({ citation_id: 'C1', source_kind: 'source_evidence', company_id: 'company-1', source_ref: { kind: 'context_message', context_id: 'ctx_1', message_id: 'msg_1' } });
  });

  it('preserves structured HTTP authorization errors for the company search result', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'ephemeral' }) })
      .mockResolvedValueOnce({ ok: false, status: 403, json: async () => ({ status: 'FORBIDDEN', error: { code: 'FORBIDDEN', message: 'No read access' } }) });
    const services = createHttpWorkbenchServices({ fetch: fetchMock as unknown as typeof fetch });
    const result = await services.query.searchMemories({ company_id: 'company-1', query_text: '问题', as_of: null, category: 'all', topic_key: 'all', verified_only: false, verification_status: 'all', lifecycle_status: 'all', tracking_status: 'all', risk_status: 'all', report_period: 'all' });
    expect(result.status).toBe('FORBIDDEN');
    expect(result.retrieval_status).toBeNull();
    expect(result.error?.message).toBe('No read access');
  });

  it.each([[401, 'FORBIDDEN'], [415, 'INVALID_INPUT']] as const)('maps HTTP %s to the correct workbench status', async (httpStatus, expected) => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'ephemeral' }) })
      .mockResolvedValueOnce({ ok: false, status: httpStatus, json: async () => ({ error: { message: 'Rejected' } }) });
    const services = createHttpWorkbenchServices({ fetch: fetchMock as unknown as typeof fetch });
    const result = await services.query.listCompanies();
    expect(result.status).toBe(expected);
  });

  it('rejects multi-company turns in the adapter before HTTP dispatch', async () => {
    const fetchMock = vi.fn();
    const services = createHttpWorkbenchServices({ fetch: fetchMock as unknown as typeof fetch });
    const result = await services.agent.runAgentTurn({ text: 'compare', sessionCompanyIds: ['company-1', 'company-2'], asOf: null });
    expect(result.status).toBe('INVALID_INPUT');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['unknown status', { ...trustedAgentResult, status: 'MAYBE' }],
    ['unknown answer kind', { ...trustedAgentResult, answer_kind: 'memory_gap' }],
    ['OK with error', { ...trustedAgentResult, error: { code: 'SOURCE_UNAVAILABLE', message: 'contradictory' } }],
    ['mismatched nested error status', { request_id: 'req_1', company_id: 'company-1', status: 'ERROR', citations: [], diagnostics: [], error: { status: 'FORBIDDEN', code: 'FORBIDDEN', message: 'denied', retryable: false } }],
    ['long-term answer with partial retrieval', { ...trustedAgentResult, retrieval_status: 'PARTIAL' }],
    ['source evidence answer with successful retrieval', { ...trustedAgentResult, answer_kind: 'source_evidence', citations: [trustedSourceCitation] }],
    ['wrong company', { ...trustedAgentResult, company_id: 'company-2' }],
    ['unknown SourceRef discriminator', { ...trustedAgentResult, citations: [{ ...trustedCitation, source_ref: { type: 'filesystem', path: 'x' } }] }],
    ['non-positive Memory version', { ...trustedAgentResult, citations: [{ ...trustedCitation, version: 0 }] }],
    ['duplicate citation IDs', { ...trustedAgentResult, answer: '支持[C1]，也支持[C1]。', citations: [trustedCitation, { ...trustedCitation }] }],
    ['unbound answer marker', { ...trustedAgentResult, answer: '无对应证据[C2]。' }],
  ])('rejects a malformed HTTP research response: %s', async (_label, payload) => {
    const fetchMock = mockAgentResponse(payload);
    const services = createHttpWorkbenchServices({ fetch: fetchMock as unknown as typeof fetch });
    const result = await services.agent.runAgentTurn({ text: '测试企业问题', sessionCompanyIds: [], asOf: null });
    expect(result.status).toBe('ERROR');
    expect(result.data).toBeUndefined();
  });

  it('binds first-turn result identity to the trusted company directory', async () => {
    const secondCompanyCitation = { ...trustedCitation, evidence: { ...trustedCitation.evidence, company_id: 'company-2' } };
    const fetchMock = mockAgentResponse({ ...trustedAgentResult, company_id: 'company-2', citations: [secondCompanyCitation] });
    const services = createHttpWorkbenchServices({ fetch: fetchMock as unknown as typeof fetch });
    const result = await services.agent.runAgentTurn({ text: '测试企业问题', sessionCompanyIds: [], asOf: null });
    expect(result.status).toBe('ERROR');
    expect(result.data).toBeUndefined();
  });

  it('requires a unique trusted company name on a first turn and avoids the Agent request when none matches', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'ephemeral' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => trustedDirectory });
    const services = createHttpWorkbenchServices({ fetch: fetchMock as unknown as typeof fetch });
    const result = await services.agent.runAgentTurn({ text: '这家企业怎么样？', sessionCompanyIds: [], asOf: null });
    expect(result.status).toBe('INVALID_INPUT');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('binds a new-session B result to B in the trusted directory', async () => {
    const companies = [...trustedDirectory, { company_id: 'company-2', company_name: '另一企业', aliases: [] }];
    const citation = { ...trustedCitation, evidence: { ...trustedCitation.evidence, company_id: 'company-2' } };
    const resultBody = { ...trustedAgentResult, company_id: 'company-2', citations: [citation] };
    const fetchMock = mockAgentResponse(resultBody, companies);
    const services = createHttpWorkbenchServices({ fetch: fetchMock as unknown as typeof fetch });
    const result = await services.agent.runAgentTurn({ text: '另一企业情况', sessionCompanyIds: [], asOf: null });
    expect(result.status).toBe('OK');
    expect(result.data?.detected_company_ids).toEqual(['company-2']);
  });
});
