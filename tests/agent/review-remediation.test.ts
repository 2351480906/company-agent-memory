import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { AgentRuntime } from '../../src/agent/runtime.js';
import { openStorageDatabase } from '../../src/storage/database.js';
import { SourceStorage } from '../../src/storage/source-store.js';
import * as files from '../../src/storage/source-files.js';
import { temporaryDirectory } from '../storage/temp-dir.js';

const subject = { type: 'company' as const, id: 'cmp_review' };
const auth = { principal_id: 'trusted_host', actor_type: 'system' as const, authorized_company_ids: ['cmp_review'], capabilities: ['read' as const, 'write' as const] };
const embeddingProvider = { descriptor: { model: 'Qwen/Qwen3-Embedding-0.6B' as const, revision: 'controlled', runtime: 'test', dimensions: 2, document_recipe: 'qwen3-document-plain-v1' as const, query_recipe: 'qwen3-query-instruct-v1' as const }, async embed(texts: readonly string[]) { return texts.map(() => [1, 0]); } };
const running: AgentRuntime[] = [];
afterEach(() => { for (const runtime of running.splice(0)) runtime.close(); vi.useRealTimers(); });

async function root() {
  const directory = await temporaryDirectory('agent-review-');
  const db = openStorageDatabase(join(directory, 'memory.db'));
  db.exec("INSERT INTO companies VALUES('cmp_review','虚构企业','[]','2026','2026')");
  db.close();
  return directory;
}
function document(request_id: string, source_operation_id: string, text: string) {
  const bytes = Buffer.from(`【synthetic】${text}`);
  return { request_id, source_operation_id, subject, file: { filename: `${request_id}.md`, content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'basic_info' as const, published_at: null, report_period: null } };
}

it('serializes same-company decisions across requests before either can ADD twice', async () => {
  const directory = await root();
  let updateCalls = 0;
  const runtime = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: true, embeddingProvider,
    chatProvider: { model: 'controlled', async complete(request) {
      const prompt = request.messages.at(-1)?.content ?? '';
      const match = /document_id: ([A-Za-z0-9_-]+), chunk_id: ([A-Za-z0-9_-]+)/.exec(prompt);
      if (!match) throw new Error('Expected verified source');
      const ref = { source_type: 'document_chunk', document_id: match[1], chunk_id: match[2] };
      if (prompt.includes('【来源清单（'))
        return JSON.stringify({ company_profile: [{ topic_key: 'main_business', title: '主营业务', body_markdown: '主营压铸件[S1]。', source_refs: [ref], time_info: null }], financial_characteristics: null, major_event: null, tracking_issue: null, review_record: null });
      if (++updateCalls === 1) await new Promise(resolve => setTimeout(resolve, 150));
      const oldId = /mem_[a-f0-9]+/.exec(prompt)?.[0];
      if (oldId) return JSON.stringify({ decision_status: 'decided', action: 'SKIP', subtype: null, target_memory_id: oldId, reason: '相同事实已记录', evidence_refs: [], proposed_patch: null, suggested_related_memory_ids: [] });
      return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '首次记录', evidence_refs: [ref], proposed_patch: null, suggested_related_memory_ids: [] });
    } },
  });
  running.push(runtime);
  const results = await Promise.all([
    runtime.ingestDocument(document('req_parallel_a', 'op_parallel_a', '主营压铸件。')),
    runtime.ingestDocument(document('req_parallel_b', 'op_parallel_b', '主营压铸件；提供加工服务。')),
  ]);
  expect(results.flatMap(result => result.candidates).map(item => item.action).sort()).toEqual(['ADD', 'SKIP']);
  const db = openStorageDatabase(join(directory, 'memory.db'));
  expect((db.prepare('SELECT count(*) AS n FROM memories').get() as { n: number }).n).toBe(1);
  db.close();
}, 15_000);

