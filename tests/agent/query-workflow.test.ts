import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { AgentRuntime } from '../../src/agent/runtime.js';
import { openStorageDatabase } from '../../src/storage/database.js';
import { temporaryDirectory } from '../storage/temp-dir.js';

const subject = { type: 'company' as const, id: 'cmp_query' };
const auth = { principal_id: 'researcher', actor_type: 'human' as const, authorized_company_ids: ['cmp_query'], capabilities: ['read' as const, 'write' as const] };
const embeddingProvider = { descriptor: { model: 'Qwen/Qwen3-Embedding-0.6B' as const, revision: 'controlled', runtime: 'test', dimensions: 2, document_recipe: 'qwen3-document-plain-v1' as const, query_recipe: 'qwen3-query-instruct-v1' as const }, async embed(texts: readonly string[]) { return texts.map(() => [1, 0]); } };
const running: AgentRuntime[] = [];
afterEach(() => { for (const runtime of running.splice(0)) runtime.close(); });

async function root() {
  const directory = await temporaryDirectory('agent-query-');
  const db = openStorageDatabase(join(directory, 'memory.db'));
  db.exec("INSERT INTO companies VALUES('cmp_query','虚构企业','[]','2026','2026')");
  db.close();
  return directory;
}

it('answers through real Read Retrieval with a source citation bound to Memory version', async () => {
  const directory = await root();
  let answerPrompt = '';
  let answerCalls = 0;
  const runtime = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: true, embeddingProvider, chatProvider: { model: 'controlled', async complete(request) {
    const prompt = request.messages.at(-1)?.content ?? '';
    const match = /document_id: ([A-Za-z0-9_-]+), chunk_id: ([A-Za-z0-9_-]+)/.exec(prompt);
    if (prompt.includes('【来源清单（')) {
      if (!match) throw new Error('Expected source');
      return JSON.stringify({ company_profile: [{ topic_key: 'main_business', title: '主营业务', body_markdown: '主营压铸件[S1]。', source_refs: [{ source_type: 'document_chunk', document_id: match[1], chunk_id: match[2] }], time_info: null }], financial_characteristics: null, major_event: null, tracking_issue: null, review_record: null });
    }
    if (prompt.includes('候选记忆')) {
      if (!match) throw new Error('Expected source');
      return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '首次记录', evidence_refs: [{ source_type: 'document_chunk', document_id: match[1], chunk_id: match[2] }], proposed_patch: null, suggested_related_memory_ids: [] });
    }
    answerCalls++;
    answerPrompt = prompt;
    if (prompt.includes('问题：伪造引用')) return '不可信结论[C99]。';
    return '该企业主营压铸件[C1]。';
  } } });
  running.push(runtime);
  const bytes = Buffer.from('【synthetic】主营压铸件。');
  const saved = await runtime.ingestDocument({ request_id: 'req_seed_query', source_operation_id: 'op_seed_query', subject, file: { filename: 'query.md', content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'basic_info', published_at: null, report_period: null } });
  expect(saved.candidates[0]?.status).toBe('committed');
  const result = await runtime.ask({ request_id: 'req_ask', subject, query_text: '主营业务是什么', explicit_conditions: { topic_keys: ['main_business'] }, as_of: null, read_scope: 'focused' });
  expect(result).toMatchObject({ status: 'OK' });
  expect(result.answer).toBe('该企业主营压铸件[C1]。');
  expect(result.observability).toMatchObject({ principal_id: 'researcher', actor_type: 'human', model: 'controlled', token_usage: null });
  expect(result.citations).toMatchObject([{ citation_id: 'C1', memory_id: saved.candidates[0]?.memory_id, version: 1, source_ref: saved.source_refs[0] }]);
  expect(answerPrompt).toContain('主营压铸件[C1]');
  const query = { request_id: 'req_query_guard', subject, explicit_conditions: { topic_keys: ['main_business'] }, as_of: null, read_scope: 'focused' as const };
  expect((await runtime.ask({ ...query, query_text: '伪造引用' })).error?.code).toBe('SOURCE_UNAVAILABLE');
  expect((await runtime.ask({ ...query, query_text: '主营业务是什么', max_context_chars: 1 })).status).toBe('PARTIAL');
  expect((await runtime.ask({ ...query, query_text: '主营业务是什么', max_context_tokens: 1 })).status).toBe('PARTIAL');
  expect((await runtime.ask({ ...query, subject: { type: 'company', id: 'cmp_other' }, query_text: '主营业务是什么' })).status).toBe('FORBIDDEN');
  expect((await runtime.ask({ ...query, explicit_conditions: {}, query_text: '主营业务是什么', as_of: '2020-01-01T00:00:00.000Z', read_scope: 'history' })).status).toBe('NO_MATCH');
  expect(answerCalls).toBe(2);
  const before = openStorageDatabase(join(directory, 'memory.db'));
  const eventCount = before.prepare('SELECT COUNT(*) AS n FROM memory_events').get()?.n;
  before.close();
  const sessionRequest = { ...query, request_id: 'req_session', query_text: '主营业务是什么', source_operation_id: 'op_session', session_id: 'session_research', user_message_id: 'msg_user', assistant_message_id: 'msg_assistant', occurred_at: '2026-01-01T00:00:00.000Z' };
  const session = await runtime.researchSession(sessionRequest);
  expect(session.context_status).toBe('saved');
  expect(session.context_result?.status).toBe('OK');
  expect(session.memory_report).toBeUndefined();
  expect((await runtime.researchSession(sessionRequest)).context_result).toMatchObject({ status: 'OK', data: { reused: true } });
  const after = openStorageDatabase(join(directory, 'memory.db'));
  expect(after.prepare('SELECT COUNT(*) AS n FROM memory_events').get()?.n).toBe(eventCount);
  after.close();
  runtime.close();
  let readOnlyCalls = 0;
  const readOnly = await AgentRuntime.open({ root: directory, auth: { ...auth, capabilities: ['read'] }, allowModelOutbound: true, embeddingProvider, chatProvider: { model: 'controlled', async complete() { readOnlyCalls++; return '主营压铸件[C1]。'; } } });
  running.push(readOnly);
  expect((await readOnly.researchSession({ ...query, request_id: 'req_read_only', query_text: '主营业务是什么', source_operation_id: 'op_read_only', session_id: 'session_read_only', user_message_id: 'msg_ro_user', assistant_message_id: 'msg_ro_assistant', occurred_at: '2026-01-01T00:00:00.000Z' })).context_status).toBe('not_authorized');
  const beforeIncomplete = readOnlyCalls;
  const damaged = openStorageDatabase(join(directory, 'memory.db'));
  damaged.exec('DELETE FROM memory_fts');
  damaged.close();
  expect(['PARTIAL', 'ERROR']).toContain((await readOnly.ask({ ...query, request_id: 'req_incomplete', query_text: '主营业务是什么' })).status);
  expect(readOnlyCalls).toBe(beforeIncomplete);
});

