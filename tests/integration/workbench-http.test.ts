import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { AgentRuntime } from '../../src/agent/runtime.js';
import { createWorkbenchHttpServer } from '../../src/agent/http-server.js';
import { createWorkbenchRouteHandler } from '../../src/agent/workbench-workflows.js';
import { openStorageDatabase } from '../../src/storage/database.js';
import { SourceStorage } from '../../src/storage/source-store.js';
import { createHttpWorkbenchServices } from '../../web/src/services/http-workbench-services.js';
import { temporaryDirectory } from '../storage/temp-dir.js';

const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => { await Promise.all(closers.splice(0).map((close) => close())); });

const embeddingProvider = { descriptor: { model: 'Qwen/Qwen3-Embedding-0.6B' as const, revision: 'controlled', runtime: 'test', dimensions: 2, document_recipe: 'qwen3-document-plain-v1' as const, query_recipe: 'qwen3-query-instruct-v1' as const }, async embed(texts: readonly string[]) { return texts.map(() => [1, 0]); } };

async function openHttp(root: string, auth: { principal_id: string; actor_type: 'human'; authorized_company_ids: string[]; capabilities: ('read' | 'write')[] }, runtime: AgentRuntime, maxContextChars?: number, allowModelOutbound = true) {
  const config = { root, auth, allow_model_outbound: allowModelOutbound, managed_companies: [{ company_id: 'cmp_e2e', company_name: '联调虚构企业', aliases: [] }] };
  const origin = 'http://127.0.0.1:5173';
  const routes = {
    ask: (request: Parameters<AgentRuntime['ask']>[0]) => runtime.ask({ ...request, ...(maxContextChars ? { max_context_chars: maxContextChars } : {}) }),
    getCompanyProfile: (request: Parameters<AgentRuntime['getCompanyProfile']>[0]) => runtime.getCompanyProfile(request),
    generateCompanySynthesis: (request: Parameters<AgentRuntime['generateCompanySynthesis']>[0]) => runtime.generateCompanySynthesis(request),
    inspectMemory: (request: Parameters<AgentRuntime['inspectMemory']>[0]) => runtime.inspectMemory(request),
    resolveSources: (request: Parameters<AgentRuntime['resolveSources']>[0]) => runtime.resolveSources(request),
    listCompanyEvents: (request: Parameters<AgentRuntime['listCompanyEvents']>[0]) => runtime.listCompanyEvents(request),
    listCompanySources: (request: Parameters<AgentRuntime['listCompanySources']>[0]) => runtime.listCompanySources(request),
  };
  const server = await createWorkbenchHttpServer({ allowedOrigin: origin, maxBodyBytes: 1_048_576, port: 0, handler: createWorkbenchRouteHandler(routes, config) });
  closers.push(() => server.close());
  const browserFetch: typeof fetch = (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, server.origin);
    const headers = new Headers(init.headers);
    headers.set('Sec-Fetch-Site', 'same-origin');
    if (init.method?.toUpperCase() !== 'GET') headers.set('Origin', origin);
    return fetch(url, { ...init, headers });
  };
  return createHttpWorkbenchServices({ fetch: browserFetch });
}

async function emptyCompanyRoot(prefix: string) {
  const root = await temporaryDirectory(prefix);
  const db = openStorageDatabase(join(root, 'memory.db'));
  db.exec("INSERT INTO companies VALUES('cmp_e2e','联调虚构企业','[]','2026','2026')");
  db.close();
  const auth = { principal_id: 'local_operator', actor_type: 'human' as const, authorized_company_ids: ['cmp_e2e'], capabilities: ['read' as const] };
  return { root, auth };
}

