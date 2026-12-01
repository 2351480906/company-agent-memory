import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { AgentRuntime } from '../../src/agent/runtime.js';
import { openStorageDatabase } from '../../src/storage/database.js';
import { temporaryDirectory } from '../storage/temp-dir.js';

const subject = { type: 'company' as const, id: 'cmp_final_review' };
const auth = { principal_id: 'reviewer', actor_type: 'human' as const, authorized_company_ids: ['cmp_final_review'], capabilities: ['read' as const, 'write' as const] };
const embeddingProvider = { descriptor: { model: 'Qwen/Qwen3-Embedding-0.6B' as const, revision: 'controlled', runtime: 'test', dimensions: 2, document_recipe: 'qwen3-document-plain-v1' as const, query_recipe: 'qwen3-query-instruct-v1' as const }, async embed(texts: readonly string[]) { return texts.map(() => [1, 0]); } };
const running: AgentRuntime[] = [];
afterEach(() => { for (const runtime of running.splice(0)) runtime.close(); });

async function root() {
  const directory = await temporaryDirectory('agent-final-review-');
  const db = openStorageDatabase(join(directory, 'memory.db'));
  db.exec("INSERT INTO companies VALUES('cmp_final_review','虚构企业','[]','2026','2026')");
  db.close();
  return directory;
}

it('binds research recovery to the exact ordered citation mapping and rejects read-only recovery', async () => {
  const directory = await root();
  let answerCalls = 0;
  const runtime = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: true, embeddingProvider, chatProvider: { model: 'controlled', async complete(request) {
    const prompt = request.messages.at(-1)?.content ?? '';
    const source = /document_id: ([A-Za-z0-9_-]+), chunk_id: ([A-Za-z0-9_-]+)/.exec(prompt);
    if (prompt.includes('【来源清单（')) {
      if (!source) throw new Error('Expected source');
      const ref = { source_type: 'document_chunk', document_id: source[1], chunk_id: source[2] };
      return JSON.stringify({
        company_profile: [{ topic_key: 'main_business', title: '主营业务', body_markdown: '主营压铸件[S1]。', source_refs: [ref], time_info: null }],
        financial_characteristics: [{ topic_key: 'revenue_performance', title: '营业收入', body_markdown: '营收20亿元[S1]。', source_refs: [ref], time_info: null }],
        major_event: null, tracking_issue: null, review_record: null,
      });
    }
    if (prompt.includes('候选记忆')) {
      if (!source) throw new Error('Expected source');
      return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '独立主题', evidence_refs: [{ source_type: 'document_chunk', document_id: source[1], chunk_id: source[2] }], proposed_patch: null, suggested_related_memory_ids: [] });
    }
    answerCalls++;
    const business = /主营压铸件\[(C\d+)\]/.exec(prompt)?.[1];
    const revenue = /营收20亿元\[(C\d+)\]/.exec(prompt)?.[1];
    if (!business || !revenue) throw new Error('Expected two citations');
    return `主营压铸件[${business}]，营业收入20亿元[${revenue}]。`;
  } } });
  running.push(runtime);
  const bytes = Buffer.from('【synthetic】主营压铸件，营业收入20亿元。');
  const seeded = await runtime.ingestDocument({ request_id: 'req_receipt_seed', source_operation_id: 'op_receipt_seed', subject, file: { filename: 'receipt.md', content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'basic_info', published_at: null, report_period: null } });
  expect(seeded.candidates.map(item => item.status)).toEqual(['committed', 'committed']);
  const memoryIds = seeded.candidates.map(item => item.memory_id!);
  const request = { request_id: 'req_receipt_session', source_operation_id: 'op_receipt_session', subject, session_id: 'session_receipt', user_message_id: 'msg_receipt_user', assistant_message_id: 'msg_receipt_assistant', occurred_at: '2026-01-01T00:00:00.000Z', query_text: '比较主营业务和营业收入', explicit_conditions: { memory_ids: memoryIds }, as_of: null, read_scope: 'focused' as const };
  const saved = await runtime.researchSession(request);
  expect(saved.research.citations).toHaveLength(2);
  const original = { answer: saved.research.answer!, answer_kind: saved.research.answer_kind!, citations: saved.research.citations.map(item => ({ ...item })) };
  const callsBeforeRecovery = answerCalls;
  const swapped = { ...original, citations: original.citations.map((item, index) => ({ ...item, citation_id: original.citations[1 - index]!.citation_id })) };
  expect((await runtime.researchSession({ ...request, recovery: swapped })).research.error?.code).toBe('IDEMPOTENCY_CONFLICT');
  const rebound = { ...original, citations: original.citations.map((item, index) => index === 0 ? { ...item, memory_id: original.citations[1]!.memory_id!, version: original.citations[1]!.version! } : item) };
  expect((await runtime.researchSession({ ...request, recovery: rebound })).research.error?.code).toBe('IDEMPOTENCY_CONFLICT');
  const changedKind = { answer: original.answer, answer_kind: 'source_evidence' as const, citations: original.citations.map(({ memory_id: _, version: __, ...item }) => ({ ...item, source_kind: 'source_evidence' as const })) };
  expect((await runtime.researchSession({ ...request, recovery: changedKind })).research.error?.code).toBe('IDEMPOTENCY_CONFLICT');
  expect(answerCalls).toBe(callsBeforeRecovery);
  runtime.close();

  let restartCalls = 0;
  const restarted = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: true, embeddingProvider, chatProvider: { model: 'controlled', async complete() { restartCalls++; return '不得重新生成'; } } });
  running.push(restarted);
  expect((await restarted.researchSession({ ...request, recovery: original })).context_status).toBe('saved');
  expect(restartCalls).toBe(0);
  restarted.close();
  const readOnly = await AgentRuntime.open({ root: directory, auth: { ...auth, capabilities: ['read'] }, allowModelOutbound: true, embeddingProvider, chatProvider: { model: 'controlled', async complete() { restartCalls++; return '不得重新生成'; } } });
  running.push(readOnly);
  const denied = await readOnly.researchSession({ ...request, recovery: original });
  expect(denied.research.status).toBe('FORBIDDEN');
  expect(denied.context_status).toBe('not_authorized');
  expect(restartCalls).toBe(0);
  const db = openStorageDatabase(join(directory, 'memory.db'));
  expect(db.prepare('SELECT COUNT(*) AS n FROM memory_events').get()?.n).toBe(2);
  db.close();
});