it('keeps each Memory local S1 marker in a distinct request citation namespace', async () => {
  const directory = await root();
  const runtime = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: true, embeddingProvider, chatProvider: { model: 'controlled', async complete(request) {
    const prompt = request.messages.at(-1)?.content ?? '';
    const match = /document_id: ([A-Za-z0-9_-]+), chunk_id: ([A-Za-z0-9_-]+)/.exec(prompt);
    if (prompt.includes('【来源清单（')) {
      if (!match) throw new Error('Expected source');
      const financial = prompt.includes('营收20亿元');
      const ref = { source_type: 'document_chunk', document_id: match[1], chunk_id: match[2] };
      return JSON.stringify({ company_profile: financial ? null : [{ topic_key: 'main_business', title: '主营业务', body_markdown: '主营压铸件[S1]。', source_refs: [ref], time_info: null }], financial_characteristics: financial ? [{ topic_key: 'revenue_performance', title: '营业收入', body_markdown: '营收20亿元[S1]。', source_refs: [ref], time_info: null }] : null, major_event: null, tracking_issue: null, review_record: null });
    }
    if (prompt.includes('候选记忆')) {
      if (!match) throw new Error('Expected source');
      return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '不同主题', evidence_refs: [{ source_type: 'document_chunk', document_id: match[1], chunk_id: match[2] }], proposed_patch: null, suggested_related_memory_ids: [] });
    }
    const businessCitation = /主营压铸件\[(C\d+)\]/.exec(prompt)?.[1];
    const revenueCitation = /营收20亿元\[(C\d+)\]/.exec(prompt)?.[1];
    expect(businessCitation).toBeTruthy();
    expect(revenueCitation).toBeTruthy();
    expect(businessCitation).not.toBe(revenueCitation);
    return `主营压铸件[${businessCitation}]，营业收入为20亿元[${revenueCitation}]。`;
  } } });
  running.push(runtime);
  for (const [request_id, text] of [['seed_business', '主营压铸件。'], ['seed_revenue', '营收20亿元。']] as const) {
    const bytes = Buffer.from(`【synthetic】${text}`);
    const result = await runtime.ingestDocument({ request_id, source_operation_id: `op_${request_id}`, subject, file: { filename: `${request_id}.md`, content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'basic_info', published_at: null, report_period: null } });
    expect(result.candidates[0]?.status).toBe('committed');
  }
  const result = await runtime.ask({ request_id: 'req_two_memory', subject, query_text: '列出全部记忆', explicit_conditions: { memory_categories: ['company_profile', 'financial_characteristics'] }, as_of: null, read_scope: 'focused' });
  expect(result).toMatchObject({ status: 'OK' });
  expect(result.citations.map(item => item.citation_id)).toEqual(['C1', 'C2']);
  expect(new Set(result.citations.map(item => item.memory_id)).size).toBe(2);
  expect(new Set(result.citations.map(item => JSON.stringify(item.source_ref))).size).toBe(2);
});