it('connects a first-turn browser query to real versioned Memory and preserves history, citations, and read-only behavior', async () => {
  const root = await temporaryDirectory('workbench-e2e-');
  const db = openStorageDatabase(join(root, 'memory.db'));
  db.exec("INSERT INTO companies VALUES('cmp_e2e','联调虚构企业','[]','2026','2026')");
  db.close();
  const auth = { principal_id: 'local_operator', actor_type: 'human' as const, authorized_company_ids: ['cmp_e2e'], capabilities: ['read' as const, 'write' as const] };
  const runtime = await AgentRuntime.open({ root, auth, allowModelOutbound: true, embeddingProvider, chatProvider: { model: 'controlled-test-only', async complete(request) {
    const prompt = request.messages.at(-1)?.content ?? '';
    const match = /document_id: ([A-Za-z0-9_-]+), chunk_id: ([A-Za-z0-9_-]+)/.exec(prompt);
    if (prompt.includes('【来源清单（')) {
      if (!match) throw new Error('Expected trusted document source');
      return JSON.stringify({ company_profile: [{ topic_key: 'main_business', title: '主营业务', body_markdown: '主营精密部件[S1]。', source_refs: [{ source_type: 'document_chunk', document_id: match[1], chunk_id: match[2] }], time_info: null }], financial_characteristics: null, major_event: null, tracking_issue: null, review_record: null });
    }
    if (prompt.includes('候选记忆')) {
      if (!match) throw new Error('Expected trusted document source');
      return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '初始记录', evidence_refs: [{ source_type: 'document_chunk', document_id: match[1], chunk_id: match[2] }], proposed_patch: null, suggested_related_memory_ids: [] });
    }
    return '联调虚构企业主营精密部件[C1]。';
  } } });
  closers.push(() => runtime.close());
  const content = Buffer.from('【synthetic】主营精密部件。');
  const seeded = await runtime.ingestDocument({ request_id: 'req_seed_e2e', source_operation_id: 'op_seed_e2e', subject: { type: 'company', id: 'cmp_e2e' }, file: { filename: 'business.md', content, sha256: createHash('sha256').update(content).digest('hex') }, metadata: { document_type: 'basic_info', published_at: null, report_period: null } });
  expect(seeded.candidates[0]?.status).toBe('committed');
  const seedRef = seeded.source_refs[0];
  if (!seedRef || seedRef.type !== 'document_chunk') throw new Error('Expected a document chunk source reference');
  const services = await openHttp(root, auth, runtime);
  const directory = await services.query.listCompanies();
  expect(directory.data?.[0]?.company_id).toBe('cmp_e2e');

  const profile = await services.query.getCompanyProfile('cmp_e2e', null);
  expect(profile.status).toBe('OK');
  const memoryId = profile.data?.memories[0]?.memory_id;
  if (!memoryId) throw new Error('Expected the seeded formal Memory in profile');
  expect(profile.data?.memories[0]?.current).toMatchObject({ memory_id: memoryId, version: 1 });
  const events = await services.query.listMemoryEvents('cmp_e2e', null);
  expect(events.data?.[0]).toMatchObject({ action: 'ADD', to_version: 1, memory_id: memoryId });
  const memory = await services.query.getMemoryRecord('cmp_e2e', memoryId, null);
  expect(memory.data?.current).toMatchObject({ memory_id: memoryId, version: 1 });
  const sources = await services.query.listSources('cmp_e2e', null);
  expect(sources.data?.[0]?.source_kind).toBe('document');
  const sourceBinding = memory.data?.current.source_refs[0];
  if (!sourceBinding) throw new Error('Expected formal Memory source binding');
  const resolved = await services.query.resolveAnchor('cmp_e2e', sourceBinding.anchor, null);
  expect(resolved.status).toBe('OK');
  expect(resolved.data?.segment.source_ref).toEqual(sourceBinding.ref);
  expect(resolved.data?.segment.text).toContain('主营精密部件');
  const historicalEvents = await services.query.listMemoryEvents('cmp_e2e', events.data![0]!.changed_at);
  expect(historicalEvents.data?.map((event) => event.event_id)).toEqual([events.data![0]!.event_id]);
  const historicalProfile = await services.query.getCompanyProfile('cmp_e2e', events.data![0]!.changed_at);
  expect(historicalProfile.data?.memories.map((item) => item.memory_id)).toEqual([seeded.candidates[0]?.memory_id]);

  // The first turn has no session company ID. The trusted one-company directory resolves it deterministically.
  const firstTurn = await services.agent.runAgentTurn({ text: '联调虚构企业主营业务是什么？', sessionCompanyIds: [], asOf: null });
  expect(firstTurn.status).toBe('OK');
  expect(firstTurn.data?.detected_company_ids).toEqual(['cmp_e2e']);
  expect(firstTurn.data?.assistant_message).toMatchObject({ answer_kind: 'long_term_memory', result_status: 'OK' });
  expect(firstTurn.data?.assistant_message.citations?.[0]).toMatchObject({
    company_id: 'cmp_e2e', source_kind: 'long_term_memory', memory_id: seeded.candidates[0]?.memory_id,
    version: 1, source_ref: { kind: 'document_chunk', document_id: seedRef.document_id, chunk_id: seedRef.chunk_id },
  });

  const past = await services.agent.runAgentTurn({ text: '联调虚构企业主营业务是什么？', sessionCompanyIds: [], asOf: '2020-01-01T00:00:00.000Z' });
  expect(past.status).toBe('NO_MATCH');
  expect(past.data?.assistant_message).toMatchObject({ result_status: 'NO_MATCH', retrieval_status: 'NO_MATCH' });

  const partialServices = await openHttp(root, auth, runtime, 1);
  const partial = await partialServices.agent.runAgentTurn({ text: '联调虚构企业主营业务是什么？', sessionCompanyIds: [], asOf: null });
  expect(partial.status).toBe('PARTIAL');
  expect(partial.data?.assistant_message).toMatchObject({ result_status: 'PARTIAL', retrieval_status: 'OK' });

  const denied = await services.agent.runAgentTurn({ text: '跨企业查询', sessionCompanyIds: ['cmp_other'], asOf: null });
  expect(denied.status).toBe('FORBIDDEN');
  const after = openStorageDatabase(join(root, 'memory.db'));
  expect(after.prepare('SELECT COUNT(*) AS n FROM memory_events').get()?.n).toBe(1);
  after.close();
});