it.each([false, true])('does not ADD when a queued publication recovery %s', async persistentFailure => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-30T00:00:00.000Z'));
  const directory = await root();
  let releaseFirst!: () => void;
  const firstDecisionHeld = new Promise<void>(resolve => { releaseFirst = resolve; });
  let signalFirst!: () => void;
  const firstDecisionEntered = new Promise<void>(resolve => { signalFirst = resolve; });
  let signalSecondExtraction!: () => void;
  const secondExtractionDone = new Promise<void>(resolve => { signalSecondExtraction = resolve; });
  let extractionCalls = 0;
  let updateCalls = 0;
  let clockCalls = 0;
  const runtime = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: true, embeddingProvider,
    now: () => new Date(++clockCalls === 1 ? '2026-11-30T00:00:01.000Z' : '2026-11-30T00:00:02.000Z'),
    chatProvider: { model: 'controlled', async complete(request) {
      const prompt = request.messages.at(-1)?.content ?? '';
      const match = /document_id: ([A-Za-z0-9_-]+), chunk_id: ([A-Za-z0-9_-]+)/.exec(prompt);
      if (!match) throw new Error('Expected verified source');
      const ref = { source_type: 'document_chunk', document_id: match[1], chunk_id: match[2] };
      if (prompt.includes('【来源清单（')) {
        if (++extractionCalls === 2) signalSecondExtraction();
        return JSON.stringify({ company_profile: [{ topic_key: 'main_business', title: '主营业务', body_markdown: '主营压铸件[S1]。', source_refs: [ref], time_info: null }], financial_characteristics: null, major_event: null, tracking_issue: null, review_record: null });
      }
      updateCalls++;
      if (updateCalls === 1) { signalFirst(); await firstDecisionHeld; }
      const oldId = /mem_[a-f0-9]+/.exec(prompt)?.[0];
      if (oldId) return JSON.stringify({ decision_status: 'decided', action: 'SKIP', subtype: null, target_memory_id: oldId, reason: '相同事实已记录', evidence_refs: [], proposed_patch: null, suggested_related_memory_ids: [] });
      return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '首次记录', evidence_refs: [ref], proposed_patch: null, suggested_related_memory_ids: [] });
    } },
  });
  running.push(runtime);
  const original = files.materializeMemorySync;
  let publicationAttempts = 0;
  const fault = vi.spyOn(files, 'materializeMemorySync').mockImplementation((target, bytes) => {
    if (persistentFailure || ++publicationAttempts === 1) {
      original(target, bytes);
      throw new Error('controlled final publication fault');
    }
    original(target, bytes);
  });
  let first;
  let second;
  try {
    first = runtime.ingestDocument(document('req_recover_a', 'op_recover_a', '主营压铸件。'));
    await firstDecisionEntered;
    const firstTail = (runtime as unknown as { decisionTails: Map<string, Promise<void>> }).decisionTails.get(subject.id);
    second = runtime.ingestDocument(document('req_recover_b', 'op_recover_b', '主营压铸件；提供加工服务。'));
    await secondExtractionDone;
    for (let i = 0; i < 100 && (runtime as unknown as { decisionTails: Map<string, Promise<void>> }).decisionTails.get(subject.id) === firstTail; i++)
      await new Promise(resolve => setImmediate(resolve));
    expect(extractionCalls).toBe(2);
    expect((runtime as unknown as { decisionTails: Map<string, Promise<void>> }).decisionTails.get(subject.id)).not.toBe(firstTail);
    releaseFirst();
    const pendingReport = await first;
    expect(pendingReport.candidates[0]?.status).toBe('retry_required');
    vi.setSystemTime(new Date('2026-11-30T00:00:03.000Z'));
    if (!persistentFailure) fault.mockRestore();
    const followingReport = await second;
    expect(followingReport.candidates[0]?.action).not.toBe('ADD');
    expect(followingReport.candidates[0]?.failure?.code).toBe('INCONSISTENT_STORAGE');
    expect(updateCalls).toBe(1);
    expect(clockCalls).toBe(persistentFailure ? 1 : 2);
    if (persistentFailure) fault.mockRestore();
    expect(await runtime.retryCommit(pendingReport.candidates[0]!.pending_commit!)).toMatchObject({ status: 'OK', data: { version: 1, outcome: 'replayed' } });
    const db = openStorageDatabase(join(directory, 'memory.db'));
    const memory = db.prepare('SELECT memory_id,version FROM memories').all() as { memory_id: string; version: number }[];
    expect(memory).toHaveLength(1);
    expect(memory[0]?.version).toBe(1);
    expect((db.prepare('SELECT count(*) AS n FROM memory_events').get() as { n: number }).n).toBe(1);
    expect((db.prepare('SELECT changed_at FROM memory_events').get() as { changed_at: string }).changed_at).toBe('2026-11-30T00:00:03.000Z');
    db.close();
    expect(await runtime.retryCommit(pendingReport.candidates[0]!.pending_commit!)).toMatchObject({ status: 'OK', data: { memory_id: memory[0]!.memory_id, version: 1, outcome: 'replayed' } });
  } finally { releaseFirst(); fault.mockRestore(); }
}, 15_000);

