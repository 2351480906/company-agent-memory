import { describe, expect, it, vi } from 'vitest';
import { createWorkbenchRouteHandler } from '../../src/agent/workbench-workflows.js';

const config = {
  root: 'C:\\memory',
  auth: { principal_id: 'operator-1', actor_type: 'human' as const, authorized_company_ids: ['company-1'], capabilities: ['read' as const] },
  allow_model_outbound: false,
  managed_companies: [{ company_id: 'company-1', company_name: '测试企业', aliases: [] }],
};
const twoCompanyConfig = {
  ...config,
  auth: { ...config.auth, authorized_company_ids: ['company-1', 'company-2'] },
  managed_companies: [...config.managed_companies, { company_id: 'company-2', company_name: '另一企业', aliases: [] }],
};

function fakeRuntime() {
  return {
    ask: vi.fn(async (request: unknown) => ({ status: 'OK', request })),
    getCompanyProfile: vi.fn(async (request: unknown) => ({ status: 'OK', request })),
    generateCompanySynthesis: vi.fn(async (request: unknown) => ({ status: 'OK', request })),
    inspectMemory: vi.fn(async (request: unknown) => ({ status: 'OK', request })),
    resolveSources: vi.fn(async (request: unknown) => ({ status: 'OK', request })),
    listCompanyEvents: vi.fn(async (request: unknown) => ({ status: 'OK', request })),
    listCompanySources: vi.fn(async (request: unknown) => ({ status: 'OK', request })),
  };
}

