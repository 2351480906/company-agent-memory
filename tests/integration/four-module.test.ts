import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { DefaultMemoryExtraction } from '../../src/extraction/index.js';
import { RetrievalService } from '../../src/retrieval/service.js';
import { openStorageDatabase } from '../../src/storage/database.js';
import { SourceStorage } from '../../src/storage/source-store.js';
import type { StateApprover, StateApproval } from '../../src/storage/memory-store.js';
import { trackingStatusSchema, riskStatusSchema } from '../../src/domain/taxonomy.js';
import { DefaultMemoryUpdate } from '../../src/update/index.js';
import type { SourceRef } from '../../src/domain/primitives.js';
import { temporaryDirectory } from '../storage/temp-dir.js';

const auth = { principal_id: 'agent_test', actor_type: 'system' as const, authorized_company_ids: ['cmp_four'], capabilities: ['read' as const, 'write' as const] };
const header = { request_id: 'req_four', subject: { type: 'company' as const, id: 'cmp_four' }, auth };
const stores: SourceStorage[] = [];
afterEach(() => { for (const store of stores.splice(0)) store.close(); vi.useRealTimers(); });
const rawRef = (ref: SourceRef) => ref.type === 'document_chunk' ? { source_type: 'document_chunk', document_id: ref.document_id, chunk_id: ref.chunk_id } : { source_type: 'context_message', context_id: ref.context_id, message_id: ref.message_id };

