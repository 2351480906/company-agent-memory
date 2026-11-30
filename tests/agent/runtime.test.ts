import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { AgentRuntime } from '../../src/agent/runtime.js';
import { riskStatusSchema, trackingStatusSchema } from '../../src/domain/taxonomy.js';
import { openStorageDatabase } from '../../src/storage/database.js';
import { SourceStorage } from '../../src/storage/source-store.js';
import * as files from '../../src/storage/source-files.js';
import { temporaryDirectory } from '../storage/temp-dir.js';

const running: AgentRuntime[] = [];
afterEach(() => { for (const runtime of running.splice(0)) runtime.close(); });
const auth = { principal_id: 'trusted_host', actor_type: 'system' as const, authorized_company_ids: ['cmp_agent'], capabilities: ['read' as const, 'write' as const] };
const subject = { type: 'company' as const, id: 'cmp_agent' };

async function root() {
  const directory = await temporaryDirectory('agent-runtime-');
  const db = openStorageDatabase(join(directory, 'memory.db'));
  db.exec("INSERT INTO companies VALUES('cmp_agent','虚构企业','[]','2026','2026')");
  db.close();
  return directory;
}

it('gates authorization and outbound policy before source IO or model calls', async () => {
  const directory = await root();
  let calls = 0;
  const runtime = await AgentRuntime.open({ root: directory, auth: { ...auth, capabilities: ['read'] }, allowModelOutbound: true, chatProvider: { model: 'controlled', async complete() { calls++; return '{}'; } } });
  running.push(runtime);
  const bytes = Buffer.from('【synthetic】主营压铸件');
  const request = { request_id: 'req_auth', source_operation_id: 'op_auth', subject, file: { filename: 'a.md', content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'basic_info' as const, published_at: null, report_period: null } };
  expect((await runtime.ingestDocument(request)).failure?.status).toBe('FORBIDDEN');
  expect((await runtime.ingestDocument({ ...request, subject: { type: 'user', id: 'user_1' } })).failure?.status).toBe('UNSUPPORTED_SUBJECT');
  expect((await runtime.ingestDocument({ ...request, subject: { type: 'company', id: 'other_company' } })).failure?.status).toBe('FORBIDDEN');
  expect((await runtime.inspectMemory({ request_id: 'req_read_only', subject, memory_id: 'missing_memory' })).status).toBe('NO_MATCH');
  expect((await runtime.rebuildIndexes({ request_id: 'req_rebuild_denied', subject, scope: 'all' })).status).toBe('FORBIDDEN');
  expect(calls).toBe(0);
  await expect(AgentRuntime.open({ root: directory, auth, allowModelOutbound: true, chatProvider: null })).rejects.toThrow('already open');
});

it('fails closed when model use is denied or no provider is configured', async () => {
  const directory = await root();
  let calls = 0;
  const bytes = Buffer.from('【synthetic】资料');
  const request = { request_id: 'req_policy', source_operation_id: 'op_policy', subject, file: { filename: 'a.md', content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'basic_info' as const, published_at: null, report_period: null } };
  const denied = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: false, chatProvider: { model: 'controlled', async complete() { calls++; return '{}'; } } });
  expect((await denied.ingestDocument({ ...request, file: { ...request.file, filename: '' } })).failure?.status).toBe('INVALID_INPUT');
  expect((await denied.ingestDocument(request)).failure?.status).toBe('FORBIDDEN');
  expect(calls).toBe(0);
  denied.close();
  const unavailable = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: true, chatProvider: null });
  running.push(unavailable);
  expect((await unavailable.ingestDocument(request)).failure?.code).toBe('MODEL_UNAVAILABLE');
});

