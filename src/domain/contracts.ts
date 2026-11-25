import { z } from 'zod';

export const topicKeys = [
  'identity',
  'ownership',
  'main_business',
  'products_services',
  'business_model',
  'industry_position',
  'business_partners',
  'competitive_advantage',
  'organization',
  'financial_characteristics',
  'strategy',
  'major_changes',
] as const;

export const memoryTypes = ['company_fact', 'company_summary', 'company_event'] as const;

export const sourceRefSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('document_chunk'), document_id: z.string().min(1), chunk_id: z.string().min(1) }).strict(),
  z.object({ type: z.literal('context_message'), context_id: z.string().min(1), message_id: z.string().min(1) }).strict(),
]);

export const subjectSchema = z.object({ type: z.enum(['company', 'user']), id: z.string().min(1) }).strict();

export const claimSchema = z.object({
  text: z.string().min(1),
  claim_kind: z.enum(['fact', 'company_claim', 'external_opinion', 'user_claim', 'plan']),
  attribute_key: z.string().nullable().optional(),
  source_refs: z.array(sourceRefSchema).min(1),
  evidence_quote: z.string().min(1),
}).strict();

export const candidateMemorySchema = z.object({
  candidate_id: z.string().min(1),
  company_id: z.string().min(1),
  memory_type: z.enum(memoryTypes),
  topic_key: z.enum(topicKeys),
  subject_key: z.string().nullable().optional(),
  title: z.string().min(1),
  body: z.string().min(1),
  claims: z.array(claimSchema).min(1),
  report_period: z.string().nullable().optional(),
  event_time: z.string().nullable().optional(),
  source_refs: z.array(sourceRefSchema).min(1),
}).strict();

export const resultStatuses = [
  'OK', 'NO_MATCH', 'PARTIAL', 'ERROR', 'INVALID_INPUT', 'FORBIDDEN', 'UNSUPPORTED_SUBJECT',
] as const;

export const memoryHitSchema = z.object({
  memory_id: z.string(),
  company_id: z.string(),
  version: z.number().int().positive(),
  title: z.string(),
  topic_key: z.enum(topicKeys),
  body: z.string(),
  lifecycle_status: z.enum(['active', 'invalidated']),
  verification_status: z.enum(['verified', 'unverified', 'disputed']),
  source_refs: z.array(sourceRefSchema),
  match_reason: z.array(z.string()),
  scores: z.object({ cosine: z.number().optional(), bm25: z.number().optional(), rrf: z.number().optional(), rerank: z.number().optional() }).optional(),
}).strict();

export const historicalSnapshotSchema = z.object({
  memory_id: z.string(),
  version: z.number().int().positive(),
  changed_at: z.string(),
  metadata: z.record(z.string(), z.unknown()),
  body: z.string(),
}).strict();

export const retrievalResultSchema = z.object({
  status: z.enum(resultStatuses),
  hits: z.array(memoryHitSchema),
  history: z.array(historicalSnapshotSchema).optional(),
  evidence: z.array(z.unknown()).optional(),
  diagnostics: z.object({
    candidate_count: z.number().int().nonnegative(),
    fallback_steps: z.array(z.string()),
    warnings: z.array(z.string()),
  }).strict(),
}).strict();

export type Subject = z.infer<typeof subjectSchema>;
export type SourceRef = z.infer<typeof sourceRefSchema>;
export type CandidateMemory = z.infer<typeof candidateMemorySchema>;
export type MemoryHit = z.infer<typeof memoryHitSchema>;
export type HistoricalSnapshot = z.infer<typeof historicalSnapshotSchema>;
export type RetrievalResult = z.infer<typeof retrievalResultSchema>;

