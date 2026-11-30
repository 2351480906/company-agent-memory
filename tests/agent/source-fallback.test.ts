import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { AgentRuntime } from '../../src/agent/runtime.js';
import { openStorageDatabase } from '../../src/storage/database.js';
import { SourceStorage } from '../../src/storage/source-store.js';
import { temporaryDirectory } from '../storage/temp-dir.js';

const subject = { type: 'company' as const, id: 'cmp_fallback' };
const auth = { principal_id: 'researcher', actor_type: 'human' as const, authorized_company_ids: ['cmp_fallback'], capabilities: ['read' as const, 'write' as const] };
const embeddingProvider = { descriptor: { model: 'Qwen/Qwen3-Embedding-0.6B' as const, revision: 'controlled', runtime: 'test', dimensions: 2, document_recipe: 'qwen3-document-plain-v1' as const, query_recipe: 'qwen3-query-instruct-v1' as const }, async embed(texts: readonly string[]) { return texts.map(() => [1, 0]); } };
const running: AgentRuntime[] = [];
afterEach(() => { for (const runtime of running.splice(0)) runtime.close(); });

async function fixture() {
  const root = await temporaryDirectory('agent-source-fallback-');
  const db = openStorageDatabase(join(root, 'memory.db'));
  db.exec("INSERT INTO companies VALUES('cmp_fallback','虚构企业','[]','2026','2026')");
  db.exec("INSERT INTO companies VALUES('cmp_other','其他虚构企业','[]','2026','2026')");
  const storage = await SourceStorage.open(root, db, { embeddingProvider });
  const content = Buffer.from('【synthetic】2024年营业收入20亿元。[C1]是资料原有标记。');
  const saved = await storage.ingestDocument({ request_id: 'req_seed', subject, auth, operation_id: 'op_seed', file: { filename: 'report.md', content, sha256: createHash('sha256').update(content).digest('hex') }, metadata: { document_type: 'annual_report', published_at: '2025-03-01T00:00:00.000Z', report_period: '2024' } });
  const context = await storage.appendContext({ request_id: 'req_context', subject, auth, operation_id: 'op_context', session_id: 'session_notes', source_type: 'research_record', messages: [
    { message_id: 'msg_human', role: 'user', body: '人工笔记特有词', occurred_at: '2020-01-01T00:00:00.000Z', source_refs: [] },
    { message_id: 'msg_ai', role: 'assistant', body: 'AI回复特有词', occurred_at: '2020-01-01T00:00:00.000Z', source_refs: [] },
  ] });
  const pending = Buffer.from('未解析二进制特有词');
  const unparsed = await storage.ingestDocument({ request_id: 'req_unparsed', subject, auth, operation_id: 'op_unparsed', file: { filename: 'pending.pdf', content: pending, sha256: createHash('sha256').update(pending).digest('hex') }, metadata: { document_type: 'other', published_at: null, report_period: null } });
  const other = Buffer.from('跨企业相似资料特有词');
  const otherSaved = await storage.ingestDocument({ request_id: 'req_other', subject: { type: 'company', id: 'cmp_other' }, auth: { ...auth, authorized_company_ids: ['cmp_fallback', 'cmp_other'] }, operation_id: 'op_other', file: { filename: 'other.md', content: other, sha256: createHash('sha256').update(other).digest('hex') }, metadata: { document_type: 'other', published_at: null, report_period: null } });
  storage.close();
  if (saved.status !== 'OK') throw new Error(`Source setup failed: ${saved.status}`);
  if (context.status !== 'OK') throw new Error(`Context setup failed: ${context.status}`);
  if (unparsed.status !== 'PARTIAL' || otherSaved.status !== 'OK') throw new Error('Isolation source setup failed');
  let calls = 0;
  const runtime = await AgentRuntime.open({ root, auth, allowModelOutbound: true, chatProvider: { model: 'controlled', async complete(request) { calls++; const prompt = request.messages.at(-1)?.content ?? ''; const citation = /\[(C\d+)\] 资料证据/.exec(prompt)?.[1]; if (!citation) throw new Error('Missing trusted citation'); return prompt.includes('人工笔记特有词') ? `原始人工笔记记录了该事项[${citation}]。` : `原始报告记载营业收入20亿元[${citation}]；这是资料证据，非长期记忆。`; } } });
  running.push(runtime);
  return { runtime, root, saved, calls: () => calls };
}

