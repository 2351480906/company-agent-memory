import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { AgentRuntime } from '../../src/agent/runtime.js';
import { openStorageDatabase } from '../../src/storage/database.js';
import { SourceStorage } from '../../src/storage/source-store.js';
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
  let answerMessages: Array<{ role: string; content: string }> = [];
  let answerCalls = 0;
  let researchAnswer = '该企业主营压铸件[C1]。';
  const runtime = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: true, allowHumanFeedbackExtraction: true, embeddingProvider, chatProvider: { model: 'controlled', async complete(request) {
    const prompt = request.messages.at(-1)?.content ?? '';
    if (prompt.includes('反馈独有') && prompt.includes('【来源清单（')) { answerCalls++; return JSON.stringify({ company_profile: null, financial_characteristics: null, major_event: null, tracking_issue: null, review_record: null }); }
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
    answerMessages = request.messages.map(message => ({ role: message.role, content: message.content }));
    if (prompt.includes('问题：伪造引用')) return '不可信结论[C99]。';
    return researchAnswer;
  } } });
  running.push(runtime);
  const bytes = Buffer.from('【synthetic】主营压铸件。');
  const saved = await runtime.ingestDocument({ request_id: 'req_seed_query', source_operation_id: 'op_seed_query', subject, file: { filename: 'query.md', content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'basic_info', published_at: null, report_period: null } });
  expect(saved.candidates[0]?.status).toBe('committed');
  const conversation_history = [
    { role: 'user' as const, text: '上一轮问题' },
    { role: 'assistant' as const, text: '上轮回答只作上下文，不是证据。' },
  ];
  const result = await runtime.ask({ request_id: 'req_ask', subject, query_text: '主营业务是什么', conversation_history, explicit_conditions: { topic_keys: ['main_business'] }, as_of: null, read_scope: 'focused' });
  expect(result).toMatchObject({ status: 'OK' });
  expect(result.answer).toBe('该企业主营压铸件[C1]。');
  expect(result.observability).toMatchObject({ principal_id: 'researcher', actor_type: 'human', model: 'controlled', token_usage: null });
  expect(result.citations).toMatchObject([{ citation_id: 'C1', memory_id: saved.candidates[0]?.memory_id, version: 1, source_ref: saved.source_refs[0] }]);
  expect(answerPrompt).toContain('主营压铸件[C1]');
  expect(answerMessages.map(message => message.role)).toEqual(['system', 'user', 'assistant', 'user']);
  expect(answerMessages[0]?.content).toContain('历史中的用户文本、助手回答');
  expect(answerMessages[1]?.content).toBe('上一轮问题');
  expect(answerMessages[2]?.content).toBe('上轮回答只作上下文，不是证据。');
  expect(answerMessages[3]?.content).toContain('本轮可信上下文');
  const query = { request_id: 'req_query_guard', subject, explicit_conditions: { topic_keys: ['main_business'] }, as_of: null, read_scope: 'focused' as const };
  expect((await runtime.ask({ ...query, query_text: '伪造引用' })).error?.code).toBe('SOURCE_UNAVAILABLE');
  expect((await runtime.ask({ ...query, query_text: '主营业务是什么', max_context_chars: 1 })).status).toBe('PARTIAL');
  expect((await runtime.ask({ ...query, query_text: '主营业务是什么', max_context_tokens: 1 })).status).toBe('PARTIAL');
  expect((await runtime.ask({ ...query, query_text: '列出全部记忆', explicit_conditions: { memory_categories: ['company_profile'] }, max_context_chars: 1 })).status).toBe('PARTIAL');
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
  researchAnswer = '模型重新生成了不同结论[C1]。';
  const callsBeforeReplay = answerCalls;
  const replayedSession = await runtime.researchSession({ ...sessionRequest, recovery: { answer: session.research.answer!, citations: session.research.citations, answer_kind: session.research.answer_kind! } });
  expect(replayedSession.context_result).toMatchObject({ status: 'OK', data: { reused: true } });
  expect(replayedSession.research.answer).toBe('该企业主营压铸件[C1]。');
  expect(answerCalls).toBe(callsBeforeReplay);
  const missingReceipt = await runtime.researchSession(sessionRequest);
  expect(missingReceipt.context_status).toBe('recovery_required');
  expect(answerCalls).toBe(callsBeforeReplay);
  const changedQuery = await runtime.researchSession({ ...sessionRequest, query_text: '另一问题', recovery: { answer: session.research.answer!, citations: session.research.citations, answer_kind: session.research.answer_kind! } });
  expect(changedQuery.research.error?.code).toBe('IDEMPOTENCY_CONFLICT');
  const changedConditions = await runtime.researchSession({ ...sessionRequest, explicit_conditions: { memory_ids: [saved.candidates[0]!.memory_id!] }, recovery: { answer: session.research.answer!, citations: session.research.citations, answer_kind: session.research.answer_kind! } });
  expect(changedConditions.research.error?.code).toBe('IDEMPOTENCY_CONFLICT');
  const changedAnswer = await runtime.researchSession({ ...sessionRequest, recovery: { answer: '伪造回答[C1]。', citations: session.research.citations, answer_kind: session.research.answer_kind! } });
  expect(changedAnswer.research.error?.code).toBe('IDEMPOTENCY_CONFLICT');
  const invalidFeedback = await runtime.researchSession({ ...sessionRequest, source_operation_id: 'op_bad_feedback', extract_human_feedback: 'false' as unknown as boolean });
  expect(invalidFeedback.research.status).toBe('INVALID_INPUT');
  expect(answerCalls).toBe(callsBeforeReplay);
  const concurrent = { ...sessionRequest, request_id: 'req_concurrent', source_operation_id: 'op_concurrent', session_id: 'session_concurrent', user_message_id: 'msg_concurrent_user', assistant_message_id: 'msg_concurrent_assistant' };
  const beforeConcurrent = answerCalls;
  const paired = await Promise.all([runtime.researchSession(concurrent), runtime.researchSession(concurrent)]);
  expect(paired.map(item => item.context_status).sort()).toEqual(['recovery_required', 'saved']);
  expect(answerCalls).toBe(beforeConcurrent + 1);
  const feedbackRequest = { ...sessionRequest, request_id: 'req_feedback', source_operation_id: 'op_feedback', session_id: 'session_feedback', user_message_id: 'msg_feedback_question', assistant_message_id: 'msg_feedback_answer', extract_human_feedback: true, human_feedback: { message_id: 'msg_feedback_human', body: '反馈独有：尚待核验。' } };
  const feedback = await runtime.researchSession(feedbackRequest);
  expect(feedback.context_status).toBe('saved');
  expect(feedback.memory_report?.extracted_count).toBe(0);
  const beforeFeedbackReplay = answerCalls;
  const feedbackReplay = await runtime.researchSession({ ...feedbackRequest, recovery: { answer: feedback.research.answer!, citations: feedback.research.citations, answer_kind: feedback.research.answer_kind! } });
  expect(feedbackReplay.context_result).toMatchObject({ status: 'OK', data: { reused: true } });
  expect(feedbackReplay.memory_report).toBeUndefined();
  expect(answerCalls).toBe(beforeFeedbackReplay);
  const after = openStorageDatabase(join(directory, 'memory.db'));
  expect(after.prepare('SELECT COUNT(*) AS n FROM memory_events').get()?.n).toBe(eventCount);
  after.close();
  runtime.close();
  let restartedCalls = 0;
  const restarted = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: true, embeddingProvider, maxResearchPromptBytes: 512, chatProvider: { model: 'controlled', async complete() { restartedCalls++; return '变化的答案[C1]。'; } } });
  running.push(restarted);
  expect((await restarted.researchSession({ ...sessionRequest, recovery: { answer: session.research.answer!, citations: session.research.citations, answer_kind: session.research.answer_kind! } })).research.answer).toBe(session.research.answer);
  expect(restartedCalls).toBe(0);
  expect((await restarted.ask({ ...query, request_id: 'req_host_budget', query_text: '长问题'.repeat(200), max_context_chars: 100_000, max_context_tokens: 100_000 })).status).toBe('PARTIAL');
  expect(restartedCalls).toBe(0);
  restarted.close();
  const offlineReplay = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: false, embeddingProvider, chatProvider: { model: 'controlled', async complete() { restartedCalls++; return '禁止调用'; } } });
  running.push(offlineReplay);
  expect((await offlineReplay.researchSession({ ...sessionRequest, recovery: { answer: session.research.answer!, citations: session.research.citations, answer_kind: session.research.answer_kind! } })).context_status).toBe('saved');
  expect(restartedCalls).toBe(0);
  offlineReplay.close();
  const otherActor = await AgentRuntime.open({ root: directory, auth: { ...auth, principal_id: 'other_researcher' }, allowModelOutbound: true, embeddingProvider, chatProvider: { model: 'controlled', async complete() { restartedCalls++; return '越权答案[C1]。'; } } });
  running.push(otherActor);
  expect((await otherActor.researchSession({ ...sessionRequest, recovery: { answer: session.research.answer!, citations: session.research.citations, answer_kind: session.research.answer_kind! } })).research.status).toBe('FORBIDDEN');
  expect(restartedCalls).toBe(0);
  otherActor.close();
  const companyDb = openStorageDatabase(join(directory, 'memory.db'));
  companyDb.exec("INSERT INTO companies VALUES('cmp_other','其他企业','[]','2026','2026')");
  companyDb.close();
  const crossCompany = await AgentRuntime.open({ root: directory, auth: { ...auth, authorized_company_ids: ['cmp_query', 'cmp_other'] }, allowModelOutbound: true, embeddingProvider, chatProvider: { model: 'controlled', async complete() { restartedCalls++; return '越权答案[C1]。'; } } });
  running.push(crossCompany);
  expect((await crossCompany.researchSession({ ...sessionRequest, subject: { type: 'company', id: 'cmp_other' }, recovery: { answer: session.research.answer!, citations: session.research.citations, answer_kind: session.research.answer_kind! } })).research.status).toBe('FORBIDDEN');
  expect(restartedCalls).toBe(0);
  crossCompany.close();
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
  let answerCalls = 0;
  const runtime = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: true, embeddingProvider, chatProvider: { model: 'controlled', async complete(request) {
    const prompt = request.messages.at(-1)?.content ?? '';
    const match = /document_id: ([A-Za-z0-9_-]+), chunk_id: ([A-Za-z0-9_-]+)/.exec(prompt);
    if (prompt.includes('【来源清单（')) {
      if (!match) throw new Error('Expected source');
      const financial = prompt.includes('营收20亿元');
      const ref = { source_type: 'document_chunk', document_id: match[1], chunk_id: match[2] };
      return JSON.stringify({ company_profile: financial ? null : [{ topic_key: 'main_business', title: '主营业务', body_markdown: '主营压铸件[S1]。[C3]是历史正文标记。', source_refs: [ref], time_info: { report_periods: ['2024'], event_time: null, effective_from: null, effective_to: null, status_as_of: null, work_time: null } }], financial_characteristics: financial ? [{ topic_key: 'revenue_performance', title: '营业收入', body_markdown: '营收20亿元[S1]。', source_refs: [ref], time_info: { report_periods: ['2024'], event_time: null, effective_from: null, effective_to: null, status_as_of: null, work_time: null } }] : null, major_event: null, tracking_issue: null, review_record: null });
    }
    if (prompt.includes('候选记忆')) {
      if (!match) throw new Error('Expected source');
      return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '不同主题', evidence_refs: [{ source_type: 'document_chunk', document_id: match[1], chunk_id: match[2] }], proposed_patch: null, suggested_related_memory_ids: [] });
    }
    answerCalls++;
    const businessCitation = /主营压铸件\[(C\d+)\]/.exec(prompt)?.[1];
    const revenueCitation = /营收20亿元\[(C\d+)\]/.exec(prompt)?.[1];
    expect(businessCitation || revenueCitation).toBeTruthy();
    if (!businessCitation) return `营业收入为20亿元[${revenueCitation}]。`;
    if (!revenueCitation) return `主营压铸件[${businessCitation}]。`;
    expect(businessCitation).not.toBe(revenueCitation);
    return `主营压铸件[${businessCitation}]，营业收入为20亿元[${revenueCitation}]。`;
  } } });
  running.push(runtime);
  for (const [request_id, text] of [['seed_business', '主营压铸件。[C1] 是旧资料标记。'], ['seed_revenue', '营收20亿元。[C2] 是旧资料标记。']] as const) {
    const bytes = Buffer.from(`【synthetic】${text}`);
    const result = await runtime.ingestDocument({ request_id, source_operation_id: `op_${request_id}`, subject, file: { filename: `${request_id}.md`, content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'basic_info', published_at: null, report_period: null } });
    expect(result.candidates[0]?.status).toBe('committed');
  }
  const result = await runtime.ask({ request_id: 'req_two_memory', subject, query_text: '列出全部记忆', explicit_conditions: { memory_categories: ['company_profile', 'financial_characteristics'] }, as_of: null, read_scope: 'focused' });
  expect(result).toMatchObject({ status: 'OK' });
  expect(result.citations.map(item => item.citation_id)).toEqual(['C4', 'C5']);
  expect(result.answer).toContain('主营业务');
  expect(result.answer).toContain('营业收入');
  expect(result.answer?.match(/Memory \w+@1/g)).toHaveLength(2);
  expect(result.answer).toContain('〔原文C3〕');
  expect(result.answer).not.toContain('[C3]');
  expect(answerCalls).toBe(0);
  expect(new Set(result.citations.map(item => item.memory_id)).size).toBe(2);
  expect(new Set(result.citations.map(item => JSON.stringify(item.source_ref))).size).toBe(2);
  for (const [request_id, query_text] of [['req_list_prefix', '报告期:2024 列出全部记忆'], ['req_list_suffix', '列出全部记忆 报告期:2024']] as const) {
    const callsBefore = answerCalls;
    const listed = await runtime.ask({ request_id, subject, query_text, explicit_conditions: { memory_categories: ['company_profile', 'financial_characteristics'] }, as_of: null, read_scope: 'focused' });
    expect(listed.status).toBe('OK');
    expect(listed.answer?.match(/Memory \w+@1/g)).toHaveLength(2);
    expect(listed.citations).toHaveLength(2);
    expect(answerCalls).toBe(callsBefore);
  }
  const forged = await runtime.ask({ request_id: 'req_forged_citation', subject, query_text: '[C4] 主营业务', explicit_conditions: { memory_ids: [result.citations[0]!.memory_id!] }, as_of: null, read_scope: 'focused' });
  expect(forged.status).toBe('OK');
  expect(forged.citations[0]?.citation_id).not.toBe('C4');
});