it('uses real source, extraction, retrieval, update and writer for ADD', async () => {
  const directory = await root();
  let modelCalls = 0;
  let documentId = '';
  let chunkId = '';
  let existingMemoryId = '';
  const runtime = await AgentRuntime.open({
    root: directory, auth, allowModelOutbound: true,
    chatProvider: { model: 'controlled', async complete(request) {
      const text = request.messages.at(-1)?.content ?? '';
      if (++modelCalls % 2 === 1) {
        const match = /document_id: ([A-Za-z0-9_-]+), chunk_id: ([A-Za-z0-9_-]+)/.exec(text);
        if (!match) throw new Error('Expected a verified Document Chunk in extraction prompt');
        documentId = match[1]!; chunkId = match[2]!;
        return JSON.stringify({ company_profile: [{ topic_key: 'main_business', title: '主营业务', body_markdown: '主营压铸件[S1]。', source_refs: [{ source_type: 'document_chunk', document_id: documentId, chunk_id: chunkId }], time_info: null }], financial_characteristics: null, major_event: null, tracking_issue: null, review_record: null });
      }
      if (modelCalls === 4) return JSON.stringify({ decision_status: 'decided', action: 'SKIP', subtype: null, target_memory_id: existingMemoryId, reason: '资料完全重复', evidence_refs: [], proposed_patch: null, suggested_related_memory_ids: [] });
      return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '独立业务', evidence_refs: [{ source_type: 'document_chunk', document_id: documentId, chunk_id: chunkId }], proposed_patch: null, suggested_related_memory_ids: [] });
    } },
    embeddingProvider: { descriptor: { model: 'Qwen/Qwen3-Embedding-0.6B', revision: 'controlled', runtime: 'test', dimensions: 2, document_recipe: 'qwen3-document-plain-v1', query_recipe: 'qwen3-query-instruct-v1' }, async embed(texts: readonly string[]) { return texts.map(() => [1, 0]); } },
  });
  running.push(runtime);
  const bytes = Buffer.from('【synthetic】主营压铸件');
  const result = await runtime.ingestDocument({ request_id: 'req_add', source_operation_id: 'op_document_add', subject, file: { filename: 'a.md', content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'basic_info', published_at: null, report_period: null } });
  expect(result.source_result?.status).toBe('OK');
  expect(result.extracted_count).toBe(1);
  expect(result.candidates[0]?.action).toBe('ADD');
  expect(result.candidates[0]?.memory_id).toBeTruthy();
  expect(result.candidates[0]?.event_id).toMatch(/^evt_/);
  const originalCommit = result.candidates[0]?.committed_input;
  expect(originalCommit).toBeDefined();
  expect(await runtime.retryCommit(null)).toMatchObject({ request_id: 'invalid_request', status: 'INVALID_INPUT' });
  expect(await runtime.retryCommit({ ...originalCommit!, auth: null })).toMatchObject({ status: 'INVALID_INPUT' });
  const committedReplay = await runtime.retryCommit(originalCommit!);
  expect(committedReplay).toMatchObject({ status: 'OK', data: { outcome: 'replayed', memory_id: result.candidates[0]?.memory_id, version: 1 } });
  expect(await runtime.retryCommit({ ...originalCommit!, operation_id: 'unrecorded_operation' })).toMatchObject({ status: 'NO_MATCH', error: { code: 'NO_MATCH' } });
  expect(await runtime.retryCommit({ ...originalCommit!, operation_id: 'bad id!' })).toMatchObject({ status: 'INVALID_INPUT' });
  expect(await runtime.retryCommit({ ...originalCommit!, auth: { ...originalCommit!.auth, capabilities: ['write', 'read'] } })).toMatchObject({ status: 'OK', data: { outcome: 'replayed' } });
  expect(await runtime.retryCommit({ ...originalCommit!, auth: { ...originalCommit!.auth, principal_id: 'other_actor' } })).toMatchObject({ status: 'FORBIDDEN' });
  expect(await runtime.retryCommit({ ...originalCommit!, proposal: { ...originalCommit!.proposal, change_reason: 'changed replay payload' } })).toMatchObject({ status: 'ERROR', error: { code: 'IDEMPOTENCY_CONFLICT' } });
  existingMemoryId = result.candidates[0]!.memory_id!;
  const memory = await runtime.inspectMemory({ request_id: 'req_inspect', subject, memory_id: result.candidates[0]!.memory_id! });
  expect(memory).toMatchObject({ status: 'OK', data: { snapshot: { body: '主营压铸件[S1]。' } } });
  const evidence = await runtime.resolveSources({ request_id: 'req_source', subject, source_refs: result.source_refs, as_of: null });
  expect(evidence.status).toBe('OK');
  expect((await runtime.processExistingSources({ request_id: 'req_invalid_source_operation', source_operation_id: 'bad id!', subject, source_refs: result.source_refs })).failure?.status).toBe('INVALID_INPUT');
  expect(modelCalls).toBe(2);
  const replay = await runtime.ingestDocument({ request_id: 'req_add', source_operation_id: 'op_document_add', subject, file: { filename: 'a.md', content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'basic_info', published_at: null, report_period: null } });
  expect(replay.status).toBe('partial');
  expect(replay.candidates).toHaveLength(0);
  expect(modelCalls).toBe(2);
  const reprocessed = await runtime.processExistingSources({ request_id: 'req_reprocess', source_operation_id: 'op_reprocess', subject, source_refs: result.source_refs });
  expect(reprocessed.candidates[0]).toMatchObject({ status: 'skipped', action: 'SKIP' });
  expect(reprocessed.candidates[0]?.event_id).toBeUndefined();
  expect(modelCalls).toBe(4);
  expect(await runtime.inspectMemory({ request_id: 'req_after_skip', subject, memory_id: existingMemoryId })).toMatchObject({ status: 'OK', data: { snapshot: { version: 1 } } });
  const savedCommit = structuredClone(originalCommit!);
  originalCommit!.auth.authorized_company_ids.push('cmp_other');
  originalCommit!.auth.capabilities.push('rebuild_indexes');
  originalCommit!.auth.principal_id = 'intruder';
  expect((await runtime.processExistingSources({ request_id: 'req_mutated_auth', source_operation_id: 'op_mutated_auth', subject: { type: 'company', id: 'cmp_other' }, source_refs: result.source_refs })).failure?.status).toBe('FORBIDDEN');
  expect((await runtime.rebuildIndexes({ request_id: 'req_mutated_capability', subject, scope: 'fts' })).status).toBe('FORBIDDEN');
  runtime.close();
  const restarted = await AgentRuntime.open({ root: directory, auth: { ...auth, capabilities: ['write', 'read', 'rebuild_indexes'] }, allowModelOutbound: false, chatProvider: null });
  running.push(restarted);
  expect(await restarted.retryCommit(savedCommit)).toMatchObject({ status: 'PARTIAL', data: { outcome: 'replayed', memory_id: existingMemoryId, version: 1, recovery: 'indexes_pending' } });
  restarted.close();
  const otherActor = await AgentRuntime.open({ root: directory, auth: { ...auth, principal_id: 'other_actor' }, allowModelOutbound: false, chatProvider: null });
  running.push(otherActor);
  expect(await otherActor.retryCommit(savedCommit)).toMatchObject({ status: 'FORBIDDEN', error: { code: 'FORBIDDEN' } });
  otherActor.close();
  const readOnly = await AgentRuntime.open({ root: directory, auth: { ...auth, capabilities: ['read'] }, allowModelOutbound: false, chatProvider: null });
  running.push(readOnly);
  expect(await readOnly.retryCommit(savedCommit)).toMatchObject({ status: 'FORBIDDEN', error: { code: 'FORBIDDEN' } });
});