it('scopes generated commit IDs by trusted company and actor', async () => {
  const directory = await root();
  const db = openStorageDatabase(join(directory, 'memory.db'));
  db.exec("INSERT INTO companies VALUES('cmp_other','另一虚构企业','[]','2026','2026')");
  db.close();
  const provider = { model: 'controlled', async complete(request: { messages: readonly { content: string }[] }) {
    const prompt = request.messages.at(-1)?.content ?? '';
    const match = /document_id: ([A-Za-z0-9_-]+), chunk_id: ([A-Za-z0-9_-]+)/.exec(prompt);
    if (!match) throw new Error('Expected verified source');
    const ref = { source_type: 'document_chunk', document_id: match[1], chunk_id: match[2] };
    if (prompt.includes('【来源清单（')) return JSON.stringify({ company_profile: [{ topic_key: 'main_business', title: '主营业务', body_markdown: '主营压铸件[S1]。', source_refs: [ref], time_info: null }], financial_characteristics: null, major_event: null, tracking_issue: null, review_record: null });
    return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '独立企业', evidence_refs: [ref], proposed_patch: null, suggested_related_memory_ids: [] });
  } };
  const first = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: true, chatProvider: provider, embeddingProvider });
  running.push(first);
  const one = await first.ingestDocument(document('same_request', 'same_source_operation', '主营压铸件。'));
  expect(one.candidates[0]?.status).toBe('committed');
  first.close();
  const second = await AgentRuntime.open({ root: directory, auth: { ...auth, principal_id: 'other_actor', authorized_company_ids: ['cmp_other'] }, allowModelOutbound: true, chatProvider: provider, embeddingProvider });
  running.push(second);
  const two = await second.ingestDocument({ ...document('same_request', 'same_source_operation', '主营压铸件。'), subject: { type: 'company', id: 'cmp_other' } });
  expect(two.candidates[0]?.status).toBe('committed');
  expect(two.candidates[0]?.operation_id).not.toBe(one.candidates[0]?.operation_id);
  const actorDirectory = await root();
  const third = await AgentRuntime.open({ root: actorDirectory, auth: { ...auth, principal_id: 'other_actor' }, allowModelOutbound: true, chatProvider: provider, embeddingProvider });
  running.push(third);
  const actorResult = await third.ingestDocument(document('same_request', 'same_source_operation', '主营压铸件。'));
  expect(actorResult.candidates[0]?.status).toBe('committed');
  expect(actorResult.candidates[0]?.operation_id).not.toBe(one.candidates[0]?.operation_id);
});

