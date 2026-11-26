import { describe, expect, it } from 'vitest';
import { candidateMemorySchema, createContractSchemas, historicalSnapshotSchema, memoryEventSchema,
  memoryMetadataSchema, updateProposalSchema, commitMemoryInputSchema, commitMemoryResultSchema, companySynthesisResultSchema, pendingPolicy } from '../../src/domain/contracts.js';
import { candidate, metadata, snapshot, addProposal, proposed, source, auth } from '../fixtures/contracts.js';

describe('V1.3 schemas (not module integration)', () => {
  it('accepts sourced topic-level candidates without claims', () => expect(candidateMemorySchema.safeParse(candidate).success).toBe(true));
  it.each(['candidate_id', 'company_id', 'memory_category', 'memory_type', 'topic_key', 'title', 'body', 'source_refs'])('requires candidate field %s', (field) => {
    const missing = Object.fromEntries(Object.entries(candidate).filter(([key]) => key !== field));
    expect(candidateMemorySchema.safeParse(missing).success).toBe(false);
  });
  it.each([
    { memory_category: 'major_event' }, { memory_type: 'event' }, { topic_key: 'profitability' },
    { memory_category: 'company_synthesis' }, { source_refs: [] }, { title: '' },
    { claims: [] }, { evidence_quote: 'old field' }, { source_refs: [{ type: 'document_chunk', document_id: 'doc_001' }] },
  ])('rejects invalid candidate structure/combinations %j', (patch) => expect(candidateMemorySchema.safeParse({ ...candidate, ...patch }).success).toBe(false));
  it('accepts the confirmed category-specific topic and type combinations', () => {
    for (const patch of [
      { memory_category: 'financial_characteristics', memory_type: 'company_fact', topic_key: 'profitability', report_periods: ['2024', '2025'] },
      { memory_category: 'major_event', memory_type: 'event', topic_key: 'major_restructuring', event_time: '2025-02' },
      { memory_category: 'review_record', memory_type: 'review_record', topic_key: 'human_feedback', work_time: '2025-02-28' },
    ]) expect(candidateMemorySchema.safeParse({ ...candidate, ...patch }).success).toBe(true);
  });
  it('keeps pending policy available as an explicit restricted mode', () => {
    const tracking = { ...candidate, memory_category: 'tracking_issue', memory_type: 'regulatory_issue', topic_key: 'regulatory_attention' };
    expect(createContractSchemas(pendingPolicy).candidateMemorySchema.safeParse(tracking).success).toBe(false);
    const draft = createContractSchemas({ decision_reference: 'synthetic-test-only', tracking_topics: ['regulatory_attention'], tracking_statuses: ['waiting'], risk_statuses: ['under_review'], independent_risk_enabled: true });
    expect(draft.candidateMemorySchema.safeParse(tracking).success).toBe(true);
    expect(draft.memoryMetadataSchema.safeParse({ ...metadata, ...tracking, candidate_id: undefined, body: undefined }).success).toBe(false);
    const trackedMetadata = { ...metadata, memory_category: 'tracking_issue', memory_type: 'risk', topic_key: 'regulatory_attention', risk_status: 'under_review' };
    expect(draft.memoryMetadataSchema.safeParse(trackedMetadata).success).toBe(true);
    expect(draft.memoryMetadataSchema.safeParse({ ...trackedMetadata, tracking_status: 'invented' }).success).toBe(false);
  });
  it.each([{ risk_status: 'resolved' }, { tracking_status: 'completed' }, { event_time: '2025-01' }, { report_periods: ['bad'] }, { effective_from: '2025-02-30' }])('rejects inapplicable/invalid fields %j', (patch) => expect(memoryMetadataSchema.safeParse({ ...metadata, ...patch }).success).toBe(false));
  it('requires internally consistent snapshots', () => {
    expect(historicalSnapshotSchema.safeParse(snapshot).success).toBe(true);
    expect(historicalSnapshotSchema.safeParse({ ...snapshot, version: 2 }).success).toBe(false);
    expect(historicalSnapshotSchema.safeParse({ ...snapshot, changed_at: '2025-01-01T00:00:00.000Z' }).success).toBe(false);
    expect(historicalSnapshotSchema.safeParse({ ...snapshot, metadata: {} }).success).toBe(false);
  });
  it('validates five actions with strict subtype/target/version pairing', () => {
    expect(updateProposalSchema.safeParse(addProposal).success).toBe(true);
    for (const [action, subtype] of [['UPDATE', 'corroborate'], ['UPDATE', 'refine'], ['UPDATE', 'evolve'], ['UPDATE', 'correct'], ['FLAG_DISPUTE', 'conflict']]) {
      expect(updateProposalSchema.safeParse({ ...addProposal, action, subtype, target_memory_id: 'mem_001', expected_version: 1 }).success).toBe(true);
    }
    expect(updateProposalSchema.safeParse({ action: 'INVALIDATE', subtype: 'invalid', target_memory_id: 'mem_001', expected_version: 1, change_reason: 'synthetic', evidence_refs: [source] }).success).toBe(true);
    expect(updateProposalSchema.safeParse({ action: 'SKIP', subtype: 'duplicate', target_memory_id: null, expected_version: null, change_reason: 'synthetic', evidence_refs: [] }).success).toBe(true);
    for (const patch of [{ subtype: 'conflict' }, { expected_version: 1 }, { target_memory_id: 'mem_001' }]) expect(updateProposalSchema.safeParse({ ...addProposal, ...patch }).success).toBe(false);
    expect(updateProposalSchema.safeParse({ ...addProposal, action: 'UPDATE', subtype: 'refine' }).success).toBe(false);
    for (const [action, subtype] of [['UPDATE', 'refine'], ['FLAG_DISPUTE', 'conflict'], ['INVALIDATE', 'invalid']]) {
      expect(updateProposalSchema.safeParse({ ...addProposal, action, subtype, target_memory_id: 'mem_001', expected_version: 0 }).success).toBe(false);
    }
    expect(updateProposalSchema.safeParse({ action: 'SKIP', subtype: 'low_value', target_memory_id: 'mem_001', expected_version: null, change_reason: 'synthetic', evidence_refs: [] }).success).toBe(false);
  });
  it('events contain a complete after snapshot and exact prior version pointer', () => {
    const event = { event_id: 'evt_001', operation_id: 'op_001', company_id: 'cmp_001', memory_id: 'mem_001', action: 'ADD', subtype: 'new', from_version: null, to_version: 1, snapshot, change_reason: 'synthetic', evidence_refs: [source], actor: { principal_id: auth.principal_id, actor_type: auth.actor_type }, changed_at: snapshot.changed_at };
    expect(memoryEventSchema.safeParse(event).success).toBe(true);
    expect(memoryEventSchema.safeParse({ ...event, action: 'SKIP', subtype: 'duplicate' }).success).toBe(false);
    expect(memoryEventSchema.safeParse({ ...event, subtype: 'refine' }).success).toBe(false);
    expect(memoryEventSchema.safeParse({ ...event, to_version: 2 }).success).toBe(false);
  });
  it('rejects user persistence and proposal/company mismatch at the boundary', () => {
    const input = { request_id: 'req_001', operation_id: 'op_001', subject: { type: 'company', id: 'cmp_001' }, auth, proposal: addProposal, retrieval_status: 'NO_MATCH' };
    expect(commitMemoryInputSchema.safeParse(input).success).toBe(true);
    expect(commitMemoryInputSchema.safeParse({ ...input, subject: { type: 'user', id: 'usr_001' } }).success).toBe(false);
    for (const retrieval_status of ['ERROR', 'PARTIAL']) expect(commitMemoryInputSchema.safeParse({ ...input, retrieval_status }).success).toBe(false);
    expect(commitMemoryInputSchema.safeParse({ ...input, subject: { type: 'company', id: 'cmp_002' } }).success).toBe(false);
    // ID existence/ownership needs Storage lookups; structural validation cannot prove it.
    expect(candidateMemorySchema.safeParse({ ...candidate, related_memory_ids: ['mem_unknown'] }).success).toBe(true);
  });
  it('distinguishes version conflicts and idempotent retries', () => {
    expect(commitMemoryResultSchema.safeParse({ request_id: 'req_001', status: 'ERROR', error: { code: 'VERSION_CONFLICT', message: 'Re-retrieve and compare', retryable: false } }).success).toBe(true);
    expect(commitMemoryResultSchema.safeParse({ request_id: 'req_001', status: 'OK', data: { operation_id: 'op_001', outcome: 'replayed', memory_id: 'mem_001', version: 1, publication: 'published', recovery: 'none' } }).success).toBe(true);
    expect(commitMemoryResultSchema.safeParse({ request_id: 'req_001', status: 'OK', data: { operation_id: 'op_001', outcome: 'skipped', version: 2 } }).success).toBe(false);
  });
  it('synthesis output is derived and cannot be committed as a memory', () => {
    const result = { request_id: 'req_001', status: 'OK', data: { company_id: 'cmp_001', generated_at: metadata.updated_at, as_of: metadata.updated_at, source_memories: [{ memory_id: 'mem_001', version: 1 }], body: 'synthetic observation', information_gaps: [] } };
    expect(companySynthesisResultSchema.safeParse(result).success).toBe(true);
    expect(candidateMemorySchema.safeParse({ ...candidate, memory_category: 'company_synthesis' }).success).toBe(false);
    expect(updateProposalSchema.safeParse({ ...addProposal, proposed_memory: { ...proposed, memory_type: 'company_synthesis' } }).success).toBe(false);
  });
});