it('processes two candidates serially so the second comparison sees the first publication', async () => {
  const directory = await root();
  let calls = 0;
  let secondPrompt = '';
  let ref = { source_type: 'document_chunk', document_id: '', chunk_id: '' };
  const runtime = await AgentRuntime.open({
    root: directory, auth, allowModelOutbound: true,
    chatProvider: { model: 'controlled', async complete(request) {
      const prompt = request.messages.at(-1)?.content ?? '';
      if (++calls === 1) {
        const match = /document_id: ([A-Za-z0-9_-]+), chunk_id: ([A-Za-z0-9_-]+)/.exec(prompt);
        if (!match) throw new Error('Expected verified source');
        ref = { source_type: 'document_chunk', document_id: match[1]!, chunk_id: match[2]! };
        return JSON.stringify({ company_profile: [{ topic_key: 'main_business', title: '主营业务', body_markdown: '主营压铸件[S1]。', source_refs: [ref], time_info: null }], financial_characteristics: [{ topic_key: 'revenue_performance', title: '营业收入', body_markdown: '营收20亿元[S1]。', source_refs: [ref], time_info: null }], major_event: null, tracking_issue: null, review_record: null });
      }
      if (calls === 3) secondPrompt = prompt;
      return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '不同主题事项', evidence_refs: [ref], proposed_patch: null, suggested_related_memory_ids: [] });
    } },
    embeddingProvider: { descriptor: { model: 'Qwen/Qwen3-Embedding-0.6B', revision: 'controlled', runtime: 'test', dimensions: 2, document_recipe: 'qwen3-document-plain-v1', query_recipe: 'qwen3-query-instruct-v1' }, async embed(texts: readonly string[]) { return texts.map(() => [1, 0]); } },
  });
  running.push(runtime);
  const bytes = Buffer.from('【synthetic】主营压铸件，营收20亿元。');
  const result = await runtime.ingestDocument({ request_id: 'req_two', source_operation_id: 'op_two', subject, file: { filename: 'two.md', content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'basic_info', published_at: null, report_period: null } });
  expect(result.extracted_count).toBe(2);
  expect(result.candidates.map(item => item.action)).toEqual(['ADD', 'ADD']);
  expect(result.candidates.every(item => Boolean(item.memory_id))).toBe(true);
  expect(secondPrompt).toContain(result.candidates[0]!.memory_id!);
  expect(calls).toBe(3);
});

it('keeps a valid candidate and extraction failure together in a partial batch report', async () => {
  const directory = await root();
  let ref = { source_type: 'document_chunk', document_id: '', chunk_id: '' };
  let calls = 0;
  const runtime = await AgentRuntime.open({
    root: directory, auth, allowModelOutbound: true,
    chatProvider: { model: 'controlled', async complete(request) {
      if (++calls <= 2) {
        const prompt = request.messages.at(-1)?.content ?? '';
        const match = /document_id: ([A-Za-z0-9_-]+), chunk_id: ([A-Za-z0-9_-]+)/.exec(prompt);
        if (match) ref = { source_type: 'document_chunk', document_id: match[1]!, chunk_id: match[2]! };
        return JSON.stringify({ company_profile: [
          { topic_key: 'main_business', title: '主营业务', body_markdown: '主营压铸件[S1]。', source_refs: [ref], time_info: null },
          { topic_key: 'not_a_topic', title: '非法主题', body_markdown: '错误[S1]。', source_refs: [ref], time_info: null },
        ], financial_characteristics: null, major_event: null, tracking_issue: null, review_record: null });
      }
      return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '独立业务', evidence_refs: [ref], proposed_patch: null, suggested_related_memory_ids: [] });
    } },
    embeddingProvider: { descriptor: { model: 'Qwen/Qwen3-Embedding-0.6B', revision: 'controlled', runtime: 'test', dimensions: 2, document_recipe: 'qwen3-document-plain-v1', query_recipe: 'qwen3-query-instruct-v1' }, async embed(texts: readonly string[]) { return texts.map(() => [1, 0]); } },
  });
  running.push(runtime);
  const bytes = Buffer.from('【synthetic】主营压铸件');
  const report = await runtime.ingestDocument({ request_id: 'req_partial', source_operation_id: 'op_partial', subject, file: { filename: 'partial.md', content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'basic_info', published_at: null, report_period: null } });
  expect(report.status).toBe('partial');
  expect(report.extracted_count).toBe(1);
  expect(report.extraction_failures).toHaveLength(1);
  expect(report.candidates[0]?.memory_id).toBeTruthy();
  expect(calls).toBe(3);
});