it('returns source fallback as evidence while preserving its underlying NO_MATCH retrieval status', async () => {
  const root = await temporaryDirectory('workbench-source-e2e-');
  const db = openStorageDatabase(join(root, 'memory.db'));
  db.exec("INSERT INTO companies VALUES('cmp_e2e','联调虚构企业','[]','2026','2026')");
  db.close();
  const auth = { principal_id: 'local_operator', actor_type: 'human' as const, authorized_company_ids: ['cmp_e2e'], capabilities: ['read' as const, 'write' as const] };
  const storage = await SourceStorage.open(root, openStorageDatabase(join(root, 'memory.db')), { embeddingProvider });
  const bytes = Buffer.from('【synthetic】联调虚构企业2024年营业收入20亿元。');
  const source = await storage.ingestDocument({ request_id: 'req_source_e2e', subject: { type: 'company', id: 'cmp_e2e' }, auth, operation_id: 'op_source_e2e', file: { filename: 'annual.md', content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'annual_report', published_at: '2025-03-01T00:00:00.000Z', report_period: '2024' } });
  expect(source.status).toBe('OK');
  storage.close();
  let answerCalls = 0;
  const runtime = await AgentRuntime.open({ root, auth: { ...auth, capabilities: ['read'] }, allowModelOutbound: true, chatProvider: { model: 'controlled-test-only', async complete(request) {
    answerCalls++;
    const prompt = request.messages.at(-1)?.content ?? '';
    const citation = /\[(C\d+)\] 资料证据/.exec(prompt)?.[1];
    if (!citation) throw new Error('Expected source evidence citation');
    return `原始资料记载主营业务收入20亿元[${citation}]，该内容不是正式长期记忆。`;
  } } });
  closers.push(() => runtime.close());
  const services = await openHttp(root, { ...auth, capabilities: ['read'] }, runtime);
  const turn = await services.agent.runAgentTurn({ text: '联调虚构企业营业收入是多少？', sessionCompanyIds: [], asOf: null });
  expect(turn.status).toBe('OK');
  expect(turn.data?.assistant_message).toMatchObject({ answer_kind: 'source_evidence', retrieval_status: 'NO_MATCH', result_status: 'OK' });
  expect(turn.data?.assistant_message.citations?.[0]).toMatchObject({ company_id: 'cmp_e2e', source_kind: 'source_evidence', source_ref: { kind: 'document_chunk' } });
  expect(turn.data?.assistant_message.citations?.[0]).not.toHaveProperty('memory_id');
  expect(answerCalls).toBe(1);
  const afterResearch = openStorageDatabase(join(root, 'memory.db'));
  expect(afterResearch.prepare('SELECT COUNT(*) AS n FROM memories').get()?.n).toBe(0);
  expect(afterResearch.prepare('SELECT COUNT(*) AS n FROM memory_events').get()?.n).toBe(0);
  afterResearch.close();
});