it('answers an as_of question from the published historical Memory version and its old source', async () => {
  const directory = await root();
  const refs: Array<{ source_type: 'document_chunk'; document_id: string; chunk_id: string }> = [];
  let memoryId = '';
  const runtime = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: true, embeddingProvider, chatProvider: { model: 'controlled', async complete(request) {
    const prompt = request.messages.at(-1)?.content ?? '';
    if (prompt.includes('【来源清单（')) {
      const match = /document_id: ([A-Za-z0-9_-]+), chunk_id: ([A-Za-z0-9_-]+)/.exec(prompt);
      if (!match) throw new Error('Expected source');
      const ref = { source_type: 'document_chunk' as const, document_id: match[1]!, chunk_id: match[2]! };
      refs.push(ref);
      const body = refs.length === 1 ? '2025年营收20亿元' : '2026年营收24亿元';
      return JSON.stringify({ company_profile: null, financial_characteristics: [{ topic_key: 'revenue_performance', title: '营业收入', body_markdown: `${body}[S1]。`, source_refs: [ref], time_info: null }], major_event: null, tracking_issue: null, review_record: null });
    }
    if (prompt.includes('候选记忆')) {
      if (refs.length === 1) return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '首期收入', evidence_refs: [refs[0]], proposed_patch: null, suggested_related_memory_ids: [] });
      return JSON.stringify({ decision_status: 'decided', action: 'UPDATE', subtype: 'evolve', target_memory_id: memoryId, reason: '新报告期', evidence_refs: [refs[1]], proposed_patch: { title: null, body_markdown: '2025年营收20亿元[S1]。\n\n2026年营收24亿元[S2]。', time_info: null, tracking_status_proposal: null, risk_status_proposal: null, verification_status_proposal: null }, suggested_related_memory_ids: [] });
    }
    expect(prompt).toContain(`Memory ${memoryId}@1`);
    expect(prompt).toContain('2025年营收20亿元[C1]');
    expect(prompt).not.toContain('2026年营收24亿元');
    return '截至该时间，报告记载营收20亿元[C1]。';
  } } });
  running.push(runtime);
  const ingest = (period: string, body: string) => {
    const bytes = Buffer.from(`【synthetic】${body}`);
    return runtime.ingestDocument({ request_id: `req_hist_${period}`, source_operation_id: `op_hist_${period}`, subject, file: { filename: `${period}.md`, content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'annual_report', published_at: null, report_period: period } });
  };
  const first = await ingest('2025', '2025年营收20亿元。');
  memoryId = first.candidates[0]?.memory_id ?? '';
  expect(memoryId).toBeTruthy();
  const firstSnapshot = await runtime.inspectMemory({ request_id: 'req_hist_first', subject, memory_id: memoryId });
  if (firstSnapshot.status !== 'OK') throw new Error('Missing first Memory');
  const second = await ingest('2026', '2026年营收24亿元。');
  expect(second.candidates[0]).toMatchObject({ status: 'committed', action: 'UPDATE', version: 2 });
  const openEnded = await runtime.ask({ request_id: 'req_hist_open', subject, query_text: '营业收入', explicit_conditions: {}, as_of: firstSnapshot.data.snapshot.changed_at, read_scope: 'history' });
  expect(openEnded.status).toBe('PARTIAL');
  const answer = await runtime.ask({ request_id: 'req_hist_ask', subject, query_text: '营业收入', explicit_conditions: { memory_ids: [memoryId] }, as_of: firstSnapshot.data.snapshot.changed_at, read_scope: 'history' });
  expect(answer).toMatchObject({ status: 'OK', answer_kind: 'long_term_memory' });
  expect(answer.citations).toMatchObject([{ memory_id: memoryId, version: 1, source_ref: { document_id: refs[0]?.document_id } }]);
});