it('runs real document, extraction, retrieval, update, writer and read for cold start and a second independent matter', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
  const root = await temporaryDirectory('four-module-');
  const db = openStorageDatabase(join(root, 'memory.db'));
  db.exec("INSERT INTO companies VALUES('cmp_four','虚构企业','[]','2026','2026')");
  const store = await SourceStorage.open(root, db);
  stores.push(store);
  const retrieval = new RetrievalService(store);
  const run = async (suffix: string, category: 'company_profile' | 'financial_characteristics', topic: 'main_business' | 'revenue_performance', body: string) => {
    const bytes = Buffer.from(`【synthetic】${body}`);
    const ingested = await store.ingestDocument({ ...header, operation_id: `op_doc_${suffix}`, file: { filename: `${suffix}.md`, content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'basic_info', published_at: null, report_period: null } });
    if (ingested.status !== 'OK') throw new Error(JSON.stringify(ingested));
    const ref: SourceRef = { type: 'document_chunk', document_id: ingested.data.document_id, chunk_id: ingested.data.chunk_ids[0]! };
    const extractor = new DefaultMemoryExtraction({ storage: store, maxRetries: 0, chatProvider: { model: 'controlled-extraction', async complete() { return JSON.stringify({ company_profile: category === 'company_profile' ? [{ topic_key: topic, title: '主营业务', body_markdown: `${body}[S1]。`, source_refs: [rawRef(ref)], time_info: null }] : null, financial_characteristics: category === 'financial_characteristics' ? [{ topic_key: topic, title: '营业收入规模', body_markdown: `${body}[S1]。`, source_refs: [rawRef(ref)], time_info: null }] : null, major_event: null, tracking_issue: null, review_record: null }); } } });
    const extracted = await extractor.extractCandidates({ ...header, source_refs: [ref] });
    if (extracted.status !== 'OK') throw new Error(JSON.stringify(extracted));
    // Trusted test caller supplies a known business-object identity; extraction never guesses it.
    const candidate = { ...extracted.data.candidates[0]!, subject_key: suffix === 'first' ? 'entity_main' : 'entity_revenue' };
    const compared = await retrieval.retrieveForUpdate({ ...header, candidate, target_memory_ids: [], as_of: new Date().toISOString() });
    if (compared.status !== 'OK' && compared.status !== 'NO_MATCH') throw new Error(JSON.stringify(compared));
    const updater = new DefaultMemoryUpdate({ maxRetries: 0, chatProvider: { model: 'controlled-update', async complete() { return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '独立事项', evidence_refs: [rawRef(ref)], proposed_patch: null, suggested_related_memory_ids: [] }); } } });
    const proposed = await updater.proposeUpdate({ ...header, candidate, retrieval: compared });
    if (proposed.status !== 'OK') throw new Error(JSON.stringify(proposed));
    const committed = await store.commitMemory({ ...header, operation_id: `op_memory_${suffix}`, proposal: proposed.data.proposal, retrieval_status: compared.status });
    if ((committed.status !== 'OK' && committed.status !== 'PARTIAL') || committed.data.outcome === 'skipped') throw new Error(JSON.stringify(committed));
    return { ref, candidate, compared, id: committed.data.memory_id };
  };
  const first = await run('first', 'company_profile', 'main_business', '主营压铸件');
  const cutoff = '2026-01-15T00:00:00.000Z';
  vi.setSystemTime(new Date('2026-02-01T00:00:00.000Z'));
  const second = await run('second', 'financial_characteristics', 'revenue_performance', '2025年营收20亿元');
  expect(second.compared.status).toBe('OK');
  if (second.compared.status === 'OK') expect(second.compared.data.hits.map(hit => hit.metadata.memory_id)).toEqual([first.id]);
  const filter = await retrieval.buildRetrievalFilter({ ...header, mode: 'read', query_text: '', as_of: null, read_scope: 'profile', explicit_conditions: {} });
  if (filter.status !== 'OK') throw new Error(JSON.stringify(filter));
  const read = await retrieval.retrieveForRead({ ...header, filter: filter.data });
  expect(read.status).toBe('OK');
  if (read.status === 'OK') expect(read.data.hits.map(hit => hit.metadata.memory_id).sort()).toEqual([first.id, second.id].sort());
  expect(await store.getMemory({ ...header, memory_id: second.id })).toMatchObject({ status: 'OK', data: { snapshot: { body: '2025年营收20亿元[S1]。' } } });
  expect(await store.resolveSources({ ...header, source_refs: [second.ref], as_of: null })).toMatchObject({ status: 'OK', data: { sources: [{ status: 'FOUND' }] } });
  expect(await retrieval.retrieveForRead({ ...header, filter: { ...filter.data, as_of: cutoff, read_scope: 'history' } })).toMatchObject({ status: 'OK', data: { hits: [{ metadata: { memory_id: first.id } }] } });
  const before = Number((db.prepare('SELECT count(*) AS n FROM memory_events').get() as { n: number }).n);
  const incomplete = await retrieval.retrieveForUpdate({ ...header, candidate: second.candidate, target_memory_ids: ['missing_target'], as_of: new Date().toISOString() });
  expect(incomplete.status).toBe('PARTIAL');
  const unsafe = await new DefaultMemoryUpdate({ chatProvider: { model: 'controlled', async complete() { throw new Error('Must not call model'); } } }).proposeUpdate({ ...header, candidate: second.candidate, retrieval: incomplete });
  expect(unsafe.status).toBe('INVALID_INPUT');
  expect((db.prepare('SELECT count(*) AS n FROM memory_events').get() as { n: number }).n).toBe(before);
  const duplicateComparison = await retrieval.retrieveForUpdate({ ...header, candidate: second.candidate, target_memory_ids: [second.id], as_of: new Date().toISOString() });
  if (duplicateComparison.status !== 'OK') throw new Error(JSON.stringify(duplicateComparison));
  const skipper = new DefaultMemoryUpdate({ maxRetries: 0, chatProvider: { model: 'controlled', async complete() { return JSON.stringify({ decision_status: 'decided', action: 'SKIP', subtype: null, target_memory_id: second.id, reason: '资料完全重复', evidence_refs: [], proposed_patch: null, suggested_related_memory_ids: [] }); } } });
  const skipped = await skipper.proposeUpdate({ ...header, candidate: second.candidate, retrieval: duplicateComparison });
  if (skipped.status !== 'OK') throw new Error(JSON.stringify(skipped));
  expect(await store.commitMemory({ ...header, operation_id: 'op_skip', proposal: skipped.data.proposal, retrieval_status: duplicateComparison.status })).toMatchObject({ status: 'OK', data: { outcome: 'skipped' } });
  expect((db.prepare('SELECT count(*) AS n FROM memory_events').get() as { n: number }).n).toBe(before);
  const mismatchedCandidate = { ...second.candidate, candidate_id: 'candidate_other_subject', subject_key: 'entity_other' };
  const mismatchedComparison = await retrieval.retrieveForUpdate({ ...header, candidate: mismatchedCandidate, target_memory_ids: [second.id], as_of: new Date().toISOString() });
  if (mismatchedComparison.status !== 'OK') throw new Error(JSON.stringify(mismatchedComparison));
  const wrongTarget = await new DefaultMemoryUpdate({ maxRetries: 0, chatProvider: { model: 'controlled', async complete() { return JSON.stringify({ decision_status: 'decided', action: 'UPDATE', subtype: 'evolve', target_memory_id: second.id, reason: '错误主体', evidence_refs: [rawRef(second.ref)], proposed_patch: { title: null, body_markdown: '错误主体[S1]。', time_info: null, tracking_status_proposal: null, risk_status_proposal: null, verification_status_proposal: null }, suggested_related_memory_ids: [] }); } } }).proposeUpdate({ ...header, candidate: mismatchedCandidate, retrieval: mismatchedComparison });
  expect(wrongTarget.status).toBe('ERROR');
  expect((db.prepare('SELECT count(*) AS n FROM memory_events').get() as { n: number }).n).toBe(before);
  const missingSourceCandidate = { ...second.candidate, candidate_id: 'candidate_missing_source', source_refs: [{ type: 'document_chunk' as const, document_id: 'missing_doc', chunk_id: 'missing_chunk' }] };
  const missingSourceComparison = await retrieval.retrieveForUpdate({ ...header, candidate: missingSourceCandidate, target_memory_ids: [], as_of: new Date().toISOString() });
  expect(missingSourceComparison.status).toBe('ERROR');
  expect(await new DefaultMemoryUpdate({ chatProvider: null }).proposeUpdate({ ...header, candidate: missingSourceCandidate, retrieval: missingSourceComparison })).toMatchObject({ status: 'INVALID_INPUT' });
  expect((db.prepare('SELECT count(*) AS n FROM memory_events').get() as { n: number }).n).toBe(before);
  vi.setSystemTime(new Date('2026-03-01T00:00:00.000Z'));
  const nextBytes = Buffer.from('【synthetic】2026年营收24亿元。');
  const nextDoc = await store.ingestDocument({ ...header, operation_id: 'op_doc_next', file: { filename: 'next.md', content: nextBytes, sha256: createHash('sha256').update(nextBytes).digest('hex') }, metadata: { document_type: 'annual_report', published_at: null, report_period: null } });
  if (nextDoc.status !== 'OK') throw new Error(JSON.stringify(nextDoc));
  const nextRef: SourceRef = { type: 'document_chunk', document_id: nextDoc.data.document_id, chunk_id: nextDoc.data.chunk_ids[0]! };
  const nextExtract = await new DefaultMemoryExtraction({ storage: store, maxRetries: 0, chatProvider: { model: 'controlled', async complete() { return JSON.stringify({ company_profile: null, financial_characteristics: [{ topic_key: 'revenue_performance', title: '营业收入规模', body_markdown: '2026年营收24亿元[S1]。', source_refs: [rawRef(nextRef)], time_info: null }], major_event: null, tracking_issue: null, review_record: null }); } } }).extractCandidates({ ...header, source_refs: [nextRef] });
  if (nextExtract.status !== 'OK') throw new Error(JSON.stringify(nextExtract));
  const nextCandidate = { ...nextExtract.data.candidates[0]!, subject_key: 'entity_revenue' };
  const nextCompared = await retrieval.retrieveForUpdate({ ...header, candidate: nextCandidate, target_memory_ids: [second.id], as_of: new Date().toISOString() });
  if (nextCompared.status !== 'OK') throw new Error(JSON.stringify(nextCompared));
  const evolver = new DefaultMemoryUpdate({ maxRetries: 0, chatProvider: { model: 'controlled', async complete() { return JSON.stringify({ decision_status: 'decided', action: 'UPDATE', subtype: 'evolve', target_memory_id: second.id, reason: '新增报告期', evidence_refs: [rawRef(nextRef)], proposed_patch: { title: null, body_markdown: '2025年营收20亿元[S1]。\n\n2026年营收24亿元[S2]。', time_info: null, tracking_status_proposal: null, risk_status_proposal: null, verification_status_proposal: null }, suggested_related_memory_ids: [] }); } } });
  const evolution = await evolver.proposeUpdate({ ...header, candidate: nextCandidate, retrieval: nextCompared });
  if (evolution.status !== 'OK') throw new Error(JSON.stringify(evolution));
  expect(await store.commitMemory({ ...header, operation_id: 'op_evolve', proposal: evolution.data.proposal, retrieval_status: nextCompared.status })).toMatchObject({ data: { version: 2 } });
  expect(await store.getMemory({ ...header, memory_id: second.id })).toMatchObject({ status: 'OK', data: { snapshot: { version: 2, body: expect.stringContaining('2026年营收24亿元[S2]') } } });
  expect(await store.getMemory({ ...header, memory_id: second.id, as_of: '2026-02-15T00:00:00.000Z' })).toMatchObject({ status: 'OK', data: { snapshot: { version: 1, body: '2025年营收20亿元[S1]。' } } });
  const beforeConflict = (db.prepare('SELECT count(*) AS n FROM memory_events').get() as { n: number }).n;
  expect(await store.commitMemory({ ...header, operation_id: 'op_stale_evolve', proposal: evolution.data.proposal, retrieval_status: nextCompared.status })).toMatchObject({ status: 'ERROR', error: { code: 'VERSION_CONFLICT' } });
  expect((db.prepare('SELECT count(*) AS n FROM memory_events').get() as { n: number }).n).toBe(beforeConflict);
});