it('preserves real AgentRuntime outbound-gate and missing-model errors through HTTP and the adapter', async () => {
  const cases = [
    { prefix: 'workbench-outbound-denied-', allowModelOutbound: false, expectedStatus: 'FORBIDDEN', expectedCode: 'FORBIDDEN' },
    { prefix: 'workbench-model-missing-', allowModelOutbound: true, expectedStatus: 'ERROR', expectedCode: 'MODEL_UNAVAILABLE' },
  ] as const;

  for (const testCase of cases) {
    const { root, auth } = await emptyCompanyRoot(testCase.prefix);
    const runtime = await AgentRuntime.open({ root, auth, allowModelOutbound: testCase.allowModelOutbound, chatProvider: null });
    closers.push(() => runtime.close());
    const services = await openHttp(root, auth, runtime, undefined, testCase.allowModelOutbound);
    const result = await services.agent.runAgentTurn({ text: '联调虚构企业主营业务是什么？', sessionCompanyIds: [], asOf: null });
    expect(result.status).toBe(testCase.expectedStatus);
    expect(result.error?.code).toBe(testCase.expectedCode);
    expect(result.error?.message).not.toContain('INTERNAL_ERROR');
  }
});

it('preserves a formal Retrieval PARTIAL error through real AgentRuntime, HTTP, and adapter', async () => {
  const { root, auth } = await emptyCompanyRoot('workbench-retrieval-error-');
  const seedAuth = { ...auth, capabilities: ['read', 'write'] as ('read' | 'write')[] };
  const seedRuntime = await AgentRuntime.open({ root, auth: seedAuth, allowModelOutbound: true, embeddingProvider, chatProvider: { model: 'controlled-seed-only', async complete(request) {
    const prompt = request.messages.at(-1)?.content ?? '';
    const match = /document_id: ([A-Za-z0-9_-]+), chunk_id: ([A-Za-z0-9_-]+)/.exec(prompt);
    if (prompt.includes('【来源清单（')) {
      if (!match) throw new Error('Expected trusted document source');
      return JSON.stringify({ company_profile: [{ topic_key: 'main_business', title: '主营业务', body_markdown: '主营精密部件[S1]。', source_refs: [{ source_type: 'document_chunk', document_id: match[1], chunk_id: match[2] }], time_info: null }], financial_characteristics: null, major_event: null, tracking_issue: null, review_record: null });
    }
    if (prompt.includes('候选记忆')) {
      if (!match) throw new Error('Expected trusted document source');
      return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '初始记录', evidence_refs: [{ source_type: 'document_chunk', document_id: match[1], chunk_id: match[2] }], proposed_patch: null, suggested_related_memory_ids: [] });
    }
    return '联调虚构企业主营精密部件[C1]。';
  } } });
  closers.push(() => seedRuntime.close());
  const content = Buffer.from('【synthetic】主营精密部件。');
  const seeded = await seedRuntime.ingestDocument({ request_id: 'req_seed_retrieval_error', source_operation_id: 'op_seed_retrieval_error', subject: { type: 'company', id: 'cmp_e2e' }, file: { filename: 'business.md', content, sha256: createHash('sha256').update(content).digest('hex') }, metadata: { document_type: 'basic_info', published_at: null, report_period: null } });
  expect(seeded.candidates[0]?.status).toBe('committed');
  seedRuntime.close();

  const modelComplete = vi.fn(async () => { throw new Error('retrieval failure must short-circuit before answer generation'); });
  const runtime = await AgentRuntime.open({ root, auth, allowModelOutbound: true, chatProvider: { model: 'controlled-query-only', complete: modelComplete } });
  closers.push(() => runtime.close());
  const services = await openHttp(root, auth, runtime);
  const result = await services.agent.runAgentTurn({ text: '联调虚构企业主营业务是什么？', sessionCompanyIds: [], asOf: null });

  expect(result.status).toBe('PARTIAL');
  expect(result.error).toMatchObject({ code: 'MODEL_UNAVAILABLE', retryable: false });
  expect(result.data?.assistant_message).toMatchObject({ result_status: 'PARTIAL', retrieval_status: 'PARTIAL', error: { code: 'MODEL_UNAVAILABLE', retryable: false } });
  expect(modelComplete).not.toHaveBeenCalled();
});

