import { describe, expect, it } from 'vitest';
import * as c from '../../src/domain/contracts.js';
import { addProposal, auth, candidate, metadata, snapshot, source } from '../fixtures/contracts.js';

const filter = { mode: 'read', company_id: 'cmp_001', query_text: '主营业务', hard_filters: { company_id: 'cmp_001' }, conditional_filters: {}, soft_filters: {}, condition_origins: [], as_of: null, read_scope: 'focused' };
describe('cross-module contract boundaries, no IO or business implementations', () => {
  it('covers every confirmed topic under its category/type mapping', () => {
    for (const [category, topics] of Object.entries(c.categoryTopics)) for (const topic of topics) {
      const type = category === 'tracking_issue' ? 'regulatory_issue' : category === 'major_event' ? 'event' : category === 'review_record' ? 'review_record' : 'company_fact';
      expect(c.candidateMemorySchema.safeParse({ ...candidate, memory_category: category, memory_type: type, topic_key: topic }).success).toBe(true);
    }
  });
  it('rejects invalid times, duplicate report periods, obsolete fields and malformed sources', () => {
    for (const patch of [{ event_time: '2025-13' }, { report_periods: ['2025', '2025'] }, { report_period: '2025' }, { effective_from: '2026', effective_to: '2025' }, { source_refs: [source, source] }]) expect(c.candidateMemorySchema.safeParse({ ...candidate, ...patch }).success).toBe(false);
    expect(c.sourceRefSchema.safeParse({ type: 'context_message', context_id: 'ctx_001', message_id: 'msg_001' }).success).toBe(true);
    expect(c.sourceRefSchema.safeParse({ type: 'context_message', context_id: 'ctx_001' }).success).toBe(false);
  });
  it('compares mixed business date precision as intervals rather than lexical strings', () => {
    expect(c.candidateMemorySchema.safeParse({ ...candidate, effective_from: '2025-01-20', effective_to: '2025' }).success).toBe(true);
    expect(c.candidateMemorySchema.safeParse({ ...candidate, effective_from: '2026', effective_to: '2025-12' }).success).toBe(false);
    expect(c.businessTimeBounds('2024-02').end - c.businessTimeBounds('2024-02').start).toBe(29 * 86400000);
  });
  it('does not treat syntax checks as source/related-ID database authorization checks', () => {
    expect(c.candidateMemorySchema.safeParse({ ...candidate, related_memory_ids: ['mem_external'] }).success).toBe(true);
    expect(c.memoryMetadataSchema.safeParse({ ...metadata, related_memory_ids: ['mem_001'] }).success).toBe(false);
    const commit = { request_id: 'req_1', operation_id: 'op_1', subject: { type: 'company', id: 'cmp_001' }, auth, proposal: addProposal, retrieval_status: 'NO_MATCH' };
    expect(c.commitMemoryInputSchema.safeParse({ ...commit, auth: { ...auth, capabilities: ['read'] } }).success).toBe(false);
    expect(c.subjectSchema.safeParse({ type: 'user', id: 'usr_001' }).success).toBe(true);
    expect(c.getMemoryResultSchema.safeParse({ request_id: 'req_1', status: 'UNSUPPORTED_SUBJECT', error: { code: 'UNSUPPORTED_SUBJECT', message: 'User memory unsupported', retryable: false } }).success).toBe(true);
  });
  it('rejects error/no-match confusion and failed update retrieval', () => {
    const error = { request_id: 'req_1', status: 'ERROR', error: { code: 'INTERNAL_ERROR', message: 'database unavailable', retryable: true } };
    expect(c.retrievalResultSchema.safeParse(error).success).toBe(true);
    expect(c.retrievalResultSchema.safeParse({ ...error, status: 'NO_MATCH' }).success).toBe(false);
    expect(c.retrievalResultSchema.safeParse({ ...error, status: 'PARTIAL', data: { hits: [], history: [], evidence: [], diagnostics: { candidate_count: 0, warnings: [], fallback_steps: [] } }, error: { code: 'FORBIDDEN', message: 'No access', retryable: false } }).success).toBe(false);
    expect(c.proposeUpdateInputSchema.safeParse({ request_id: 'req_1', subject: { type: 'company', id: 'cmp_001' }, auth, candidate, retrieval: error }).success).toBe(false);
    expect(c.getMemoryResultSchema.safeParse({ ...error, error: { code: 'MISSING_SNAPSHOT', message: 'Cannot reconstruct version', retryable: false } }).success).toBe(true);
  });
  it('whitelists query fields, company identity and approved filter values', () => {
    expect(c.retrievalFilterSchema.safeParse(filter).success).toBe(true);
    for (const conditional_filters of [{ arbitrary_sql: 'DROP TABLE memories' }, { topic_keys: ['made_up'] }, { risk_status: ['invented'] }, { memory_categories: ['major_event'], topic_keys: ['identity'] }]) expect(c.retrievalFilterSchema.safeParse({ ...filter, conditional_filters }).success).toBe(false);
    expect(c.retrievalFilterSchema.safeParse({ ...filter, hard_filters: { company_id: 'cmp_002' } }).success).toBe(false);
  });
  it('validates draft status_change using a supplied synthetic policy only', () => {
    const draft = c.createContractSchemas({ decision_reference: 'synthetic-test-only', tracking_topics: ['regulatory_attention'], tracking_statuses: ['waiting'], risk_statuses: ['under_review'], independent_risk_enabled: true });
    const proposed = { ...addProposal.proposed_memory, memory_category: 'tracking_issue', memory_type: 'regulatory_issue', topic_key: 'regulatory_attention' };
    const update = { ...addProposal, action: 'UPDATE', subtype: 'status_change', expected_version: 1, target_memory_id: 'mem_001', proposed_memory: proposed,
      status_suggestions: { origin: 'update', tracking_status: 'waiting', status_as_of: '2026-11-26', reason: 'synthetic feedback', evidence_refs: [source] } };
    expect(draft.updateProposalSchema.safeParse(update).success).toBe(true);
    expect(draft.updateProposalSchema.safeParse({ ...update, proposed_memory: { ...proposed, memory_type: 'company_fact' } }).success).toBe(false);
    expect(draft.memoryMetadataSchema.safeParse({ ...metadata, ...proposed, body: undefined, risk_status: 'under_review' }).success).toBe(false);
    expect(draft.memoryMetadataSchema.safeParse({ ...metadata, memory_category: 'tracking_issue', memory_type: 'regulatory_issue', topic_key: 'regulatory_attention', tracking_status: 'waiting', status_as_of: '2026-11-26' }).success).toBe(true);
  });
  it('requires exact event version chains and retains historical source metadata', () => {
    const after = { ...snapshot, version: 2, metadata: { ...metadata, version: 2 } };
    const event = { event_id: 'evt_2', operation_id: 'op_2', company_id: 'cmp_001', memory_id: 'mem_001', action: 'UPDATE', subtype: 'refine', from_version: 1, to_version: 2, snapshot: after, change_reason: 'synthetic', evidence_refs: [source], actor: { principal_id: auth.principal_id, actor_type: auth.actor_type }, changed_at: after.changed_at };
    expect(c.memoryEventSchema.safeParse(event).success).toBe(true);
    expect(c.memoryEventSchema.safeParse({ ...event, from_version: null }).success).toBe(false);
    expect(c.memoryEventSchema.safeParse({ ...event, from_version: 2 }).success).toBe(false);
    expect(c.memoryEventSchema.safeParse({ ...event, subtype: 'status_change' }).success).toBe(false);
    expect(c.historicalSnapshotSchema.parse(snapshot).metadata.source_refs).toEqual([source]);
    expect(c.historicalSnapshotSchema.parse({ ...snapshot, body: '\n  indented content\n' }).body).toBe('\n  indented content\n');
  });
  it('rejects foreign-company history and evidence before passing material to Update', () => {
    const data = { hits: [], history: [], evidence: [], diagnostics: { candidate_count: 0, fallback_steps: [], warnings: [] } };
    const input = { request_id: 'req_1', subject: { type: 'company', id: 'cmp_001' }, auth, candidate, retrieval: { request_id: 'req_2', status: 'OK', data } };
    const foreignSnapshot = { ...snapshot, metadata: { ...metadata, company_id: 'cmp_002' } };
    expect(c.proposeUpdateInputSchema.safeParse({ ...input, retrieval: { ...input.retrieval, data: { ...data, history: [foreignSnapshot] } } }).success).toBe(false);
    const foreignEvidence = { ref: source, company_id: 'cmp_002', available_at: metadata.updated_at, text: 'synthetic', relative_path: 'companies/cmp_002/documents/a.md', page: null, section: null };
    expect(c.proposeUpdateInputSchema.safeParse({ ...input, retrieval: { ...input.retrieval, data: { ...data, evidence: [foreignEvidence] } } }).success).toBe(false);
  });
});