it('retains conflicting financial evidence and keeps assistant context out of formal citations', async () => {
  const root = await temporaryDirectory('four-module-conflict-');
  const db = openStorageDatabase(join(root, 'memory.db'));
  db.exec("INSERT INTO companies VALUES('cmp_four','虚构企业','[]','2026','2026'); INSERT INTO companies VALUES('cmp_other','另一虚构企业','[]','2026','2026')");
  const store = await SourceStorage.open(root, db);
  stores.push(store);
  const ingest = async (id: string, statement: string): Promise<SourceRef> => {
    const bytes = Buffer.from(`【synthetic】${statement}`);
    const result = await store.ingestDocument({ ...header, operation_id: `op_${id}`, file: { filename: `${id}.md`, content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'annual_report', published_at: null, report_period: null } });
    if (result.status !== 'OK') throw new Error(JSON.stringify(result));
    return { type: 'document_chunk', document_id: result.data.document_id, chunk_id: result.data.chunk_ids[0]! };
  };
  const positive = await ingest('positive', '2025年收入增长+10%。');
  const negative = await ingest('negative', '2025年收入增长-10%。');
  const assistant = await store.appendContext({ ...header, operation_id: 'op_aux', session_id: 'sess_aux', source_type: 'real_conversation', messages: [{ message_id: 'msg_aux', role: 'assistant', body: '两份资料数字冲突，尚待核实。', source_refs: [positive, negative], occurred_at: new Date().toISOString() }] });
  if (assistant.status !== 'OK') throw new Error(JSON.stringify(assistant));
  const assistantRef: SourceRef = { type: 'context_message', context_id: assistant.data.context_id, message_id: 'msg_aux' };
  const extractor = new DefaultMemoryExtraction({ storage: store, maxRetries: 0, chatProvider: { model: 'controlled', async complete() { return JSON.stringify({ company_profile: null, financial_characteristics: [
    { topic_key: 'revenue_performance', title: '营收变化', body_markdown: '2025年收入增长+10%[S1]。', source_refs: [rawRef(positive)], time_info: null },
    { topic_key: 'revenue_performance', title: '营收变化', body_markdown: '另一资料称2025年收入增长-10%[S1]。', source_refs: [rawRef(negative)], time_info: null },
  ], major_event: null, tracking_issue: null, review_record: null }); } } });
  const extracted = await extractor.extractCandidates({ ...header, source_refs: [positive, negative, assistantRef] });
  if (extracted.status !== 'OK') throw new Error(JSON.stringify(extracted));
  expect(extracted.data.candidates).toHaveLength(1);
  const candidate = extracted.data.candidates[0]!;
  expect(candidate.source_refs).toEqual([positive, negative]);
  expect(candidate.body).toContain('+10%[S1]');
  expect(candidate.body).toContain('-10%[S2]');
  const retrieval = new RetrievalService(store);
  const compared = await retrieval.retrieveForUpdate({ ...header, candidate, target_memory_ids: [], as_of: new Date().toISOString() });
  if (compared.status !== 'NO_MATCH') throw new Error(JSON.stringify(compared));
  const updater = new DefaultMemoryUpdate({ maxRetries: 0, chatProvider: { model: 'controlled', async complete() { return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '冲突资料均需保存并待核实', evidence_refs: [rawRef(positive), rawRef(negative)], proposed_patch: null, suggested_related_memory_ids: [] }); } } });
  const proposed = await updater.proposeUpdate({ ...header, candidate, retrieval: compared });
  if (proposed.status !== 'OK') throw new Error(JSON.stringify(proposed));
  const committed = await store.commitMemory({ ...header, operation_id: 'op_conflict_memory', proposal: proposed.data.proposal, retrieval_status: compared.status });
  if ((committed.status !== 'OK' && committed.status !== 'PARTIAL') || committed.data.outcome === 'skipped') throw new Error(JSON.stringify(committed));
  expect(await store.getMemory({ ...header, memory_id: committed.data.memory_id })).toMatchObject({ status: 'OK', data: { snapshot: { body: expect.stringContaining('-10%[S2]') } } });
  expect(await store.resolveSources({ ...header, source_refs: [positive, negative], as_of: null })).toMatchObject({ status: 'OK', data: { sources: [{ status: 'FOUND' }, { status: 'FOUND' }] } });
  const otherAuth = { ...auth, authorized_company_ids: ['cmp_other'] };
  expect(await store.resolveSources({ request_id: 'req_cross', subject: { type: 'company', id: 'cmp_other' }, auth: otherAuth, source_refs: [positive], as_of: null })).toMatchObject({ status: 'FORBIDDEN' });
});