it('does not publish a fact sourced only from an assistant Context message', async () => {
  const directory = await root();
  let modelCalls = 0;
  const runtime = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: true, chatProvider: { model: 'controlled', async complete(request) {
    modelCalls++;
    const prompt = request.messages.at(-1)?.content ?? '';
    const match = /context_id: ([A-Za-z0-9_-]+), message_id: ([A-Za-z0-9_-]+)/.exec(prompt);
    if (!match) throw new Error('Expected Context in prompt');
    return JSON.stringify({ company_profile: [{ topic_key: 'main_business', title: '虚构业务', body_markdown: '营收100亿元[S1]。', source_refs: [{ source_type: 'context_message', context_id: match[1], message_id: match[2] }], time_info: null }], financial_characteristics: null, major_event: null, tracking_issue: null, review_record: null });
  } } });
  running.push(runtime);
  const report = await runtime.appendContext({ request_id: 'req_ai', source_operation_id: 'op_ai', subject, session_id: 'session_ai', source_type: 'real_conversation', messages: [{ message_id: 'message_ai', role: 'assistant', body: '营收100亿元', source_refs: [], occurred_at: new Date().toISOString() }] });
  expect(report.extracted_count).toBe(0);
  expect(report.candidates).toHaveLength(0);
  expect(report.status).not.toBe('complete');
  expect(modelCalls).toBeGreaterThan(0);
});

it('retains a published Memory identity when embedding indexing is pending', async () => {
  const directory = await root();
  let ref = { source_type: 'document_chunk', document_id: '', chunk_id: '' };
  let calls = 0;
  const runtime = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: true, chatProvider: { model: 'controlled', async complete(request) {
    if (++calls === 1) {
      const match = /document_id: ([A-Za-z0-9_-]+), chunk_id: ([A-Za-z0-9_-]+)/.exec(request.messages.at(-1)?.content ?? '');
      if (!match) throw new Error('Expected verified chunk');
      ref = { source_type: 'document_chunk', document_id: match[1]!, chunk_id: match[2]! };
      return JSON.stringify({ company_profile: [{ topic_key: 'main_business', title: '主营业务', body_markdown: '主营压铸件[S1]。', source_refs: [ref], time_info: null }], financial_characteristics: null, major_event: null, tracking_issue: null, review_record: null });
    }
    return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '独立业务', evidence_refs: [ref], proposed_patch: null, suggested_related_memory_ids: [] });
  } } });
  running.push(runtime);
  const bytes = Buffer.from('【synthetic】主营压铸件');
  const report = await runtime.ingestDocument({ request_id: 'req_pending', source_operation_id: 'op_pending', subject, file: { filename: 'pending.md', content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'basic_info', published_at: null, report_period: null } });
  expect(report.candidates[0]).toMatchObject({ status: 'published_indexes_pending', action: 'ADD', version: 1 });
  expect(report.candidates[0]?.memory_id).toBeTruthy();
  expect(report.candidates[0]?.pending_commit).toBeUndefined();
  expect((await runtime.inspectMemory({ request_id: 'req_pending_read', subject, memory_id: report.candidates[0]!.memory_id! })).status).toBe('OK');
});

