export const source = { type: 'document_chunk' as const, document_id: 'doc_001', chunk_id: 'chk_001' };
export const candidate = {
  candidate_id: 'cand_001', company_id: 'cmp_001', memory_category: 'company_profile' as const,
  memory_type: 'company_fact' as const, topic_key: 'main_business', title: '主营业务',
  body: '【synthetic】企业主营机器人业务。[S1]', source_refs: [source], related_memory_ids: [],
};
export const auth = { principal_id: 'agent_001', actor_type: 'system' as const, authorized_company_ids: ['cmp_001'], capabilities: ['read' as const, 'write' as const] };
export const metadata = {
  company_id: 'cmp_001', memory_id: 'mem_001', memory_category: 'company_profile' as const,
  memory_type: 'company_fact' as const, topic_key: 'main_business', title: '主营业务',
  source_refs: [source], related_memory_ids: [], version: 1,
  lifecycle_status: 'active' as const, verification_status: 'pending' as const,
  created_at: '2026-11-26T00:00:00.000Z', updated_at: '2026-11-26T00:00:00.000Z',
};
export const snapshot = {
  memory_id: 'mem_001', version: 1, changed_at: metadata.updated_at,
  metadata, body: candidate.body, content_hash: 'a'.repeat(64),
};
export const proposed = {
  memory_category: candidate.memory_category, memory_type: candidate.memory_type, topic_key: candidate.topic_key,
  title: candidate.title, body: candidate.body, source_refs: candidate.source_refs, related_memory_ids: [],
};
export const addProposal = { action: 'ADD' as const, subtype: 'new' as const, target_memory_id: null, expected_version: null, proposed_memory: proposed, change_reason: 'synthetic fixture', evidence_refs: [source] };