it('adds an independent risk with a real link to an existing regulatory matter', async () => {
  const root = await temporaryDirectory('four-module-risk-');
  const db = openStorageDatabase(join(root, 'memory.db'));
  db.exec("INSERT INTO companies VALUES('cmp_four','虚构企业','[]','2026','2026')");
  const approveStates: StateApprover = ({ proposal, previous, reconfirmation_required }) => {
    const suggestion = 'status_suggestions' in proposal ? proposal.status_suggestions : undefined;
    const approval: StateApproval = { independent_risk_approved: true };
    if (suggestion?.verification_status !== undefined) approval.verification_status = suggestion.verification_status;
    if (suggestion?.tracking_status != null) approval.tracking_status = trackingStatusSchema.parse(suggestion.tracking_status);
    if (suggestion?.risk_status != null) approval.risk_status = riskStatusSchema.parse(suggestion.risk_status);
    if (suggestion?.status_as_of != null) approval.status_as_of = suggestion.status_as_of;
    for (const field of reconfirmation_required) if (approval[field] === undefined && previous) Object.assign(approval, { [field]: previous.metadata[field] });
    return approval;
  };
  const store = await SourceStorage.open(root, db, { approveStates });
  stores.push(store);
  const retrieval = new RetrievalService(store);
  const add = async (id: string, kind: 'standard_tracking' | 'independent_risk', related: string[] = []) => {
    const bytes = Buffer.from(`【synthetic】${id}事项有来源。`);
    const ingested = await store.ingestDocument({ ...header, operation_id: `op_doc_${id}`, file: { filename: `${id}.md`, content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'inquiry_letter', published_at: null, report_period: null } });
    if (ingested.status !== 'OK') throw new Error(JSON.stringify(ingested));
    const ref: SourceRef = { type: 'document_chunk', document_id: ingested.data.document_id, chunk_id: ingested.data.chunk_ids[0]! };
    const extracted = await new DefaultMemoryExtraction({ storage: store, maxRetries: 0, chatProvider: { model: 'controlled', async complete() { return JSON.stringify({ company_profile: null, financial_characteristics: null, major_event: null, tracking_issue: [{ topic_key: 'regulatory_attention', title: `${id}事项`, body_markdown: `${id}事项有来源[S1]。`, source_refs: [rawRef(ref)], time_info: null, tracking_kind: kind, tracking_status: null }], review_record: null }); } } }).extractCandidates({ ...header, source_refs: [ref] });
    if (extracted.status !== 'OK') throw new Error(JSON.stringify(extracted));
    const candidate = extracted.data.candidates[0]!;
    const compared = await retrieval.retrieveForUpdate({ ...header, candidate, target_memory_ids: [], as_of: new Date().toISOString() });
    if (compared.status !== 'OK' && compared.status !== 'NO_MATCH') throw new Error(JSON.stringify(compared));
    const proposed = await new DefaultMemoryUpdate({ maxRetries: 0, chatProvider: { model: 'controlled', async complete() { return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '独立事项', evidence_refs: [rawRef(ref)], proposed_patch: null, suggested_related_memory_ids: related }); } } }).proposeUpdate({ ...header, candidate, retrieval: compared });
    if (proposed.status !== 'OK') throw new Error(JSON.stringify(proposed));
    const committed = await store.commitMemory({ ...header, operation_id: `op_memory_${id}`, proposal: proposed.data.proposal, retrieval_status: compared.status });
    if ((committed.status !== 'OK' && committed.status !== 'PARTIAL') || committed.data.outcome === 'skipped') throw new Error(JSON.stringify(committed));
    return { id: committed.data.memory_id, compared };
  };
  const regulatory = await add('regulatory', 'standard_tracking');
  const risk = await add('risk', 'independent_risk', [regulatory.id]);
  expect(risk.compared.status).toBe('OK');
  expect(await store.getMemory({ ...header, memory_id: risk.id })).toMatchObject({ status: 'OK', data: { snapshot: { metadata: { memory_type: 'risk', related_memory_ids: [regulatory.id] } } } });
  expect(await store.getMemory({ ...header, memory_id: regulatory.id })).toMatchObject({ status: 'OK', data: { snapshot: { metadata: { memory_type: 'regulatory_issue', version: 1 } } } });
});