it('uses verified original Document evidence only after Memory NO_MATCH', async () => {
  const { runtime, root, saved, calls } = await fixture();
  const request = { request_id: 'ask_fallback', subject, query_text: '营业收入', explicit_conditions: {}, as_of: null, read_scope: 'focused' as const };
  const answer = await runtime.ask(request);
  expect(answer.status).toBe('OK');
  expect(answer.retrieval_status).toBe('NO_MATCH');
  expect(answer.answer_kind).toBe('source_evidence');
  expect(answer.citations[0]?.citation_id).toBe('C2');
  expect(answer.citations).toMatchObject([{ source_kind: 'source_evidence', source_ref: { document_id: saved.data.document_id, chunk_id: saved.data.chunk_ids[0] } }]);
  expect(answer.citations[0]).not.toHaveProperty('memory_id');
  expect(calls()).toBe(1);
  expect((await runtime.ask({ ...request, request_id: 'ask_missing', query_text: '不存在的无关术语' })).status).toBe('NO_MATCH');
  expect((await runtime.ask({ ...request, request_id: 'ask_past', as_of: '2020-01-01T00:00:00.000Z', read_scope: 'history' })).status).toBe('NO_MATCH');
  expect((await runtime.ask({ ...request, request_id: 'ask_period', explicit_conditions: { report_periods: ['2023'] } })).status).toBe('NO_MATCH');
  expect(await runtime.ask({ ...request, request_id: 'ask_period_match', query_text: '报告期:2024 营业收入是多少？' })).toMatchObject({ status: 'OK', answer_kind: 'source_evidence' });
  expect((await runtime.ask({ ...request, request_id: 'ask_unmapped', explicit_conditions: { topic_keys: ['revenue_performance'] } })).status).toBe('INVALID_INPUT');
  expect((await runtime.ask({ ...request, request_id: 'ask_event_unmapped', explicit_conditions: { event_from: '2024' } })).status).toBe('INVALID_INPUT');
  expect((await runtime.ask({ ...request, request_id: 'ask_ai', query_text: 'AI回复特有词' })).status).toBe('NO_MATCH');
  expect((await runtime.ask({ ...request, request_id: 'ask_unparsed', query_text: '未解析二进制特有词' })).status).toBe('NO_MATCH');
  expect((await runtime.ask({ ...request, request_id: 'ask_other_company', query_text: '跨企业相似资料特有词' })).status).toBe('NO_MATCH');
  expect((await runtime.ask({ ...request, request_id: 'ask_context_future', query_text: '人工笔记特有词', as_of: '2020-01-02T00:00:00.000Z', read_scope: 'history' })).status).toBe('NO_MATCH');
  expect((await runtime.ask({ ...request, request_id: 'ask_context', query_text: '人工笔记特有词' })).citations).toMatchObject([{ source_kind: 'source_evidence', source_ref: { type: 'context_message', message_id: 'msg_human' } }]);
  expect(calls()).toBe(3);
  const db = openStorageDatabase(join(root, 'memory.db'));
  expect(db.prepare('SELECT COUNT(*) AS n FROM memories').get()?.n).toBe(0);
  expect(db.prepare('SELECT COUNT(*) AS n FROM memory_events').get()?.n).toBe(0);
  db.close();
});

it('reports document FTS binding loss rather than claiming a complete absence', async () => {
  const { runtime, root, calls } = await fixture();
  // Simulate offline index loss without altering authoritative source bytes.
  const db = openStorageDatabase(join(root, 'memory.db'));
  db.exec('DELETE FROM document_fts');
  db.close();
  const result = await runtime.ask({ request_id: 'ask_index_loss', subject, query_text: '营业收入', explicit_conditions: {}, as_of: null, read_scope: 'focused' });
  expect(result.status).toBe('PARTIAL');
  expect(result.diagnostics).toContain('Document FTS binding incomplete');
  expect(calls()).toBe(0);
});
