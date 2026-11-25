import { describe, expect, it } from 'vitest';
import { candidateMemorySchema, subjectSchema } from '../../src/domain/contracts.js';

const candidate = {
  candidate_id: 'cand_001',
  company_id: 'cmp_001',
  memory_type: 'company_summary',
  topic_key: 'main_business',
  title: '主营业务',
  body: '公司主要从事制造业务。[S1]',
  claims: [{
    text: '公司主要从事制造业务。',
    claim_kind: 'fact',
    source_refs: [{ type: 'document_chunk', document_id: 'doc_001', chunk_id: 'chk_001' }],
    evidence_quote: '公司主要从事制造业务',
  }],
  source_refs: [{ type: 'document_chunk', document_id: 'doc_001', chunk_id: 'chk_001' }],
};

describe('shared domain contracts', () => {
  it('accepts a sourced candidate using the fixed topic dictionary', () => {
    expect(candidateMemorySchema.safeParse(candidate).success).toBe(true);
  });

  it('rejects candidates with an unknown topic or no evidence', () => {
    expect(candidateMemorySchema.safeParse({ ...candidate, topic_key: 'made_up' }).success).toBe(false);
    expect(candidateMemorySchema.safeParse({ ...candidate, claims: [] }).success).toBe(false);
  });

  it('accepts the reserved user subject type without implementing user memory', () => {
    expect(subjectSchema.parse({ type: 'user', id: 'usr_001' })).toEqual({ type: 'user', id: 'usr_001' });
  });
});

