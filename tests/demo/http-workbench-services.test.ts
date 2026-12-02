import { describe, expect, it, vi } from 'vitest';
import { createHttpWorkbenchServices } from '../../web/src/services/http-workbench-services.js';

describe('HTTP WorkbenchServices', () => {
  it('obtains a same-origin token and maps research status and citations', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'ephemeral' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({
        request_id: 'req_1', company_id: 'company-1', status: 'OK', answer_kind: 'long_term_memory', answer: '有证据支持 [C1]',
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
    expect(services.librarySupported).toBe(false);
  });

  it('preserves an outbound-denied Agent turn as FORBIDDEN instead of a successful answer', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'ephemeral' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ results: [{ company_id: 'company-1', status: 'FORBIDDEN', citations: [], diagnostics: [], error: { code: 'FORBIDDEN', message: 'Model outbound policy denies company data' } }] }) });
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
      company_id: 'company-1', status: 'PARTIAL', retrieval_status: 'NO_MATCH', answer_kind: 'source_evidence',
      answer: '原始资料提到相关事项[C1]。', citations: [sourceCitation], diagnostics: ['检索无长期记忆，使用原始资料'],
      error: { code: 'SOURCE_UNAVAILABLE', message: '部分来源不可用' },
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
  });

  it('preserves PARTIAL and NO_MATCH retrieval metadata on an Agent turn without converting it to OK', async () => {
    const sourceCitation = {
      citation_id: 'C1', source_kind: 'source_evidence',
      source_ref: { type: 'context_message', context_id: 'ctx_1', message_id: 'msg_1' },
      evidence: { ref: { type: 'context_message', context_id: 'ctx_1', message_id: 'msg_1' }, company_id: 'company-1', available_at: '2026-01-01T00:00:00.000Z', text: '人工记录', relative_path: 'companies/company-1/contexts/a.md', page: null, section: null },
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'ephemeral' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ results: [{
        company_id: 'company-1', status: 'PARTIAL', retrieval_status: 'NO_MATCH', answer_kind: 'source_evidence',
        answer: '人工记录提及该事项[C1]。', citations: [sourceCitation], diagnostics: ['使用来源兜底'], error: { code: 'SOURCE_UNAVAILABLE', message: '部分来源缺失' },
      }] }) });
    const services = createHttpWorkbenchServices({ fetch: fetchMock as unknown as typeof fetch });
    const result = await services.agent.runAgentTurn({ text: '问题', sessionCompanyIds: ['company-1'], asOf: null });
    expect(result.status).toBe('PARTIAL');
    expect(result.error?.message).toBe('部分来源缺失');
    expect(result.data?.assistant_message).toMatchObject({ answer_kind: 'source_evidence', result_status: 'PARTIAL', retrieval_status: 'NO_MATCH' });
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
});