it('does not approve an independent risk without a trusted StateApprover', async () => {
  const directory = await root();
  let ref = { source_type: 'document_chunk', document_id: '', chunk_id: '' };
  let calls = 0;
  const runtime = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: true, chatProvider: { model: 'controlled', async complete(request) {
    if (++calls === 1) {
      const match = /document_id: ([A-Za-z0-9_-]+), chunk_id: ([A-Za-z0-9_-]+)/.exec(request.messages.at(-1)?.content ?? '');
      if (!match) throw new Error('Expected verified chunk');
      ref = { source_type: 'document_chunk', document_id: match[1]!, chunk_id: match[2]! };
      return JSON.stringify({ company_profile: null, financial_characteristics: null, major_event: null, tracking_issue: [{ topic_key: 'regulatory_attention', title: '监管事项', body_markdown: '收到监管问询[S1]。', source_refs: [ref], time_info: null, tracking_kind: 'independent_risk', tracking_status: null }], review_record: null });
    }
    return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '独立风险', evidence_refs: [ref], proposed_patch: null, suggested_related_memory_ids: [] });
  } } });
  running.push(runtime);
  const bytes = Buffer.from('【synthetic】收到监管问询。');
  const report = await runtime.ingestDocument({ request_id: 'req_risk', source_operation_id: 'op_risk', subject, file: { filename: 'risk.md', content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'inquiry_letter', published_at: null, report_period: null } });
  expect(report.candidates[0]?.status).toBe('review_required');
  expect(report.candidates[0]?.failure).toMatchObject({ code: 'INVALID_INPUT', message: 'Trusted state/risk confirmation required' });
  expect(report.candidates[0]?.memory_id).toBeUndefined();
});

it('publishes an independently sourced risk only with trusted admission', async () => {
  const directory = await root();
  let ref = { source_type: 'document_chunk', document_id: '', chunk_id: '' };
  let calls = 0;
  const runtime = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: true, approveStates: ({ proposal }) => {
    if (!('status_suggestions' in proposal) || !proposal.status_suggestions) return { independent_risk_approved: true };
    const approved = proposal.status_suggestions;
    return { independent_risk_approved: true,
      ...(approved.verification_status ? { verification_status: approved.verification_status } : {}),
      ...(approved.risk_status ? { risk_status: riskStatusSchema.parse(approved.risk_status) } : {}),
      ...(approved.tracking_status ? { tracking_status: trackingStatusSchema.parse(approved.tracking_status) } : {}),
      ...(approved.status_as_of ? { status_as_of: approved.status_as_of } : {}),
    };
  }, chatProvider: { model: 'controlled', async complete(request) {
    if (++calls === 1) {
      const match = /document_id: ([A-Za-z0-9_-]+), chunk_id: ([A-Za-z0-9_-]+)/.exec(request.messages.at(-1)?.content ?? '');
      if (!match) throw new Error('Expected verified chunk');
      ref = { source_type: 'document_chunk', document_id: match[1]!, chunk_id: match[2]! };
      return JSON.stringify({ company_profile: null, financial_characteristics: null, major_event: null, tracking_issue: [{ topic_key: 'regulatory_attention', title: '监管事项', body_markdown: '收到监管问询[S1]。', source_refs: [ref], time_info: null, tracking_kind: 'independent_risk', tracking_status: null }], review_record: null });
    }
    return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '独立风险', evidence_refs: [ref], proposed_patch: null, suggested_related_memory_ids: [] });
  } } });
  running.push(runtime);
  const bytes = Buffer.from('【synthetic】收到监管问询。');
  const report = await runtime.ingestDocument({ request_id: 'req_risk_approved', source_operation_id: 'op_risk_approved', subject, file: { filename: 'risk-approved.md', content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'inquiry_letter', published_at: null, report_period: null } });
  expect(report.candidates[0]?.memory_id).toBeTruthy();
  expect(await runtime.inspectMemory({ request_id: 'req_risk_read', subject, memory_id: report.candidates[0]!.memory_id! })).toMatchObject({ status: 'OK', data: { snapshot: { metadata: { memory_type: 'risk' } } } });
});

