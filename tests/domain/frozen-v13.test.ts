import { describe, expect, it } from 'vitest';
import * as c from '../../src/domain/contracts.js';
import { candidate, metadata, source } from '../fixtures/contracts.js';

const topics = ['regulatory_attention', 'financial_accounting_followup', 'business_operation_followup', 'legal_compliance_followup', 'commitment_rectification', 'major_project_followup', 'other_tracking'];
const tracking = ['pending', 'in_progress', 'waiting', 'monitoring', 'completed', 'terminated', 'unknown'];
const risks = ['identified', 'under_review', 'resolved', 'not_substantiated'];
const tracked = { ...metadata, memory_category: 'tracking_issue', memory_type: 'regulatory_issue', topic_key: topics[0] };

describe('frozen V1.3 default exports', () => {
  it('exports version 1.3.0 and all 41 approved topics', () => {
    expect(c.contractVersion).toBe('1.3.0');
    expect(c.topicKeys).toHaveLength(41);
    expect(new Set(c.topicKeys).size).toBe(41);
    for (const topic of topics) expect(c.topicKeySchema.safeParse(topic).success).toBe(true);
    expect(c.topicKeySchema.safeParse('invented').success).toBe(false);
  });
  it.each(topics)('uses the formal policy in every default factory and export: %s', topic => {
    const value = { ...candidate, memory_category: 'tracking_issue', memory_type: 'regulatory_issue', topic_key: topic };
    for (const schemas of [c.memorySchemas, c.contracts, c.createMemorySchemas(), c.createContractSchemas()]) {
      expect(schemas.candidateMemorySchema.safeParse(value).success).toBe(true);
      expect(schemas.candidateMemorySchema.safeParse({ ...value, memory_type: 'risk' }).success).toBe(true);
      expect(schemas.candidateMemorySchema.safeParse({ ...value, memory_type: 'event' }).success).toBe(false);
    }
    const filter = { mode: 'read', company_id: 'cmp_001', query_text: '', hard_filters: { company_id: 'cmp_001' }, conditional_filters: { topic_keys: [topic] }, soft_filters: {}, condition_origins: [{ field: 'topic_keys', origin: 'user', explicit: true }], as_of: null, read_scope: 'focused' };
    for (const schema of [c.retrievalFilterSchema, c.contracts.retrievalFilterSchema, c.createContractSchemas().retrievalFilterSchema]) expect(schema.safeParse(filter).success).toBe(true);
  });
  it.each(tracking)('accepts tracking %s only with applicable category and observation date', tracking_status => {
    expect(c.memoryMetadataSchema.safeParse({ ...tracked, tracking_status, status_as_of: '2026-11-26' }).success).toBe(true);
    expect(c.memoryMetadataSchema.safeParse({ ...tracked, tracking_status }).success).toBe(false);
    expect(c.memoryMetadataSchema.safeParse({ ...metadata, tracking_status, status_as_of: '2026-11-26' }).success).toBe(false);
    expect(c.candidateMemorySchema.safeParse({ ...candidate, memory_category: 'tracking_issue', memory_type: 'regulatory_issue', topic_key: topics[0], status_suggestions: { origin: 'extraction', tracking_status, status_as_of: '2026', reason: 'synthetic observation', evidence_refs: [source] } }).success).toBe(true);
  });
  it.each(risks)('accepts risk %s only on independent risk', risk_status => {
    expect(c.memoryMetadataSchema.safeParse({ ...tracked, memory_type: 'risk', risk_status }).success).toBe(true);
    expect(c.memoryMetadataSchema.safeParse({ ...tracked, risk_status }).success).toBe(false);
  });
  it('retains explicit pending mode and rejects unapproved state values', () => {
    const value = { ...candidate, memory_category: 'tracking_issue', memory_type: 'risk', topic_key: topics[0] };
    expect(c.createContractSchemas(c.pendingPolicy).candidateMemorySchema.safeParse(value).success).toBe(false);
    expect(c.memoryMetadataSchema.safeParse({ ...tracked, tracking_status: 'invented', status_as_of: '2026' }).success).toBe(false);
    expect(c.memoryMetadataSchema.safeParse({ ...tracked, memory_type: 'risk', risk_status: 'invented' }).success).toBe(false);
    expect(c.memoryMetadataSchema.safeParse({ ...tracked, tracking_status: null }).success).toBe(true);
  });
});