describe('trusted Agent workbench routes', () => {
  it('rejects an unauthorized company before any runtime call', async () => {
    const runtime = fakeRuntime();
    const handler = createWorkbenchRouteHandler(runtime, config);
    const result = await handler({ method: 'POST', pathname: '/api/agent/turn', search: '', body: { company_ids: ['other'], text: 'query', as_of: null }, signal: new AbortController().signal });
    expect(result.status).toBe(403);
    expect(runtime.ask).not.toHaveBeenCalled();
  });

  it('uses only the server authorized company and never accepts browser AuthContext', async () => {
    const runtime = fakeRuntime();
    const handler = createWorkbenchRouteHandler(runtime, config);
    const result = await handler({ method: 'POST', pathname: '/api/agent/turn', search: '', body: { company_ids: ['company-1'], text: 'query', as_of: null, auth: { authorized_company_ids: ['other'] } }, signal: new AbortController().signal });
    expect(result.status).toBe(400);
    expect(runtime.ask).not.toHaveBeenCalled();
  });

  it('maps a valid query to AgentRuntime without exposing trusted AuthContext in the request', async () => {
    const runtime = fakeRuntime();
    const handler = createWorkbenchRouteHandler(runtime, config);
    const result = await handler({ method: 'POST', pathname: '/api/agent/turn', search: '', body: { company_ids: ['company-1'], text: 'query', as_of: null, read_scope: 'focused' }, signal: new AbortController().signal });
    expect(result.status).toBe(200);
    expect(runtime.ask).toHaveBeenCalledWith(expect.objectContaining({ subject: { type: 'company', id: 'company-1' }, query_text: 'query', read_scope: 'focused' }));
  });

  it('forwards bounded prior conversation turns to AgentRuntime', async () => {
    const runtime = fakeRuntime();
    const handler = createWorkbenchRouteHandler(runtime, config);
    const conversation_history = [
      { role: 'user', text: '上一轮问题' },
      { role: 'assistant', text: '上一轮回答' },
    ];
    const result = await handler({ method: 'POST', pathname: '/api/agent/turn', search: '', body: { company_ids: ['company-1'], text: '继续追问', as_of: null, conversation_history }, signal: new AbortController().signal });
    expect(result.status).toBe(200);
    expect(runtime.ask).toHaveBeenCalledWith(expect.objectContaining({ query_text: '继续追问', conversation_history }));
  });

  it('rejects more than eight prior conversation messages before AgentRuntime', async () => {
    const runtime = fakeRuntime();
    const handler = createWorkbenchRouteHandler(runtime, config);
    const result = await handler({ method: 'POST', pathname: '/api/agent/turn', search: '', body: {
      company_ids: ['company-1'], text: '继续追问', as_of: null,
      conversation_history: Array.from({ length: 9 }, () => ({ role: 'user', text: 'previous' })),
    }, signal: new AbortController().signal });
    expect(result).toMatchObject({ status: 400, data: { status: 'INVALID_INPUT' } });
    expect(runtime.ask).not.toHaveBeenCalled();
  });

  it('preserves explicit business filters through the HTTP route', async () => {
    const runtime = fakeRuntime();
    const handler = createWorkbenchRouteHandler(runtime, config);
    await handler({ method: 'POST', pathname: '/api/companies/company-1/search', search: '', body: { text: 'query', as_of: null, read_scope: 'focused', explicit_conditions: { memory_categories: ['company_profile'] } }, signal: new AbortController().signal });
    expect(runtime.ask).toHaveBeenCalledWith(expect.objectContaining({ explicit_conditions: { memory_categories: ['company_profile'] } }));
  });

  it('requires trusted read capability for the company directory', async () => {
    const runtime = fakeRuntime();
    const handler = createWorkbenchRouteHandler(runtime, { ...config, auth: { ...config.auth, capabilities: [] } });
    const result = await handler({ method: 'GET', pathname: '/api/companies', search: '', body: undefined, signal: new AbortController().signal });
    expect(result).toMatchObject({ status: 403, data: { status: 'FORBIDDEN' } });
  });

  it('resolves exactly one company from the trusted directory for a first turn', async () => {
    const runtime = fakeRuntime();
    const handler = createWorkbenchRouteHandler(runtime, config);
    const result = await handler({ method: 'POST', pathname: '/api/agent/turn', search: '', body: { company_ids: [], text: '测试企业主营业务是什么', as_of: null }, signal: new AbortController().signal });
    expect(result.status).toBe(200);
    expect(runtime.ask).toHaveBeenCalledWith(expect.objectContaining({ subject: { type: 'company', id: 'company-1' } }));
  });

  it('does not guess a first-turn company when its text matches no trusted directory entry', async () => {
    const runtime = fakeRuntime();
    const handler = createWorkbenchRouteHandler(runtime, config);
    const result = await handler({ method: 'POST', pathname: '/api/agent/turn', search: '', body: { company_ids: [], text: '这家企业主营什么', as_of: null }, signal: new AbortController().signal });
    expect(result).toMatchObject({ status: 400, data: { status: 'INVALID_INPUT' } });
    expect(runtime.ask).not.toHaveBeenCalled();
  });

  it('keeps an unqualified follow-up bound to its current trusted company', async () => {
    const runtime = fakeRuntime();
    const handler = createWorkbenchRouteHandler(runtime, twoCompanyConfig);
    const result = await handler({ method: 'POST', pathname: '/api/agent/turn', search: '', body: { company_ids: ['company-1'], text: '主营业务有哪些？', as_of: null }, signal: new AbortController().signal });
    expect(result.status).toBe(200);
    expect(runtime.ask).toHaveBeenCalledWith(expect.objectContaining({ subject: { type: 'company', id: 'company-1' } }));
  });

  it.each([
    ['switching company in a bound session', '另一企业的主营业务是什么？'],
    ['mentioning two companies in a bound session', '测试企业和另一企业有什么不同？'],
  ])('rejects %s before AgentRuntime', async (_label, text) => {
    const runtime = fakeRuntime();
    const handler = createWorkbenchRouteHandler(runtime, twoCompanyConfig);
    const result = await handler({ method: 'POST', pathname: '/api/agent/turn', search: '', body: { company_ids: ['company-1'], text, as_of: null }, signal: new AbortController().signal });
    expect(result).toMatchObject({ status: 400, data: { status: 'INVALID_INPUT' } });
    expect(runtime.ask).not.toHaveBeenCalled();
  });

  it('resolves a new session for company B from the trusted directory', async () => {
    const runtime = fakeRuntime();
    const handler = createWorkbenchRouteHandler(runtime, twoCompanyConfig);
    const result = await handler({ method: 'POST', pathname: '/api/agent/turn', search: '', body: { company_ids: [], text: '另一企业的主营业务是什么？', as_of: null }, signal: new AbortController().signal });
    expect(result.status).toBe(200);
    expect(runtime.ask).toHaveBeenCalledWith(expect.objectContaining({ subject: { type: 'company', id: 'company-2' } }));
  });

  it('rejects an unresolved or ambiguous first-turn company without calling AgentRuntime', async () => {
    const runtime = fakeRuntime();
    const handler = createWorkbenchRouteHandler(runtime, { ...config, managed_companies: [...config.managed_companies, { company_id: 'company-2', company_name: '另一企业', aliases: ['测试企业'] }] });
    const result = await handler({ method: 'POST', pathname: '/api/agent/turn', search: '', body: { company_ids: [], text: '测试企业主营业务是什么', as_of: null }, signal: new AbortController().signal });
    expect(result).toMatchObject({ status: 400, data: { status: 'INVALID_INPUT' } });
    expect(runtime.ask).not.toHaveBeenCalled();
  });

  it('rejects multi-company first-turn requests until citation namespaces are available', async () => {
    const runtime = fakeRuntime();
    const handler = createWorkbenchRouteHandler(runtime, config);
    const result = await handler({ method: 'POST', pathname: '/api/agent/turn', search: '', body: { company_ids: ['company-1', 'company-1'], text: 'query', as_of: null }, signal: new AbortController().signal });
    expect(result).toMatchObject({ status: 400, data: { status: 'INVALID_INPUT' } });
    expect(runtime.ask).not.toHaveBeenCalled();
  });

  it('routes trusted source resolution through AgentRuntime', async () => {
    const runtime = fakeRuntime();
    const handler = createWorkbenchRouteHandler(runtime, config);
    const ref = { type: 'document_chunk', document_id: 'doc-1', chunk_id: 'chunk-1' };
    const result = await handler({ method: 'POST', pathname: '/api/companies/company-1/sources/resolve', search: '', body: { source_refs: [ref], as_of: null }, signal: new AbortController().signal });
    expect(result.status).toBe(200);
    expect(runtime.resolveSources).toHaveBeenCalledWith(expect.objectContaining({ source_refs: [ref], subject: { type: 'company', id: 'company-1' } }));
  });

  it('routes company history and source catalog reads with the requested cutoff', async () => {
    const runtime = fakeRuntime();
    const handler = createWorkbenchRouteHandler(runtime, config);
    const cutoff = '2025-06-01T00:00:00.000Z';
    const events = await handler({ method: 'GET', pathname: '/api/companies/company-1/events', search: `?as_of=${cutoff}`, body: undefined, signal: new AbortController().signal });
    const sources = await handler({ method: 'GET', pathname: '/api/companies/company-1/sources', search: '', body: undefined, signal: new AbortController().signal });
    expect(events.status).toBe(200);
    expect(sources.status).toBe(200);
    expect(runtime.listCompanyEvents).toHaveBeenCalledWith(expect.objectContaining({ subject: { type: 'company', id: 'company-1' }, as_of: cutoff }));
    expect(runtime.listCompanySources).toHaveBeenCalledWith(expect.objectContaining({ subject: { type: 'company', id: 'company-1' }, as_of: null }));
  });

  it.each(['events', 'sources', 'profile'])('rejects duplicate as_of query parameters on the %s route', async (route) => {
    const runtime = fakeRuntime();
    const handler = createWorkbenchRouteHandler(runtime, config);
    const result = await handler({ method: 'GET', pathname: `/api/companies/company-1/${route}`, search: '?as_of=2025-06-01T00%3A00%3A00.000Z&as_of=2026-06-01T00%3A00%3A00.000Z', body: undefined, signal: new AbortController().signal });
    expect(result).toMatchObject({ status: 400, data: { status: 'INVALID_INPUT' } });
    expect(runtime.listCompanyEvents).not.toHaveBeenCalled();
    expect(runtime.listCompanySources).not.toHaveBeenCalled();
    expect(runtime.getCompanyProfile).not.toHaveBeenCalled();
  });

  it.each([
    '?as_of=2025-06-01T00%3A00%3A00.000Z&as_of=2026-06-01T00%3A00%3A00.000Z',
    '?version=1&version=2',
  ])('rejects duplicate Memory detail query parameters: %s', async (search) => {
    const runtime = fakeRuntime();
    const handler = createWorkbenchRouteHandler(runtime, config);
    const result = await handler({ method: 'GET', pathname: '/api/companies/company-1/memories/mem-1', search, body: undefined, signal: new AbortController().signal });
    expect(result).toMatchObject({ status: 400, data: { status: 'INVALID_INPUT' } });
    expect(runtime.inspectMemory).not.toHaveBeenCalled();
  });

  it('rejects company event and source reads before Runtime for unauthorized companies', async () => {
    const runtime = fakeRuntime();
    const handler = createWorkbenchRouteHandler(runtime, config);
    for (const pathname of ['/api/companies/company-2/events', '/api/companies/company-2/sources']) {
      const result = await handler({ method: 'GET', pathname, search: '', body: undefined, signal: new AbortController().signal });
      expect(result).toMatchObject({ status: 403, data: { status: 'FORBIDDEN' } });
    }
    expect(runtime.listCompanyEvents).not.toHaveBeenCalled();
    expect(runtime.listCompanySources).not.toHaveBeenCalled();
  });

  it('returns INVALID_INPUT for malformed encoded company or Memory path segments', async () => {
    const runtime = fakeRuntime();
    const handler = createWorkbenchRouteHandler(runtime, config);
    const company = await handler({ method: 'GET', pathname: '/api/companies/%ZZ/profile', search: '', body: undefined, signal: new AbortController().signal });
    const memory = await handler({ method: 'GET', pathname: '/api/companies/company-1/memories/%ZZ', search: '', body: undefined, signal: new AbortController().signal });
    expect(company).toMatchObject({ status: 400, data: { status: 'INVALID_INPUT' } });
    expect(memory).toMatchObject({ status: 400, data: { status: 'INVALID_INPUT' } });
    expect(runtime.getCompanyProfile).not.toHaveBeenCalled();
    expect(runtime.inspectMemory).not.toHaveBeenCalled();
  });

  it('routes a valid Memory path to the trusted inspection service', async () => {
    const runtime = fakeRuntime();
    const handler = createWorkbenchRouteHandler(runtime, config);
    const result = await handler({ method: 'GET', pathname: '/api/companies/company-1/memories/mem-1', search: '?version=2', body: undefined, signal: new AbortController().signal });
    expect(result.status).toBe(200);
    expect(runtime.inspectMemory).toHaveBeenCalledWith(expect.objectContaining({ subject: { type: 'company', id: 'company-1' }, memory_id: 'mem-1', version: 2 }));
  });
});
