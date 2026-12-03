import { createServer as createNodeServer } from 'node:http';
import { resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createServer as createViteServer } from 'vite';
import { createWorkbenchHttpServer } from '../../src/agent/http-server.js';
import { createWorkbenchRouteHandler } from '../../src/agent/workbench-workflows.js';
import { createHttpWorkbenchServices } from '../../web/src/services/http-workbench-services.js';

const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => { await Promise.all(closers.splice(0).map((close) => close())); });

async function reservePort(): Promise<number> {
  const server = createNodeServer();
  await new Promise<void>((resolveListen, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolveListen); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
  const { port } = address;
  await new Promise<void>((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()));
  return port;
}

it('proxies browser same-origin requests to the configured Agent port without inventing GET Origin or forwarding PDF', async () => {
  const previous = {
    api: process.env.WORKBENCH_API_PORT,
    mode: process.env.VITE_WORKBENCH_MODE,
    pdf: process.env.VITE_PDF_API_TARGET,
  };
  const apiPort = await reservePort();
  let pdfCalls = 0;
  const pdfStub = createNodeServer((_request, response) => { pdfCalls++; response.end('pdf proxy reached'); });
  await new Promise<void>((resolveListen, reject) => { pdfStub.once('error', reject); pdfStub.listen(0, '127.0.0.1', resolveListen); });
  const pdfAddress = pdfStub.address();
  if (!pdfAddress || typeof pdfAddress === 'string') throw new Error('Expected PDF stub listener');
  closers.push(() => new Promise<void>((resolveClose, reject) => pdfStub.close((error) => error ? reject(error) : resolveClose())));

  process.env.WORKBENCH_API_PORT = String(apiPort);
  process.env.VITE_WORKBENCH_MODE = 'local';
  process.env.VITE_PDF_API_TARGET = `http://127.0.0.1:${pdfAddress.port}`;
  const vite = await createViteServer({ configFile: resolve('vite.config.ts'), server: { host: '127.0.0.1', port: 0, strictPort: false } });
  await vite.listen();
  closers.push(() => vite.close());
  const viteAddress = vite.httpServer?.address();
  if (!viteAddress || typeof viteAddress === 'string') throw new Error('Expected Vite listener');
  const workbenchOrigin = `http://127.0.0.1:${viteAddress.port}`;

  const config = {
    root: 'C:\\memory',
    auth: { principal_id: 'operator-1', actor_type: 'human' as const, authorized_company_ids: ['cmp_proxy'], capabilities: ['read' as const] },
    allow_model_outbound: false,
    managed_companies: [{ company_id: 'cmp_proxy', company_name: '代理测试企业', aliases: [] }],
  };
  const runtime = {
    ask: async () => ({ status: 'NO_MATCH', retrieval_status: 'NO_MATCH', citations: [], diagnostics: [] }),
    getCompanyProfile: async () => ({ status: 'NO_MATCH' }),
    generateCompanySynthesis: async () => ({ status: 'NO_MATCH' }),
    inspectMemory: async () => ({ status: 'NO_MATCH' }),
    resolveSources: async () => ({ status: 'NO_MATCH' }),
    listCompanyEvents: async () => ({ request_id: 'req_events', status: 'OK', data: { events: [] } }),
    listCompanySources: async () => ({ request_id: 'req_sources', status: 'OK', data: { sources: [] } }),
  };
  const api = await createWorkbenchHttpServer({
    allowedOrigin: workbenchOrigin,
    maxBodyBytes: 1_048_576,
    port: apiPort,
    handler: createWorkbenchRouteHandler(runtime, config),
  });
  closers.push(() => api.close());

  try {
    const session = await fetch(`${workbenchOrigin}/api/session`, {
      method: 'POST', headers: { Origin: workbenchOrigin, 'Content-Type': 'application/json' }, body: '{}',
    });
    expect(session.status).toBe(200);
    const { token } = await session.json() as { token: string };
    const companies = await fetch(`${workbenchOrigin}/api/companies`, {
      headers: { Authorization: `Bearer ${token}`, 'Sec-Fetch-Site': 'same-origin' },
    });
    expect(companies.status).toBe(200);
    expect(await companies.json()).toMatchObject([{ company_id: 'cmp_proxy' }]);

    const browserFetch: typeof fetch = (input, init = {}) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, workbenchOrigin);
      const headers = new Headers(init.headers);
      headers.set('Sec-Fetch-Site', 'same-origin');
      if (init.method?.toUpperCase() !== 'GET') headers.set('Origin', workbenchOrigin);
      return fetch(url, { ...init, headers });
    };
    const services = createHttpWorkbenchServices({ fetch: browserFetch });
    expect((await services.query.listMemoryEvents('cmp_proxy', null)).status).toBe('OK');
    expect((await services.query.listSources('cmp_proxy', null)).status).toBe('OK');

    const foreign = await fetch(`${workbenchOrigin}/api/companies`, {
      headers: { Authorization: `Bearer ${token}`, Origin: 'http://evil.example' },
    });
    expect(foreign.status).toBe(403);

    await fetch(`${workbenchOrigin}/api/pdf/probe`);
    expect(pdfCalls).toBe(0);
  } finally {
    process.env.WORKBENCH_API_PORT = previous.api;
    process.env.VITE_WORKBENCH_MODE = previous.mode;
    process.env.VITE_PDF_API_TARGET = previous.pdf;
  }
});