it('updates a trusted business subject across reporting periods through real comparison', async () => {
  const directory = await root();
  const refs: Array<{ source_type: 'document_chunk'; document_id: string; chunk_id: string }> = [];
  let calls = 0;
  let oldId = '';
  const runtime = await AgentRuntime.open({
    root: directory, auth, allowModelOutbound: true, resolveSubjectKey: candidate => candidate.body.includes('另一主体') ? 'entity_other' : 'entity_revenue',
    chatProvider: { model: 'controlled', async complete(request) {
      const prompt = request.messages.at(-1)?.content ?? '';
      if (++calls % 2 === 1) {
        const match = /document_id: ([A-Za-z0-9_-]+), chunk_id: ([A-Za-z0-9_-]+)/.exec(prompt);
        if (!match) throw new Error('Expected verified chunk');
        const ref = { source_type: 'document_chunk' as const, document_id: match[1]!, chunk_id: match[2]! };
        refs.push(ref);
        const body = calls === 1 ? '2025年营收20亿元' : calls === 3 ? '2026年营收24亿元' : '另一主体营收30亿元';
        return JSON.stringify({ company_profile: null, financial_characteristics: [{ topic_key: 'revenue_performance', title: '营业收入', body_markdown: `${body}[S1]。`, source_refs: [ref], time_info: null }], major_event: null, tracking_issue: null, review_record: null });
      }
      if (calls === 2) return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '首期收入', evidence_refs: [refs[0]], proposed_patch: null, suggested_related_memory_ids: [] });
      expect(prompt).toContain(oldId);
      if (calls === 6) return JSON.stringify({ decision_status: 'decided', action: 'UPDATE', subtype: 'evolve', target_memory_id: oldId, reason: '错误主体', evidence_refs: [refs[2]], proposed_patch: { title: null, body_markdown: '2025年营收20亿元[S1]。\n\n2026年营收24亿元[S2]。\n\n另一主体营收30亿元[S3]。', time_info: null, tracking_status_proposal: null, risk_status_proposal: null, verification_status_proposal: null }, suggested_related_memory_ids: [] });
      return JSON.stringify({ decision_status: 'decided', action: 'UPDATE', subtype: 'evolve', target_memory_id: oldId, reason: '新报告期', evidence_refs: [refs[1]], proposed_patch: { title: null, body_markdown: '2025年营收20亿元[S1]。\n\n2026年营收24亿元[S2]。', time_info: null, tracking_status_proposal: null, risk_status_proposal: null, verification_status_proposal: null }, suggested_related_memory_ids: [] });
    } },
    embeddingProvider: { descriptor: { model: 'Qwen/Qwen3-Embedding-0.6B', revision: 'controlled', runtime: 'test', dimensions: 2, document_recipe: 'qwen3-document-plain-v1', query_recipe: 'qwen3-query-instruct-v1' }, async embed(texts: readonly string[]) { return texts.map(() => [1, 0]); } },
  });
  running.push(runtime);
  const ingest = (period: string, text: string) => {
    const bytes = Buffer.from(`【synthetic】${text}`);
    return runtime.ingestDocument({ request_id: `req_${period}`, source_operation_id: `op_${period}`, subject, file: { filename: `${period}.md`, content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'annual_report', published_at: null, report_period: period } });
  };
  const first = await ingest('2025', '2025年营收20亿元。');
  oldId = first.candidates[0]?.memory_id ?? '';
  expect(oldId).toBeTruthy();
  const second = await ingest('2026', '2026年营收24亿元。');
  expect(second.candidates[0]).toMatchObject({ status: 'committed', action: 'UPDATE', subtype: 'evolve', memory_id: oldId, version: 2 });
  expect(await runtime.inspectMemory({ request_id: 'req_updated', subject, memory_id: oldId })).toMatchObject({ status: 'OK', data: { snapshot: { version: 2, body: expect.stringContaining('2026年营收24亿元[S2]') } } });
  const wrong = await ingest('2027', '另一主体营收30亿元。');
  expect(wrong.candidates[0]).toMatchObject({ status: 'review_required' });
  expect(wrong.candidates[0]?.memory_id).toBeUndefined();
  expect(await runtime.inspectMemory({ request_id: 'req_after_wrong_subject', subject, memory_id: oldId })).toMatchObject({ status: 'OK', data: { snapshot: { version: 2 } } });
});

it('does not call the Update model when an explicit old target is missing', async () => {
  const directory = await root();
  let calls = 0;
  const runtime = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: true, resolveTargetMemoryIds: () => ['missing_target'], chatProvider: { model: 'controlled', async complete(request) {
    calls++;
    const match = /document_id: ([A-Za-z0-9_-]+), chunk_id: ([A-Za-z0-9_-]+)/.exec(request.messages.at(-1)?.content ?? '');
    if (!match) throw new Error('Update model must not be called');
    return JSON.stringify({ company_profile: [{ topic_key: 'main_business', title: '主营业务', body_markdown: '主营压铸件[S1]。', source_refs: [{ source_type: 'document_chunk', document_id: match[1], chunk_id: match[2] }], time_info: null }], financial_characteristics: null, major_event: null, tracking_issue: null, review_record: null });
  } }, embeddingProvider: { descriptor: { model: 'Qwen/Qwen3-Embedding-0.6B', revision: 'controlled', runtime: 'test', dimensions: 2, document_recipe: 'qwen3-document-plain-v1', query_recipe: 'qwen3-query-instruct-v1' }, async embed(texts: readonly string[]) { return texts.map(() => [1, 0]); } } });
  running.push(runtime);
  const bytes = Buffer.from('【synthetic】主营压铸件');
  const report = await runtime.ingestDocument({ request_id: 'req_missing', source_operation_id: 'op_missing', subject, file: { filename: 'missing.md', content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'basic_info', published_at: null, report_period: null } });
  expect(report.candidates[0]).toMatchObject({ status: 'review_required', failure: { status: 'PARTIAL' } });
  expect(report.candidates[0]?.operation_id).toBeUndefined();
  expect(calls).toBe(1);
});

it('does not extract an unparsed PDF with no usable chunks', async () => {
  const directory = await root();
  let calls = 0;
  const runtime = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: true, chatProvider: { model: 'controlled', async complete() { calls++; throw new Error('Unparsed document reached model'); } } });
  running.push(runtime);
  const bytes = Buffer.from('%PDF-1.7 placeholder');
  const report = await runtime.ingestDocument({ request_id: 'req_pdf', source_operation_id: 'op_pdf', subject, file: { filename: 'pending.pdf', content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'annual_report', published_at: null, report_period: null } });
  expect(report.status).toBe('partial');
  expect(report.source_result).toMatchObject({ status: 'PARTIAL', data: { parse_status: 'pending', chunk_ids: [] } });
  expect(report.candidates).toHaveLength(0);
  expect(calls).toBe(0);
});

