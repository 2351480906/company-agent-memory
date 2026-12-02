import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { AgentRuntime } from '../../src/agent/runtime.js';
import { openStorageDatabase } from '../../src/storage/database.js';
import { temporaryDirectory } from '../storage/temp-dir.js';
import { createWorkbenchRouteHandler } from '../../src/agent/workbench-workflows.js';

const runtimes: AgentRuntime[] = [];
afterEach(() => { for (const runtime of runtimes.splice(0)) runtime.close(); });

it('uses real AgentRuntime for an authorized profile read with outbound disabled', async () => {
  const root = await temporaryDirectory('workbench-http-');
  const db = openStorageDatabase(join(root, 'memory.db'));
  db.exec("INSERT INTO companies VALUES('cmp_http','本机测试企业','[]','2026','2026')");
  db.close();
  const auth = { principal_id: 'local_operator', actor_type: 'human' as const, authorized_company_ids: ['cmp_http'], capabilities: ['read' as const] };
  const runtime = await AgentRuntime.open({ root, auth, allowModelOutbound: false, chatProvider: { model: 'must-not-call', async complete() { throw new Error('unexpected network call'); } } });
  runtimes.push(runtime);
  const config = { root, auth, allow_model_outbound: false, managed_companies: [{ company_id: 'cmp_http', company_name: '本机测试企业', aliases: [] }] };
  const handler = createWorkbenchRouteHandler(runtime, config);
  const result = await handler({ method: 'GET', pathname: '/api/companies/cmp_http/profile', search: '', body: undefined, signal: new AbortController().signal });
  expect(result.status).toBe(200);
  expect((result.data as { status: string }).status).toBe('OK');
});