it('rejects unsupported assistant and synthetic context facts without creating a Memory', async () => {
  const root = await temporaryDirectory('four-module-context-');
  const db = openStorageDatabase(join(root, 'memory.db'));
  db.exec("INSERT INTO companies VALUES('cmp_four','虚构企业','[]','2026','2026')");
  const store = await SourceStorage.open(root, db);
  stores.push(store);
  for (const [kind, role] of [['assistant', 'assistant'], ['synthetic', 'user']] as const) {
    const appended = await store.appendContext({ ...header, operation_id: `op_context_${kind}`, session_id: `sess_${kind}`, source_type: kind === 'assistant' ? 'real_conversation' : 'synthetic_conversation', messages: [{ message_id: `msg_${kind}`, role, body: '未经核实的收入断言。', source_refs: [], occurred_at: new Date().toISOString() }] });
    if (appended.status !== 'OK') throw new Error(JSON.stringify(appended));
    const ref: SourceRef = { type: 'context_message', context_id: appended.data.context_id, message_id: `msg_${kind}` };
    const extracted = await new DefaultMemoryExtraction({ storage: store, maxRetries: 0, chatProvider: { model: 'controlled', async complete() { return JSON.stringify({ company_profile: [{ topic_key: 'main_business', title: '错误断言', body_markdown: '公司收入增长[S1]。', source_refs: [rawRef(ref)], time_info: null }], financial_characteristics: null, major_event: null, tracking_issue: null, review_record: null }); } } }).extractCandidates({ ...header, source_refs: [ref] });
    expect(extracted.status).toBe('ERROR');
  }
  expect((db.prepare('SELECT count(*) AS n FROM memories').get() as { n: number }).n).toBe(0);
  expect((db.prepare('SELECT count(*) AS n FROM memory_events').get() as { n: number }).n).toBe(0);
});

