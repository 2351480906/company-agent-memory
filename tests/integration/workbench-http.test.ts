import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { AgentRuntime } from '../../src/agent/runtime.js';
import { createWorkbenchHttpServer } from '../../src/agent/http-server.js';
import { createWorkbenchRouteHandler } from '../../src/agent/workbench-workflows.js';
import { openStorageDatabase } from '../../src/storage/database.js';
import { createHttpWorkbenchServices } from '../../web/src/services/http-workbench-services.js';
import { temporaryDirectory } from '../storage/temp-dir.js';

const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => { await Promise.all(closers.splice(0).map((close) => close())); });

it('connects the production HTTP adapter through local auth and preserves retrieval NO_MATCH', async () => {
  const root = await temporaryDirectory('workbench-e2e-');
  const db = openStorageDatabase(join(root, 'memory.db'));
  db.exec("INSERT INTO companies VALUES('cmp_e2e','联调虚构企业','[]','2026','2026')");
  db.close();
  const auth = { principal_id: 'local_operator', actor_type: 'human' as const, authorized_company_ids: ['cmp_e2e'], capabilities: ['read' as const] };
  const runtime = await AgentRuntime.open({ root, auth, allowModelOutbound: true, chatProvider: { model: 'controlled-test-only', async complete() { throw new Error('must not call after complete no-match'); } } });
  closers.push(() => runtime.close());
  const config = { root, auth, allow_model_outbound: true, managed_companies: [{ company_id: 'cmp_e2e', company_name: '联调虚构企业', aliases: [] }] };
  const origin = 'http://127.0.0.1:5173';
  const server = await createWorkbenchHttpServer({ allowedOrigin: origin, maxBodyBytes: 1_048_576, port: 0, handler: createWorkbenchRouteHandler(runtime, config) });
  closers.push(() => server.close());
  const localFetch: typeof fetch = (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, server.origin);
    const headers = new Headers(init?.headers);
    headers.set('Origin', origin);
    return fetch(url, { ...init, headers });
  };
  const sessionResponse = await localFetch('/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  expect(sessionResponse.status).toBe(200);
  const services = createHttpWorkbenchServices({ fetch: localFetch });
  const companies = await services.query.listCompanies();
  expect(companies.status).toBe('OK');
  expect(companies.data?.[0]?.company_id).toBe('cmp_e2e');
  const result = await services.query.searchMemories({
    company_id: 'cmp_e2e', query_text: '不存在的主题', as_of: null, category: 'all', topic_key: 'all',
    verified_only: false, verification_status: 'all', lifecycle_status: 'all', tracking_status: 'all', risk_status: 'all', report_period: 'all',
  });
  expect(result.status).toBe('NO_MATCH');
  expect(result.retrieval_status).toBe('NO_MATCH');
  expect(result.hits).toEqual([]);
});
