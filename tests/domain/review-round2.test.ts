import { describe, expect, it } from 'vitest';
import * as c from '../../src/domain/contracts.js';
import { candidate, source, addProposal, snapshot, metadata } from '../fixtures/contracts.js';

const filter = { mode: 'read', company_id: 'cmp_001', query_text: '', hard_filters: { company_id: 'cmp_001' }, conditional_filters: {}, soft_filters: {}, condition_origins: [], as_of: null, read_scope: 'focused' };
const error = { code: 'INTERNAL_ERROR', message: 'synthetic failure', retryable: true };
const ok = (data: object) => ({ request_id: 'req_1', status: 'OK', data });
const partial = (data: object) => ({ ...ok(data), status: 'PARTIAL', error });
const origin = { field: 'topic_keys', origin: 'user', explicit: true };

describe('second review regressions (schema only)', () => {
  it('requires exact provenance, preserves explicit conditions and rejects category/type conflicts', () => {
    expect(c.retrievalFilterSchema.safeParse({ ...filter, conditional_filters: { topic_keys: ['identity'] }, condition_origins: [origin] }).success).toBe(true);
    for (const patch of [
      { condition_origins: [origin] },
      { soft_filters: { topic_keys: ['identity'] }, condition_origins: [origin] },
      { conditional_filters: { topic_keys: ['identity'] } },
      { conditional_filters: { topic_keys: ['identity'] }, condition_origins: [origin, origin] },
      { conditional_filters: { topic_keys: [] }, condition_origins: [origin] },
      { conditional_filters: { topic_keys: ['identity'] }, condition_origins: [{ ...origin, origin: 'model' }] },
      { conditional_filters: { memory_categories: ['company_profile'], memory_types: ['event'] }, condition_origins: ['memory_categories', 'memory_types'].map(field => ({ ...origin, field })) },
    ]) expect(c.retrievalFilterSchema.safeParse({ ...filter, ...patch }).success).toBe(false);
  });
  it('validates explicit input conditions before building filters', () => {
    const input = { request_id: 'req_1', subject: { type: 'company', id: 'cmp_001' }, auth: { principal_id: 'p', actor_type: 'human', authorized_company_ids: ['cmp_001'], capabilities: ['read'] }, query_text: '', mode: 'read', as_of: null, read_scope: 'focused' };
    expect(c.buildRetrievalFilterInputSchema.safeParse({ ...input, explicit_conditions: { memory_categories: ['company_profile'], memory_types: ['event'] } }).success).toBe(false);
  });
  it.each([{ ...error, message: '' }, { ...error, code: 'BOGUS' }, null, {}, { ...error, retryable: 'yes' }])('safeParse never throws for malformed errors %j', (bad) => {
    for (const status of ['ERROR', 'PARTIAL']) {
      let success = true;
      expect(() => { success = c.commitMemoryResultSchema.safeParse({ request_id: 'req_1', status, error: bad, ...(status === 'PARTIAL' ? { data: { operation_id: 'op_1', outcome: 'committed', memory_id: 'mem_1', version: 1, publication: 'published', recovery: 'indexes_pending' } } : {}) }).success; }).not.toThrow();
      expect(success).toBe(false);
    }
  });
  it('keeps complete zero-match retrieval diagnostics', () => {
    const data = { hits: [], history: [], evidence: [], diagnostics: { candidate_count: 3, fallback_steps: ['fts'], warnings: [] } };
    const empty = { request_id: 'req_1', status: 'NO_MATCH', error: { code: 'NO_MATCH', message: 'No authorized matches', retryable: false }, data };
    expect(c.retrievalResultSchema.safeParse(empty).success).toBe(true);
    expect(c.retrievalResultSchema.safeParse(ok(data)).success).toBe(false);
    expect(c.retrievalResultSchema.safeParse({ ...empty, data: undefined }).success).toBe(false);
    expect(c.retrievalResultSchema.safeParse(partial(data)).success).toBe(true);
  });
  it('rejects successful ingestion with failed/pending parsing', () => {
    const data = { document_id: 'doc_1', chunk_ids: [], parse_status: 'failed', parse_error: 'bad file', reused: false };
    expect(c.ingestDocumentResultSchema.safeParse(ok(data)).success).toBe(false);
    expect(c.ingestDocumentResultSchema.safeParse(partial(data)).success).toBe(true);
    expect(c.ingestDocumentResultSchema.safeParse(partial({ ...data, parse_status: 'pending', parse_error: null })).success).toBe(true);
    expect(c.ingestDocumentResultSchema.safeParse(ok({ ...data, parse_status: 'completed', parse_error: null })).success).toBe(true);
  });
  it('does not report extraction failures or missing sources as complete success', () => {
    const data = { candidates: [candidate], failures: [{ source_ref: source, stage: 'read', reason: 'missing', retryable: false }] };
    expect(c.extractCandidatesResultSchema.safeParse(ok(data)).success).toBe(false);
    expect(c.extractCandidatesResultSchema.safeParse(partial(data)).success).toBe(true);
    expect(c.extractCandidatesResultSchema.safeParse(partial({ ...data, candidates: [] })).success).toBe(false);
    expect(c.resolveSourcesResultSchema.safeParse(ok({ sources: [{ status: 'MISSING', ref: source, reason: 'missing' }] })).success).toBe(false);
  });
  it('represents replayed SKIP without a version and only published commits as PARTIAL', () => {
    const skip = { operation_id: 'op_1', outcome: 'skipped', replayed: true, publication: 'not_applicable' };
    expect(c.commitMemoryResultSchema.safeParse(ok(skip)).success).toBe(true);
    expect(c.commitMemoryResultSchema.safeParse(partial(skip)).success).toBe(false);
    const commit = { operation_id: 'op_1', outcome: 'replayed', memory_id: 'mem_1', version: 1, publication: 'published', recovery: 'indexes_pending' };
    expect(c.commitMemoryResultSchema.safeParse(partial(commit)).success).toBe(true);
    expect(c.commitMemoryResultSchema.safeParse(ok(commit)).success).toBe(false);
    expect(c.commitMemoryResultSchema.safeParse(partial({ ...commit, publication: 'unknown' })).success).toBe(false);
  });
  it('permits evidenced candidate observations without promoting them to metadata', () => {
    const suggestion = { origin: 'extraction', verification_status: 'pending', reason: 'observed', evidence_refs: [source] };
    expect(c.candidateMemorySchema.safeParse({ ...candidate, status_suggestions: suggestion }).success).toBe(true);
    expect(c.candidateMemorySchema.safeParse({ ...candidate, status_suggestions: { ...suggestion, origin: 'update' } }).success).toBe(false);
    expect(c.candidateMemorySchema.safeParse({ ...candidate, status_suggestions: { ...suggestion, evidence_refs: [{ ...source, chunk_id: 'other' }] } }).success).toBe(false);
    expect(c.updateProposalSchema.safeParse({ ...addProposal, status_suggestions: { ...suggestion, origin: 'update' } }).success).toBe(true);
    expect(c.updateProposalSchema.safeParse({ ...addProposal, status_suggestions: { ...suggestion, origin: 'extraction' } }).success).toBe(false);
  });
  it('rejects out-of-range or noncanonical source markers', () => {
    for (const body of ['test [S0]', 'test [S2]', 'test [S01]']) expect(c.candidateMemorySchema.safeParse({ ...candidate, body }).success).toBe(false);
    expect(c.candidateMemorySchema.safeParse({ ...candidate, body: 'test [S1] and [S1]' }).success).toBe(true);
  });
  it('rejects soft conflicts, duplicate layers and absent undefined conditions', () => {
    const origins = ['memory_categories', 'memory_types'].map(field => ({ field, origin: 'rule', explicit: false }));
    expect(c.retrievalFilterSchema.safeParse({ ...filter, conditional_filters: { memory_categories: ['company_profile'] }, soft_filters: { memory_types: ['event'] }, condition_origins: origins }).success).toBe(false);
    expect(c.retrievalFilterSchema.safeParse({ ...filter, soft_filters: { memory_categories: ['company_profile'], memory_types: ['event'] }, condition_origins: origins }).success).toBe(false);
    expect(c.retrievalFilterSchema.safeParse({ ...filter, conditional_filters: { topic_keys: ['identity'] }, soft_filters: { topic_keys: ['identity'] }, condition_origins: [origin] }).success).toBe(false);
    expect(c.retrievalFilterSchema.safeParse({ ...filter, conditional_filters: { topic_keys: undefined }, condition_origins: [origin] }).success).toBe(false);
    expect(c.retrievalFilterSchema.safeParse({ ...filter, soft_filters: { topic_keys: ['identity'] }, condition_origins: [{ ...origin, origin: 'model', explicit: false }] }).success).toBe(true);
  });
  it('validates source completion and forbids failure data in ERROR envelopes', () => {
    const found = { status: 'FOUND', evidence: { ref: source, company_id: 'cmp_001', available_at: metadata.created_at, text: 'synthetic', relative_path: 'docs/example.md', page: null, section: null } };
    const missing = { status: 'MISSING', ref: { ...source, chunk_id: 'other' }, reason: 'missing' };
    expect(c.resolveSourcesResultSchema.safeParse(ok({ sources: [found] })).success).toBe(true);
    expect(c.resolveSourcesResultSchema.safeParse(partial({ sources: [found, missing] })).success).toBe(true);
    for (const sources of [[], [missing], [found]]) expect(c.resolveSourcesResultSchema.safeParse(partial({ sources })).success).toBe(false);
    expect(c.resolveSourcesResultSchema.safeParse({ ...partial({ sources: [found] }), status: 'ERROR' }).success).toBe(false);
  });
  it('rejects inconsistent index counts, stale success and partial atomic results', () => {
    expect(c.rebuildIndexesResultSchema.safeParse(ok({ checked: 1, rebuilt: 2, warnings: [] })).success).toBe(false);
    expect(c.rebuildIndexesResultSchema.safeParse(ok({ checked: 1, rebuilt: 0, warnings: ['missing'] })).success).toBe(false);
    expect(c.rebuildIndexesResultSchema.safeParse(partial({ checked: 1, rebuilt: 0, warnings: ['missing'] })).success).toBe(true);
    expect(c.getMemoryResultSchema.safeParse(partial({ snapshot, is_current: true })).success).toBe(false);
    expect(c.appendContextResultSchema.safeParse(partial({ context_id: 'ctx', message_ids: ['msg'], reused: false })).success).toBe(false);
    expect(c.buildRetrievalFilterResultSchema.safeParse(partial(filter)).success).toBe(false);
    expect(c.proposeUpdateResultSchema.safeParse(partial({ proposal: addProposal })).success).toBe(false);
    const profile = { company_id: 'cmp_001', generated_at: metadata.created_at, as_of: null, body: 'synthetic', source_memories: [], information_gaps: [], stale: true };
    expect(c.companyProfileResultSchema.safeParse(ok(profile)).success).toBe(false);
    expect(c.companyProfileResultSchema.safeParse(partial(profile)).success).toBe(true);
  });
  it('keeps unapproved suggestions disabled and requires evidence in both proposal parents', () => {
    const suggestion = { origin: 'extraction', tracking_status: 'unknown', status_as_of: '2026', reason: 'observed', evidence_refs: [source] };
    expect(c.candidateMemorySchema.safeParse({ ...candidate, status_suggestions: suggestion }).success).toBe(false);
    expect(c.candidateMemorySchema.safeParse({ ...candidate, status_suggestions: { origin: 'extraction', reason: 'observed', evidence_refs: [source] } }).success).toBe(false);
    const other = { ...source, chunk_id: 'other' };
    const status_suggestions = { origin: 'update', verification_status: 'pending', reason: 'observed', evidence_refs: [other] };
    expect(c.updateProposalSchema.safeParse({ ...addProposal, evidence_refs: [other], status_suggestions }).success).toBe(false);
    expect(c.updateProposalSchema.safeParse({ ...addProposal, proposed_memory: { ...addProposal.proposed_memory, source_refs: [source, other] }, status_suggestions }).success).toBe(false);
  });
  it('rejects empty null observations rather than treating them as state clearing instructions', () => {
    for (const state of [{ tracking_status: null }, { risk_status: null }, { verification_status: 'pending', tracking_status: null }]) {
      const suggestion = { ...state, origin: 'extraction', reason: 'synthetic', evidence_refs: [source] };
      expect(c.candidateMemorySchema.safeParse({ ...candidate, status_suggestions: suggestion }).success).toBe(false);
      expect(c.updateProposalSchema.safeParse({ ...addProposal, status_suggestions: { ...suggestion, origin: 'update' } }).success).toBe(false);
    }
  });
  it('validates source markers in snapshots and hits without changing historical maps', () => {
    expect(c.historicalSnapshotSchema.safeParse({ ...snapshot, body: 'invalid [S2]' }).success).toBe(false);
    expect(c.memoryHitSchema.safeParse({ metadata, body: 'invalid [S2]', match_reason: [] }).success).toBe(false);
    const newSnapshot = { ...snapshot, body: 'new [S2]', metadata: { ...metadata, source_refs: [source, { ...source, chunk_id: 'new' }] } };
    expect(c.historicalSnapshotSchema.safeParse(newSnapshot).success).toBe(true);
    expect(c.historicalSnapshotSchema.parse(snapshot).metadata.source_refs).toEqual([source]);
  });
});
