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
});