it('reports published Memory as receipt-pending and stops later candidates when event lookup fails', async () => {
  const directory = await root();
  let ref = { source_type: 'document_chunk', document_id: '', chunk_id: '' };
  let updateCalls = 0;
  const runtime = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: true, chatProvider: { model: 'controlled', async complete(request) {
    const prompt = request.messages.at(-1)?.content ?? '';
    if (prompt.includes('【来源清单（')) {
      const match = /document_id: ([A-Za-z0-9_-]+), chunk_id: ([A-Za-z0-9_-]+)/.exec(prompt);
      if (!match) throw new Error('Expected verified source');
      ref = { source_type: 'document_chunk', document_id: match[1]!, chunk_id: match[2]! };
      return JSON.stringify({ company_profile: [{ topic_key: 'main_business', title: '主营业务', body_markdown: '主营压铸件[S1]。', source_refs: [ref], time_info: null }], financial_characteristics: [{ topic_key: 'revenue_performance', title: '营业收入', body_markdown: '营收20亿元[S1]。', source_refs: [ref], time_info: null }], major_event: null, tracking_issue: null, review_record: null });
    }
    updateCalls++;
    return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '有来源', evidence_refs: [ref], proposed_patch: null, suggested_related_memory_ids: [] });
  } }, embeddingProvider });
  running.push(runtime);
  const fault = vi.spyOn(SourceStorage.prototype, 'getPublishedEvent').mockImplementationOnce(async input => ({ request_id: input.request_id, status: 'ERROR', error: { code: 'INCONSISTENT_STORAGE', message: 'controlled event lookup failure', retryable: false } }));
  let report;
  try { report = await runtime.ingestDocument(document('req_event_fault', 'op_event_fault', '主营压铸件；营收20亿元。')); }
  finally { fault.mockRestore(); }
  expect(report.status).toBe('partial');
  expect(report.candidates[0]).toMatchObject({ status: 'published_receipt_pending', memory_id: expect.any(String), version: 1, failure: { code: 'INCONSISTENT_STORAGE' } });
  expect(report.unprocessed_candidate_ids).toHaveLength(1);
  expect(updateCalls).toBe(1);
  const db = openStorageDatabase(join(directory, 'memory.db'));
  expect((db.prepare('SELECT count(*) AS n FROM memory_events').get() as { n: number }).n).toBe(1);
  db.close();
  expect(await runtime.retryCommit(report.candidates[0]!.committed_input!)).toMatchObject({ status: 'OK', data: { outcome: 'replayed', version: 1 } });
  const afterReplay = openStorageDatabase(join(directory, 'memory.db'));
  expect((afterReplay.prepare('SELECT count(*) AS n FROM memory_events').get() as { n: number }).n).toBe(1);
  afterReplay.close();
});

it('keeps independent same-company matters separate while serializing decisions', async () => {
  const directory = await root();
  const runtime = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: true, embeddingProvider, chatProvider: { model: 'controlled', async complete(request) {
    const prompt = request.messages.at(-1)?.content ?? '';
    const match = /document_id: ([A-Za-z0-9_-]+), chunk_id: ([A-Za-z0-9_-]+)/.exec(prompt);
    if (!match) throw new Error('Expected verified source');
    const ref = { source_type: 'document_chunk', document_id: match[1], chunk_id: match[2] };
    if (prompt.includes('【来源清单（')) {
      const financial = prompt.includes('营收20亿元');
      return JSON.stringify({ company_profile: financial ? null : [{ topic_key: 'main_business', title: '主营业务', body_markdown: '主营压铸件[S1]。', source_refs: [ref], time_info: null }], financial_characteristics: financial ? [{ topic_key: 'revenue_performance', title: '营业收入', body_markdown: '营收20亿元[S1]。', source_refs: [ref], time_info: null }] : null, major_event: null, tracking_issue: null, review_record: null });
    }
    return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '独立事项', evidence_refs: [ref], proposed_patch: null, suggested_related_memory_ids: [] });
  } } });
  running.push(runtime);
  const reports = await Promise.all([runtime.ingestDocument(document('req_matter_a', 'op_matter_a', '主营压铸件。')), runtime.ingestDocument(document('req_matter_b', 'op_matter_b', '营收20亿元。'))]);
  expect(reports.map(report => report.candidates[0]?.status)).toEqual(['committed', 'committed']);
  expect(new Set(reports.map(report => report.candidates[0]?.memory_id)).size).toBe(2);
});