it('keeps ordinary research questions auxiliary during Extraction while accepting trusted human feedback', async () => {
  const directory = await root();
  let questionPrompt = '';
  const runtime = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: true, allowHumanFeedbackExtraction: true, embeddingProvider, chatProvider: { model: 'controlled', async complete(request) {
    const prompt = request.messages.at(-1)?.content ?? '';
    const doc = /document_id: ([A-Za-z0-9_-]+), chunk_id: ([A-Za-z0-9_-]+)/.exec(prompt);
    const ctx = /context_id: ([A-Za-z0-9_-]+), message_id: ([A-Za-z0-9_-]+)/.exec(prompt);
    if (prompt.includes('【来源清单（')) {
      if (prompt.includes('研究问题独有')) {
        questionPrompt = prompt;
        if (!ctx) throw new Error('Expected research question Context');
        const contextRef = { source_type: 'context_message', context_id: ctx[1], message_id: ctx[2] };
        const refs = doc ? [{ source_type: 'document_chunk', document_id: doc[1], chunk_id: doc[2] }, contextRef] : [contextRef];
        return JSON.stringify({ company_profile: [{ topic_key: 'main_business', title: '不可信研究问题', body_markdown: refs.length === 1 ? '研究问题声称已投产[S1]。' : '主营压铸件[S1]，研究问题声称已投产[S2]。', source_refs: refs, time_info: null }], financial_characteristics: null, major_event: null, tracking_issue: null, review_record: null });
      }
      if (prompt.includes('人工反馈独有')) {
        if (!ctx) throw new Error('Expected feedback Context');
        const ref = { source_type: 'context_message', context_id: ctx[1], message_id: ctx[2] };
        return JSON.stringify({ company_profile: null, financial_characteristics: null, major_event: null, tracking_issue: null, review_record: [{ topic_key: 'human_feedback', title: '人工反馈', body_markdown: '人工确认仍需跟踪[S1]。', source_refs: [ref], time_info: { report_periods: [], event_time: null, effective_from: null, effective_to: null, status_as_of: null, work_time: '2026-01-01' } }] });
      }
      if (!doc) throw new Error('Expected seed Document');
      const ref = { source_type: 'document_chunk', document_id: doc[1], chunk_id: doc[2] };
      return JSON.stringify({ company_profile: [{ topic_key: 'main_business', title: '主营业务', body_markdown: '主营压铸件[S1]。', source_refs: [ref], time_info: null }], financial_characteristics: null, major_event: null, tracking_issue: null, review_record: null });
    }
    if (prompt.includes('候选记忆')) {
      const contextMatches = [...prompt.matchAll(/context_id: ([A-Za-z0-9_-]+), message_id: ([A-Za-z0-9_-]+)/g)];
      const candidateContext = contextMatches.at(-1);
      const evidence = candidateContext ? [{ source_type: 'context_message', context_id: candidateContext[1], message_id: candidateContext[2] }] : doc ? [{ source_type: 'document_chunk', document_id: doc[1], chunk_id: doc[2] }] : [];
      return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '受控更新', evidence_refs: evidence, proposed_patch: null, suggested_related_memory_ids: [] });
    }
    const citation = /主营压铸件\[(C\d+)\]/.exec(prompt)?.[1];
    if (!citation) throw new Error('Expected research citation');
    return `主营压铸件[${citation}]。`;
  } } });
  running.push(runtime);
  const bytes = Buffer.from('【synthetic】主营压铸件。');
  const seeded = await runtime.ingestDocument({ request_id: 'req_question_seed', source_operation_id: 'op_question_seed', subject, file: { filename: 'question-source.md', content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'basic_info', published_at: null, report_period: null } });
  expect(seeded.candidates[0]?.status).toBe('committed');
  const sessionRequest = { request_id: 'req_question_session', source_operation_id: 'op_question_session', subject, session_id: 'session_question', user_message_id: 'msg_question_user', assistant_message_id: 'msg_question_assistant', occurred_at: '2026-01-01T00:00:00.000Z', query_text: '研究问题独有 火星工厂是否已投产', explicit_conditions: { memory_ids: [seeded.candidates[0]!.memory_id!] }, as_of: null, read_scope: 'focused' as const };
  const session = await runtime.researchSession(sessionRequest);
  if (session.context_result?.status !== 'OK') throw new Error(`Research Context not saved: ${JSON.stringify(session)}`);
  const questionRef = { type: 'context_message' as const, context_id: session.context_result.data.context_id, message_id: sessionRequest.user_message_id };
  const before = openStorageDatabase(join(directory, 'memory.db'));
  const eventCount = before.prepare('SELECT COUNT(*) AS n FROM memory_events').get()?.n;
  before.close();
  const onlyQuestion = await runtime.processExistingSources({ request_id: 'req_extract_question', source_operation_id: 'op_extract_question', subject, source_refs: [questionRef] });
  expect(onlyQuestion.extracted_count).toBe(0);
  expect(onlyQuestion.candidates).toHaveLength(0);
  const mixed = await runtime.processExistingSources({ request_id: 'req_extract_mixed', source_operation_id: 'op_extract_mixed', subject, source_refs: [seeded.source_refs[0]!, questionRef] });
  expect(mixed.extracted_count).toBe(0);
  expect(mixed.candidates).toHaveLength(0);
  expect(questionPrompt).toContain('仅作辅助上下文');
  const unchanged = openStorageDatabase(join(directory, 'memory.db'));
  expect(unchanged.prepare('SELECT COUNT(*) AS n FROM memory_events').get()?.n).toBe(eventCount);
  unchanged.close();

  const feedback = await runtime.researchSession({ ...sessionRequest, request_id: 'req_feedback_session', source_operation_id: 'op_feedback_session', session_id: 'session_feedback', user_message_id: 'msg_feedback_question', assistant_message_id: 'msg_feedback_assistant', extract_human_feedback: true, human_feedback: { message_id: 'msg_feedback_human', body: '人工反馈独有：人工确认仍需跟踪。' } });
  expect(feedback.memory_report?.candidates[0]).toMatchObject({ status: 'committed', action: 'ADD' });
  const after = openStorageDatabase(join(directory, 'memory.db'));
  expect(after.prepare('SELECT COUNT(*) AS n FROM memory_events').get()?.n).toBe(Number(eventCount) + 1);
  after.close();
});