it('rejects another company source before invoking the extraction model', async () => {
  const directory = await root();
  const db = openStorageDatabase(join(directory, 'memory.db'));
  db.exec("INSERT INTO companies VALUES('cmp_other','另一虚构企业','[]','2026','2026')");
  const storage = await SourceStorage.open(directory, db);
  const bytes = Buffer.from('【synthetic】主营压铸件');
  const source = await storage.ingestDocument({ request_id: 'req_setup', subject, auth, operation_id: 'op_setup', file: { filename: 'private.md', content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'basic_info', published_at: null, report_period: null } });
  if (source.status !== 'OK') throw new Error(JSON.stringify(source));
  const ref = { type: 'document_chunk' as const, document_id: source.data.document_id, chunk_id: source.data.chunk_ids[0]! };
  storage.close();
  let calls = 0;
  const otherSubject = { type: 'company' as const, id: 'cmp_other' };
  const otherAuth = { ...auth, authorized_company_ids: ['cmp_other'] };
  const runtime = await AgentRuntime.open({ root: directory, auth: otherAuth, allowModelOutbound: true, chatProvider: { model: 'controlled', async complete() { calls++; return '{}'; } } });
  running.push(runtime);
  const report = await runtime.processExistingSources({ request_id: 'req_cross_source', source_operation_id: 'op_cross_source', subject: otherSubject, source_refs: [ref] });
  expect(report.failure?.status).toBe('FORBIDDEN');
  expect(report.candidates).toHaveLength(0);
  expect(calls).toBe(0);
});

it('reretrieves and reproposes after a confirmed version conflict', async () => {
  const directory = await root();
  let ref = { source_type: 'document_chunk', document_id: '', chunk_id: '' };
  let memoryId = '';
  let updateCalls = 0;
  const runtime = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: true,
    chatProvider: { model: 'controlled', async complete(request) {
      const prompt = request.messages.at(-1)?.content ?? '';
      if (prompt.includes('【来源清单（')) {
        const match = /document_id: ([A-Za-z0-9_-]+), chunk_id: ([A-Za-z0-9_-]+)/.exec(prompt);
        if (!match) throw new Error('Expected verified source');
        ref = { source_type: 'document_chunk', document_id: match[1]!, chunk_id: match[2]! };
        return JSON.stringify({ company_profile: [{ topic_key: 'main_business', title: '主营业务', body_markdown: '主营压铸件[S1]。', source_refs: [ref], time_info: null }], financial_characteristics: null, major_event: null, tracking_issue: null, review_record: null });
      }
      const call = ++updateCalls;
      if (call === 1) return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '首版业务', evidence_refs: [ref], proposed_patch: null, suggested_related_memory_ids: [] });
      return JSON.stringify({ decision_status: 'decided', action: 'UPDATE', subtype: 'refine', target_memory_id: memoryId, reason: '完善主题标题', evidence_refs: [ref], proposed_patch: { title: '业务结构', body_markdown: '主营压铸件[S1]。', time_info: null, tracking_status_proposal: null, risk_status_proposal: null, verification_status_proposal: null }, suggested_related_memory_ids: [] });
    } }, embeddingProvider: { descriptor: { model: 'Qwen/Qwen3-Embedding-0.6B', revision: 'controlled', runtime: 'test', dimensions: 2, document_recipe: 'qwen3-document-plain-v1', query_recipe: 'qwen3-query-instruct-v1' }, async embed(texts: readonly string[]) { return texts.map(() => [1, 0]); } },
  });
  running.push(runtime);
  const bytes = Buffer.from('【synthetic】主营压铸件');
  const initial = await runtime.ingestDocument({ request_id: 'req_conflict_initial', source_operation_id: 'op_conflict_initial', subject, file: { filename: 'conflict.md', content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'basic_info', published_at: null, report_period: null } });
  memoryId = initial.candidates[0]?.memory_id ?? '';
  expect(memoryId).toBeTruthy();
  const injected = vi.spyOn(SourceStorage.prototype, 'commitMemory').mockImplementationOnce(async input => ({ request_id: input.request_id, status: 'ERROR', error: { code: 'VERSION_CONFLICT', message: 'controlled confirmed conflict', retryable: false } }));
  let retried;
  try { retried = await runtime.processExistingSources({ request_id: 'req_conflict_first', source_operation_id: 'op_conflict_first', subject, source_refs: initial.source_refs }); }
  finally { injected.mockRestore(); }
  expect(retried.candidates[0]?.status).toBe('committed');
  expect(retried.candidates[0]?.conflict_retried).toBe(true);
  expect(retried.candidates[0]?.operation_id).not.toBe(initial.candidates[0]?.operation_id);
  expect(updateCalls).toBe(3);
  expect(await runtime.inspectMemory({ request_id: 'req_conflict_read', subject, memory_id: memoryId })).toMatchObject({ status: 'OK', data: { snapshot: { version: 2 } } });
}, 15_000);