it('recovers a partially invalid extraction retry against real Storage before committing', async () => {
  const root = await temporaryDirectory('four-module-retry-');
  const db = openStorageDatabase(join(root, 'memory.db'));
  db.exec("INSERT INTO companies VALUES('cmp_four','虚构企业','[]','2026','2026')");
  const store = await SourceStorage.open(root, db);
  stores.push(store);
  const bytes = Buffer.from('【synthetic】主营压铸件，股权结构待补充。');
  const ingested = await store.ingestDocument({ ...header, operation_id: 'op_retry_doc', file: { filename: 'retry.md', content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') }, metadata: { document_type: 'basic_info', published_at: null, report_period: null } });
  if (ingested.status !== 'OK') throw new Error(JSON.stringify(ingested));
  const ref: SourceRef = { type: 'document_chunk', document_id: ingested.data.document_id, chunk_id: ingested.data.chunk_ids[0]! };
  let calls = 0;
  const extractor = new DefaultMemoryExtraction({ storage: store, maxRetries: 1, chatProvider: { model: 'controlled', async complete() {
    const attempt = calls++;
    return JSON.stringify({ company_profile: [
      { topic_key: 'main_business', title: '主营业务', body_markdown: '主营压铸件[S1]。', source_refs: [rawRef(ref)], time_info: null },
      { topic_key: 'ownership', title: '股权结构', body_markdown: '股权结构待补充[S1]。', source_refs: attempt ? [rawRef(ref)] : [{ source_type: 'document_chunk', document_id: ref.type === 'document_chunk' ? ref.document_id : '', chunk_id: 'missing' }], time_info: null },
    ], financial_characteristics: null, major_event: null, tracking_issue: null, review_record: null });
  } } });
  const extracted = await extractor.extractCandidates({ ...header, source_refs: [ref] });
  expect(calls).toBe(2);
  if (extracted.status !== 'OK') throw new Error(JSON.stringify(extracted));
  expect(extracted.data.candidates).toHaveLength(2);
  const retrieval = new RetrievalService(store);
  const candidate = extracted.data.candidates[0]!;
  const compared = await retrieval.retrieveForUpdate({ ...header, candidate, target_memory_ids: [], as_of: new Date().toISOString() });
  if (compared.status !== 'NO_MATCH') throw new Error(JSON.stringify(compared));
  const proposed = await new DefaultMemoryUpdate({ maxRetries: 0, chatProvider: { model: 'controlled', async complete() { return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '来源已验证', evidence_refs: [rawRef(ref)], proposed_patch: null, suggested_related_memory_ids: [] }); } } }).proposeUpdate({ ...header, candidate, retrieval: compared });
  if (proposed.status !== 'OK') throw new Error(JSON.stringify(proposed));
  const committed = await store.commitMemory({ ...header, operation_id: 'op_retry_memory', proposal: proposed.data.proposal, retrieval_status: compared.status });
  expect(['OK', 'PARTIAL']).toContain(committed.status);
  expect((db.prepare('SELECT count(*) AS n FROM memories').get() as { n: number }).n).toBe(1);
});