it('allows different companies to make decisions concurrently', async () => {
  const directory = await root();
  const db = openStorageDatabase(join(directory, 'memory.db'));
  db.exec("INSERT INTO companies VALUES('cmp_other','另一虚构企业','[]','2026','2026')"); db.close();
  let active = 0;
  let peak = 0;
  const runtime = await AgentRuntime.open({ root: directory, auth: { ...auth, authorized_company_ids: ['cmp_review', 'cmp_other'] }, allowModelOutbound: true, embeddingProvider, chatProvider: { model: 'controlled', async complete(request) {
    const prompt = request.messages.at(-1)?.content ?? '';
    const match = /document_id: ([A-Za-z0-9_-]+), chunk_id: ([A-Za-z0-9_-]+)/.exec(prompt);
    if (!match) throw new Error('Expected verified source');
    const ref = { source_type: 'document_chunk', document_id: match[1], chunk_id: match[2] };
    if (prompt.includes('【来源清单（')) return JSON.stringify({ company_profile: [{ topic_key: 'main_business', title: '主营业务', body_markdown: '主营压铸件[S1]。', source_refs: [ref], time_info: null }], financial_characteristics: null, major_event: null, tracking_issue: null, review_record: null });
    active++; peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 100));
    active--;
    return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '各自企业资料', evidence_refs: [ref], proposed_patch: null, suggested_related_memory_ids: [] });
  } } });
  running.push(runtime);
  const reports = await Promise.all([
    runtime.ingestDocument(document('req_company_a', 'op_company_a', '主营压铸件。')),
    runtime.ingestDocument({ ...document('req_company_b', 'op_company_b', '另一企业主营压铸件。'), subject: { type: 'company', id: 'cmp_other' } }),
  ]);
  expect(reports.map(report => report.candidates[0]?.status)).toEqual(['committed', 'committed']);
  expect(peak).toBe(2);
});

it('releases the company decision gate after Update model failure', async () => {
  const directory = await root();
  const runtime = await AgentRuntime.open({ root: directory, auth, allowModelOutbound: true, embeddingProvider, chatProvider: { model: 'controlled', async complete(request) {
    const prompt = request.messages.at(-1)?.content ?? '';
    const match = /document_id: ([A-Za-z0-9_-]+), chunk_id: ([A-Za-z0-9_-]+)/.exec(prompt);
    if (!match) throw new Error('Expected verified source');
    const ref = { source_type: 'document_chunk', document_id: match[1], chunk_id: match[2] };
    if (prompt.includes('【来源清单（')) {
      const failed = prompt.includes('失败事项');
      return JSON.stringify({ company_profile: [{ topic_key: 'main_business', title: '主营业务', body_markdown: `${failed ? '失败事项' : '主营压铸件'}[S1]。`, source_refs: [ref], time_info: null }], financial_characteristics: null, major_event: null, tracking_issue: null, review_record: null });
    }
    if (prompt.includes('失败事项')) throw new Error('controlled model failure');
    return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '独立事项', evidence_refs: [ref], proposed_patch: null, suggested_related_memory_ids: [] });
  } } });
  running.push(runtime);
  const failed = await runtime.ingestDocument(document('req_failed_decision', 'op_failed_decision', '失败事项。'));
  expect(failed.candidates[0]?.status).toBe('review_required');
  const next = await runtime.ingestDocument(document('req_after_failure', 'op_after_failure', '主营压铸件。'));
  expect(next.candidates[0]?.status).toBe('committed');
}, 15_000);