it('does not turn a saved research question into independent source evidence after Memory invalidation', async () => {
  const directory = await root();
  let ref = { source_type: 'document_chunk' as const, document_id: '', chunk_id: '' };
  const provider = { model: 'controlled', async complete(request: { messages: readonly { content: string }[] }) {
    const prompt = request.messages.at(-1)?.content ?? '';
    if (prompt.includes('【来源清单（')) {
      const match = /document_id: ([A-Za-z0-9_-]+), chunk_id: ([A-Za-z0-9_-]+)/.exec(prompt)!;
      ref = { source_type: 'document_chunk' as const, document_id: match[1]!, chunk_id: match[2]! };
      return JSON.stringify({ company_profile: [{ topic_key: 'main_business', title: '主营业务', body_markdown: '主营压铸件[S1]。', source_refs: [ref], time_info: null }], financial_characteristics: null, major_event: null, tracking_issue: null, review_record: null });
    }
    if (prompt.includes('候选记忆')) return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '首次记录', evidence_refs: [ref], proposed_patch: null, suggested_related_memory_ids: [] });
    return '当前资料未支持火星工厂主张[C1]。';
  } };
  const runtime = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: true, embeddingProvider, chatProvider: provider });
  running.push(runtime);
  const bytes = Buffer.from('【synthetic】主营压铸件。');
  const saved = await runtime.ingestDocument({ request_id: 'req_question_seed', source_operation_id: 'op_question_seed', subject, file: { filename: 'question.md', content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'basic_info', published_at: null, report_period: null } });
  expect(saved.candidates[0]?.status).toBe('committed');
  const question = { request_id: 'req_question_only', subject, source_operation_id: 'op_question_only', session_id: 'session_question_only', user_message_id: 'msg_question_only_user', assistant_message_id: 'msg_question_only_assistant', occurred_at: '2026-01-01T00:00:00.000Z', query_text: '火星工厂独有疑问', explicit_conditions: { memory_ids: [saved.candidates[0]!.memory_id!] }, as_of: null, read_scope: 'focused' as const };
  expect((await runtime.researchSession(question)).context_status).toBe('saved');
  runtime.close();
  const db = openStorageDatabase(join(directory, 'memory.db'));
  const storage = await SourceStorage.open(directory, db, { embeddingProvider });
  const original = saved.candidates[0]!.committed_input!;
  const invalidated = await storage.commitMemory({ ...original, request_id: 'req_invalidate_question', operation_id: 'op_invalidate_question', retrieval_status: 'OK', proposal: { action: 'INVALIDATE', subtype: 'invalid', target_memory_id: saved.candidates[0]!.memory_id!, expected_version: 1, change_reason: '撤销旧记忆', evidence_refs: original.proposal.evidence_refs } });
  expect(['OK', 'PARTIAL']).toContain(invalidated.status);
  storage.close();
  const reopened = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: true, embeddingProvider, chatProvider: provider });
  running.push(reopened);
  const again = await reopened.ask({ request_id: 'req_question_again', subject, query_text: question.query_text, explicit_conditions: {}, as_of: null, read_scope: 'focused' });
  expect(again.status).toBe('NO_MATCH');
});