it('serves company event history and verified source catalog through real Storage, AgentRuntime, and HTTP', async () => {
  const root = await temporaryDirectory('workbench-library-e2e-');
  const db = openStorageDatabase(join(root, 'memory.db'));
  db.exec("INSERT INTO companies VALUES('cmp_e2e','联调虚构企业','[]','2026','2026'); INSERT INTO companies VALUES('cmp_other','另一虚构企业','[]','2026','2026')");
  const writeAuth = { principal_id: 'local_operator', actor_type: 'human' as const, authorized_company_ids: ['cmp_e2e'], capabilities: ['read' as const, 'write' as const] };
  const store = await SourceStorage.open(root, db);
  const content = Buffer.from('【synthetic】主营精密部件。');
  const ingested = await store.ingestDocument({
    request_id: 'req_library_doc', operation_id: 'op_library_doc', subject: { type: 'company', id: 'cmp_e2e' }, auth: writeAuth,
    file: { filename: 'business.md', content, sha256: createHash('sha256').update(content).digest('hex') },
    metadata: { document_type: 'basic_info', published_at: null, report_period: null },
  });
  if (ingested.status !== 'OK') throw new Error('Expected source document');
  const sourceRef = { type: 'document_chunk' as const, document_id: ingested.data.document_id, chunk_id: ingested.data.chunk_ids[0]! };
  const proposal = {
    action: 'ADD' as const, subtype: 'new' as const, target_memory_id: null, expected_version: null,
    change_reason: 'Initial synthetic fact', evidence_refs: [sourceRef],
    proposed_memory: { memory_category: 'company_profile' as const, memory_type: 'company_fact' as const, topic_key: 'main_business', title: '主营业务', body: '主营精密部件。[S1]', source_refs: [sourceRef], related_memory_ids: [] },
  };
  const first = await store.commitMemory({ request_id: 'req_library_add', subject: { type: 'company', id: 'cmp_e2e' }, auth: writeAuth, operation_id: 'op_library_add', retrieval_status: 'NO_MATCH', proposal });
  if (first.status !== 'PARTIAL' || first.data.outcome === 'skipped') throw new Error('Expected published first version');
  const firstSnapshot = await store.getMemory({ request_id: 'req_library_snapshot', subject: { type: 'company', id: 'cmp_e2e' }, auth: writeAuth, memory_id: first.data.memory_id });
  if (firstSnapshot.status !== 'OK') throw new Error('Expected first version snapshot');
  const cutoff = firstSnapshot.data.snapshot.changed_at;
  await new Promise((resolve) => setTimeout(resolve, 5));
  const updatedProposal = {
    ...proposal, action: 'UPDATE' as const, subtype: 'refine' as const, target_memory_id: first.data.memory_id, expected_version: 1,
    change_reason: 'Updated synthetic fact', proposed_memory: { ...proposal.proposed_memory, body: '主营精密部件和控制器。[S1]' },
  };
  const second = await store.commitMemory({ request_id: 'req_library_update', subject: { type: 'company', id: 'cmp_e2e' }, auth: writeAuth, operation_id: 'op_library_update', retrieval_status: 'OK', proposal: updatedProposal });
  expect(second.status).toBe('PARTIAL');
  store.close();

  const readAuth = { principal_id: 'local_operator', actor_type: 'human' as const, authorized_company_ids: ['cmp_e2e'], capabilities: ['read' as const] };
  const runtime = await AgentRuntime.open({ root, auth: readAuth, allowModelOutbound: false, chatProvider: null });
  closers.push(() => runtime.close());
  const origin = 'http://127.0.0.1:5173';
  const config = { root, auth: readAuth, allow_model_outbound: false, managed_companies: [{ company_id: 'cmp_e2e', company_name: '联调虚构企业', aliases: [] }] };
  const routes = {
    ask: (request: Parameters<AgentRuntime['ask']>[0]) => runtime.ask(request),
    getCompanyProfile: (request: Parameters<AgentRuntime['getCompanyProfile']>[0]) => runtime.getCompanyProfile(request),
    generateCompanySynthesis: (request: Parameters<AgentRuntime['generateCompanySynthesis']>[0]) => runtime.generateCompanySynthesis(request),
    inspectMemory: (request: Parameters<AgentRuntime['inspectMemory']>[0]) => runtime.inspectMemory(request),
    resolveSources: (request: Parameters<AgentRuntime['resolveSources']>[0]) => runtime.resolveSources(request),
    listCompanyEvents: (request: Parameters<AgentRuntime['listCompanyEvents']>[0]) => runtime.listCompanyEvents(request),
    listCompanySources: (request: Parameters<AgentRuntime['listCompanySources']>[0]) => runtime.listCompanySources(request),
  };
  const server = await createWorkbenchHttpServer({ allowedOrigin: origin, maxBodyBytes: 1_048_576, port: 0, handler: createWorkbenchRouteHandler(routes, config) });
  closers.push(() => server.close());
  const sessionResponse = await fetch(`${server.origin}/api/session`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: '{}' });
  const session = await sessionResponse.json() as { token: string };
  const get = (path: string) => fetch(`${server.origin}${path}`, { headers: { Authorization: `Bearer ${session.token}`, 'Sec-Fetch-Site': 'same-origin' } });

  const historyResponse = await get(`/api/companies/cmp_e2e/events?as_of=${encodeURIComponent(cutoff)}`);
  const history = await historyResponse.json() as { status: string; data?: { events: Array<{ action: string; to_version: number }> } };
  expect(historyResponse.status).toBe(200);
  expect(history).toMatchObject({ status: 'OK', data: { events: [{ action: 'ADD', to_version: 1 }] } });

  const sourceResponse = await get('/api/companies/cmp_e2e/sources');
  const sources = await sourceResponse.json() as { status: string; data?: { sources: Array<{ source_kind: string; segments: Array<{ text: string }> }> } };
  expect(sources).toMatchObject({ status: 'OK', data: { sources: [{ source_kind: 'document', segments: [{ text: '【synthetic】主营精密部件。' }] }] } });

  const denied = await get('/api/companies/cmp_other/events');
  expect(denied.status).toBe(403);
  expect(await denied.json()).toMatchObject({ status: 'FORBIDDEN' });
});