it('keeps the exact commit payload after an uncertain publication and resumes it after restart', async () => {
  const directory = await root();
  let ref = { source_type: 'document_chunk', document_id: '', chunk_id: '' };
  let calls = 0;
  const runtime = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: true, chatProvider: { model: 'controlled', async complete(request) {
    if (++calls === 1) {
      const match = /document_id: ([A-Za-z0-9_-]+), chunk_id: ([A-Za-z0-9_-]+)/.exec(request.messages.at(-1)?.content ?? '');
      if (!match) throw new Error('Expected verified source');
      ref = { source_type: 'document_chunk', document_id: match[1]!, chunk_id: match[2]! };
      return JSON.stringify({ company_profile: [{ topic_key: 'main_business', title: '主营业务', body_markdown: '主营压铸件[S1]。', source_refs: [ref], time_info: null }], financial_characteristics: null, major_event: null, tracking_issue: null, review_record: null });
    }
    return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '独立业务', evidence_refs: [ref], proposed_patch: null, suggested_related_memory_ids: [] });
  } } });
  running.push(runtime);
  const original = files.materializeMemorySync;
  const fault = vi.spyOn(files, 'materializeMemorySync').mockImplementationOnce((target, bytes) => { original(target, bytes); throw new Error('simulated crash after final rename'); });
  let report;
  try {
    const bytes = Buffer.from('【synthetic】主营压铸件');
    report = await runtime.ingestDocument({ request_id: 'req_uncertain', source_operation_id: 'op_uncertain', subject, file: { filename: 'uncertain.md', content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'basic_info', published_at: null, report_period: null } });
  } finally { fault.mockRestore(); }
  const pending = report.candidates[0]?.pending_commit;
  expect(report.candidates[0]).toMatchObject({ status: 'retry_required', failure: { status: 'ERROR' } });
  expect(pending?.operation_id).toBe(report.candidates[0]?.operation_id);
  expect(calls).toBe(2);
  const savedPending = structuredClone(pending!);
  pending!.auth.authorized_company_ids.push('cmp_other');
  pending!.auth.capabilities.push('rebuild_indexes');
  pending!.auth.principal_id = 'intruder';
  expect((await runtime.rebuildIndexes({ request_id: 'req_pending_mutation', subject, scope: 'fts' })).status).toBe('FORBIDDEN');
  runtime.close();
  let forbiddenChatCalls = 0;
  let forbiddenEmbeddingCalls = 0;
  const restarted = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: false,
    chatProvider: { model: 'must-not-call', async complete() { forbiddenChatCalls++; throw new Error('outbound denied'); } },
    embeddingProvider: { descriptor: { model: 'Qwen/Qwen3-Embedding-0.6B', revision: 'controlled', runtime: 'test', dimensions: 2, document_recipe: 'qwen3-document-plain-v1', query_recipe: 'qwen3-query-instruct-v1' }, async embed(texts: readonly string[]) { forbiddenEmbeddingCalls += texts.length; return texts.map(() => [1, 0]); } },
  });
  running.push(restarted);
  const resumed = await restarted.retryCommit(savedPending);
  expect(resumed).toMatchObject({ status: 'PARTIAL', data: { outcome: 'replayed', version: 1, recovery: 'indexes_pending' } });
  if (resumed.status !== 'PARTIAL' || resumed.data.outcome === 'skipped') throw new Error('Expected published Memory');
  expect((await restarted.inspectMemory({ request_id: 'req_uncertain_read', subject, memory_id: resumed.data.memory_id })).status).toBe('OK');
  expect(calls).toBe(2);
  expect(forbiddenChatCalls).toBe(0);
  expect(forbiddenEmbeddingCalls).toBe(0);
  restarted.close();
  let permittedEmbeddingCalls = 0;
  const permitted = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: true, chatProvider: null,
    embeddingProvider: { descriptor: { model: 'Qwen/Qwen3-Embedding-0.6B', revision: 'controlled', runtime: 'test', dimensions: 2, document_recipe: 'qwen3-document-plain-v1', query_recipe: 'qwen3-query-instruct-v1' }, async embed(texts: readonly string[]) { permittedEmbeddingCalls += texts.length; return texts.map(() => [1, 0]); } },
  });
  running.push(permitted);
  expect(await permitted.retryCommit(savedPending)).toMatchObject({ status: 'OK', data: { outcome: 'replayed', memory_id: resumed.data.memory_id, version: 1, recovery: 'none' } });
  expect(permittedEmbeddingCalls).toBeGreaterThan(0);
  const db = openStorageDatabase(join(directory, 'memory.db'));
  expect((db.prepare('SELECT count(*) AS n FROM memory_events').get() as { n: number }).n).toBe(1);
  db.close();
});
