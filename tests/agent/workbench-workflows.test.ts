import { describe, expect, it, vi } from 'vitest';
import { createWorkbenchRouteHandler } from '../../src/agent/workbench-workflows.js';

const config = {
  root: 'C:\\memory',
  auth: { principal_id: 'operator-1', actor_type: 'human' as const, authorized_company_ids: ['company-1'], capabilities: ['read' as const] },
  allow_model_outbound: false,
  managed_companies: [{ company_id: 'company-1', company_name: '测试企业', aliases: [] }],
};

function fakeRuntime() {
  return {
    ask: vi.fn(async (request: unknown) => ({ status: 'OK', request })),
    getCompanyProfile: vi.fn(async (request: unknown) => ({ status: 'OK', request })),
    generateCompanySynthesis: vi.fn(async (request: unknown) => ({ status: 'OK', request })),
    inspectMemory: vi.fn(async (request: unknown) => ({ status: 'OK', request })),
    resolveSources: vi.fn(async (request: unknown) => ({ status: 'OK', request })),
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

  it('preserves explicit business filters through the HTTP route', async () => {
    const runtime = fakeRuntime();
    const handler = createWorkbenchRouteHandler(runtime, config);
    await handler({ method: 'POST', pathname: '/api/companies/company-1/search', search: '', body: { text: 'query', as_of: null, read_scope: 'focused', explicit_conditions: { memory_categories: ['company_profile'] } }, signal: new AbortController().signal });
    expect(runtime.ask).toHaveBeenCalledWith(expect.objectContaining({ explicit_conditions: { memory_categories: ['company_profile'] } }));
  });
});