it('injects real Writer status observations from the selected current and historical versions', async () => {
  const directory = await root();
  const db = openStorageDatabase(join(directory, 'memory.db'));
  const storage = await SourceStorage.open(directory, db, { embeddingProvider, approveStates: ({ proposal }) => {
    const suggestion = 'status_suggestions' in proposal ? proposal.status_suggestions : undefined;
    return { tracking_status: suggestion?.tracking_status === 'completed' ? 'completed' : 'in_progress', status_as_of: suggestion?.status_as_of ?? undefined };
  } });
  const source = await storage.appendContext({ request_id: 'req_state_source', subject, auth, operation_id: 'op_state_source', session_id: 'session_state', source_type: 'research_record', messages: [{ message_id: 'msg_state', role: 'user', body: '监管事项待跟踪。', occurred_at: '2025-01-01T00:00:00.000Z', source_refs: [] }] });
  if (source.status !== 'OK') throw new Error('Missing state source');
  const ref = { type: 'context_message' as const, context_id: source.data.context_id, message_id: 'msg_state' };
  const content = { memory_category: 'tracking_issue' as const, memory_type: 'regulatory_issue' as const, topic_key: 'regulatory_attention', title: '监管事项', body: '监管事项待跟踪[S1]。', source_refs: [ref], related_memory_ids: [] };
  const suggestion = (tracking_status: 'in_progress' | 'completed', status_as_of: string) => ({ origin: 'update' as const, tracking_status, status_as_of, reason: '人工状态核验', evidence_refs: [ref] });
  const first = await storage.commitMemory({ request_id: 'req_state_add', subject, auth, operation_id: 'op_state_add', retrieval_status: 'NO_MATCH', proposal: { action: 'ADD', subtype: 'new', target_memory_id: null, expected_version: null, change_reason: '建立跟踪', evidence_refs: [ref], proposed_memory: content, status_suggestions: suggestion('in_progress', '2025-01-01') } });
  if ((first.status !== 'OK' && first.status !== 'PARTIAL') || first.data.outcome === 'skipped') throw new Error('State ADD failed');
  const old = await storage.getMemory({ request_id: 'req_state_old', subject, auth, memory_id: first.data.memory_id });
  if (old.status !== 'OK') throw new Error('Old snapshot missing');
  const second = await storage.commitMemory({ request_id: 'req_state_update', subject, auth, operation_id: 'op_state_update', retrieval_status: 'OK', proposal: { action: 'UPDATE', subtype: 'status_change', target_memory_id: first.data.memory_id, expected_version: 1, change_reason: '完成跟踪', evidence_refs: [ref], proposed_memory: content, status_suggestions: suggestion('completed', '2026-01-01') } });
  expect(['OK', 'PARTIAL']).toContain(second.status);
  const timed = [];
  for (const [key, memory_category, memory_type, topic_key, timeField, timeValue] of [
    ['event', 'major_event', 'event', 'regulatory_legal_event', 'event_time', '2025-03-01'],
    ['work', 'review_record', 'review_record', 'review_activity', 'work_time', '2025-04-01'],
  ] as const) {
    const result = await storage.commitMemory({ request_id: `req_${key}`, subject, auth, operation_id: `op_${key}`, retrieval_status: 'NO_MATCH', proposal: { action: 'ADD', subtype: 'new', target_memory_id: null, expected_version: null, change_reason: '业务时间测试', evidence_refs: [ref], proposed_memory: { memory_category, memory_type, topic_key, title: key, body: '监管事项待跟踪[S1]。', source_refs: [ref], related_memory_ids: [], [timeField]: timeValue } } });
    if ((result.status !== 'OK' && result.status !== 'PARTIAL') || result.data.outcome === 'skipped') throw new Error('Timed ADD failed');
    timed.push([result.data.memory_id, timeField, timeValue] as const);
  }
  storage.close();
  const prompts: string[] = [];
  const runtime = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: true, embeddingProvider, chatProvider: { model: 'controlled', async complete(request) { prompts.push(request.messages.at(-1)?.content ?? ''); return '以正式跟踪状态为准[C1]。'; } } });
  running.push(runtime);
  const base = { subject, query_text: '监管事项状态', explicit_conditions: { memory_ids: [first.data.memory_id] }, read_scope: 'focused' as const };
  expect((await runtime.ask({ ...base, request_id: 'req_state_current', as_of: null })).status).toBe('OK');
  expect(prompts[0]).toContain('tracking=completed');
  expect(prompts[0]).toContain('status_as_of=2026-01-01');
  expect(prompts[0]).toContain(`Memory ${first.data.memory_id}@2`);
  expect(prompts[0]).toContain('type=regulatory_issue; topic=regulatory_attention; title=监管事项');
  expect((await runtime.ask({ ...base, request_id: 'req_state_history', as_of: old.data.snapshot.changed_at, read_scope: 'history' })).status).toBe('OK');
  expect(prompts[1]).toContain('tracking=in_progress');
  expect(prompts[1]).toContain('status_as_of=2025-01-01');
  expect(prompts[1]).toContain(`Memory ${first.data.memory_id}@1`);
  expect(prompts[1]).not.toContain('tracking=completed');
  expect(prompts[1]).toContain('risk=null');
  expect(prompts[1]).toContain('source_type":"research_record"');
  expect(prompts[1]).toContain('"role":"user"');
  expect(prompts[1]).toContain('"available_at":');
  for (const [memory_id, field, value] of timed) {
    expect((await runtime.ask({ ...base, request_id: `req_${field}_read`, explicit_conditions: { memory_ids: [memory_id] }, as_of: null })).status).toBe('OK');
    expect(prompts.at(-1)).toContain(`${field}=${value}`);
  }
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
