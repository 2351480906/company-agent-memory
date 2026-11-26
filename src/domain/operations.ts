import { z } from 'zod';
import { authContextSchema, businessTimeBounds, businessTimeSchema, diagnosticsSchema, hashSchema, idSchema, lifecycleSchema, memoryRefSchema, relativePathSchema, reportPeriodSchema, resultSchema, sourceRefSchema, subjectSchema, utcSchema, verificationSchema } from './primitives.js';
import { categoryTopics, contractPolicySchema, memoryCategorySchema, memoryTypeSchema, pendingPolicy, topicKeys, type ContractPolicy } from './taxonomy.js';
import { createMemorySchemas } from './memory.js';

const requestShape = { request_id: idSchema, subject: subjectSchema, auth: authContextSchema };
const companySubject = z.object({ type: z.literal('company'), id: idSchema }).strict();
const businessFiltersSchema = z.object({
  memory_ids: z.array(idSchema).optional(), memory_categories: z.array(memoryCategorySchema).optional(),
  memory_types: z.array(memoryTypeSchema).optional(), topic_keys: z.array(z.string().min(1)).optional(),
  subject_keys: z.array(idSchema).optional(), lifecycle_status: z.array(lifecycleSchema).optional(),
  verification_status: z.array(verificationSchema).optional(), report_periods: z.array(reportPeriodSchema).optional(),
  event_from: businessTimeSchema.optional(), event_to: businessTimeSchema.optional(),
  tracking_status: z.array(z.string().min(1)).optional(), risk_status: z.array(z.string().min(1)).optional(),
}).strict();
function createRetrievalFilterSchema(policy: ContractPolicy) { return z.object({
  mode: z.enum(['read', 'update']), company_id: idSchema, query_text: z.string(),
  hard_filters: z.object({ company_id: idSchema }).strict(),
  conditional_filters: businessFiltersSchema,
  soft_filters: businessFiltersSchema,
  condition_origins: z.array(z.object({ field: z.enum(['memory_ids', 'memory_categories', 'memory_types', 'topic_keys', 'subject_keys', 'lifecycle_status', 'verification_status', 'report_periods', 'event_from', 'event_to', 'tracking_status', 'risk_status']), origin: z.enum(['business', 'user', 'rule', 'model']), explicit: z.boolean() }).strict()),
  as_of: utcSchema.nullable(), read_scope: z.enum(['focused', 'profile', 'history', 'synthesis']),
}).strict().superRefine((value, context) => {
  if (value.company_id !== value.hard_filters.company_id) context.addIssue({ code: 'custom', message: 'Hard company filter mismatch' });
  for (const filter of [value.conditional_filters, value.soft_filters]) {
    for (const topic of filter.topic_keys ?? []) if (![...topicKeys, ...policy.tracking_topics].includes(topic)) context.addIssue({ code: 'custom', message: 'Unknown or unapproved query topic' });
    for (const state of filter.tracking_status ?? []) if (!policy.tracking_statuses.includes(state)) context.addIssue({ code: 'custom', message: 'Tracking status decision pending' });
    for (const state of filter.risk_status ?? []) if (!policy.risk_statuses.includes(state)) context.addIssue({ code: 'custom', message: 'Risk status decision pending' });
    if (filter.event_from && filter.event_to && businessTimeSchema.safeParse(filter.event_from).success && businessTimeSchema.safeParse(filter.event_to).success && businessTimeBounds(filter.event_from).start >= businessTimeBounds(filter.event_to).end) context.addIssue({ code: 'custom', message: 'Reversed event interval' });
    if (filter.memory_categories?.length && filter.topic_keys?.some((topic) => !filter.memory_categories!.some((category) => (category === 'tracking_issue' ? policy.tracking_topics : categoryTopics[category] as readonly string[]).includes(topic)))) context.addIssue({ code: 'custom', message: 'Query topic/category conflict' });
  }
}); }
export const retrievalFilterSchema = createRetrievalFilterSchema(pendingPolicy);

export const sourceEvidenceSchema = z.object({
  ref: sourceRefSchema, company_id: idSchema, available_at: utcSchema,
  text: z.string().min(1), relative_path: relativePathSchema,
  page: z.number().int().positive().nullable(), section: z.string().nullable(),
}).strict();
export const sourceResolutionSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('FOUND'), evidence: sourceEvidenceSchema }).strict(),
  z.object({ status: z.enum(['MISSING', 'UNAVAILABLE_AS_OF']), ref: sourceRefSchema, reason: z.string().min(1) }).strict(),
]);
const derivedShape = { company_id: idSchema, generated_at: utcSchema, as_of: utcSchema.nullable(), source_memories: z.array(memoryRefSchema), body: z.string().min(1), information_gaps: z.array(z.string()) };
export const companyProfileResultSchema = resultSchema(z.object({ ...derivedShape, stale: z.boolean() }).strict());
export const companySynthesisResultSchema = resultSchema(z.object({ ...derivedShape, source_memories: z.array(memoryRefSchema).min(1) }).strict());

export function createContractSchemas(configuration: ContractPolicy = pendingPolicy) {
  const policy = contractPolicySchema.parse(configuration);
  const memory = createMemorySchemas(policy);
  const filterSchema = createRetrievalFilterSchema(policy);
  const retrievalDataSchema = z.object({ hits: z.array(memory.memoryHitSchema), history: z.array(memory.historicalSnapshotSchema), evidence: z.array(sourceEvidenceSchema), diagnostics: diagnosticsSchema }).strict();
  const retrievalResultSchema = resultSchema(retrievalDataSchema);
  const commitMemoryInputSchema = z.object({
    request_id: idSchema, operation_id: idSchema, subject: companySubject, auth: authContextSchema,
    proposal: memory.updateProposalSchema, retrieval_status: z.enum(['OK', 'NO_MATCH', 'PARTIAL', 'ERROR']),
  }).strict().superRefine((value, context) => {
    if (!value.auth.authorized_company_ids.includes(value.subject.id) || !value.auth.capabilities.includes('write')) context.addIssue({ code: 'custom', message: 'FORBIDDEN' });
    if (value.proposal.action === 'ADD' && ['ERROR', 'PARTIAL'].includes(value.retrieval_status)) context.addIssue({ code: 'custom', message: 'Retrieval failure cannot authorize ADD' });
  });
  const committed = { operation_id: idSchema, memory_id: idSchema, version: z.number().int().positive() };
  const commitMemoryResultSchema = resultSchema(z.discriminatedUnion('outcome', [
    z.object({ ...committed, outcome: z.literal('committed') }).strict(),
    z.object({ ...committed, outcome: z.literal('replayed') }).strict(),
    z.object({ operation_id: idSchema, outcome: z.literal('skipped') }).strict(),
  ]));

  const ingestDocumentInputSchema = z.object({ ...requestShape, operation_id: idSchema,
    file: z.object({ filename: z.string().min(1), content: z.instanceof(Uint8Array), sha256: hashSchema }).strict(),
    metadata: z.object({ document_type: z.enum(['annual_report', 'prospectus', 'inquiry_letter', 'company_reply', 'disclosure_material', 'review_material', 'research_report', 'basic_info', 'other']), published_at: utcSchema.nullable(), report_period: reportPeriodSchema.nullable() }).strict(),
  }).strict();
  const ingestDocumentResultSchema = resultSchema(z.object({ document_id: idSchema, chunk_ids: z.array(idSchema), parse_status: z.enum(['pending', 'completed', 'failed']), parse_error: z.string().nullable(), reused: z.boolean() }).strict());
  const appendContextInputSchema = z.object({ ...requestShape, operation_id: idSchema, session_id: idSchema,
    context_id: idSchema.optional(), source_type: z.enum(['real_conversation', 'synthetic_conversation', 'research_record']),
    messages: z.array(z.object({ message_id: idSchema, role: z.enum(['user', 'assistant', 'system', 'tool']), body: z.string().min(1), source_refs: z.array(sourceRefSchema), occurred_at: utcSchema }).strict()).min(1),
  }).strict();
  const appendContextResultSchema = resultSchema(z.object({ context_id: idSchema, message_ids: z.array(idSchema).min(1), reused: z.boolean() }).strict());
  const getMemoryInputSchema = z.object({ ...requestShape, memory_id: idSchema, version: z.number().int().positive().optional(), as_of: utcSchema.nullable().optional() }).strict()
    .refine((value) => !(value.version && value.as_of), 'Select exact version or as_of, not both');
  const getMemoryResultSchema = resultSchema(z.object({ snapshot: memory.historicalSnapshotSchema, is_current: z.boolean() }).strict());
  const resolveSourcesInputSchema = z.object({ ...requestShape, source_refs: z.array(sourceRefSchema).min(1), as_of: utcSchema.nullable() }).strict();
  const resolveSourcesResultSchema = resultSchema(z.object({ sources: z.array(sourceResolutionSchema) }).strict());
  const rebuildIndexesInputSchema = z.object({ ...requestShape, scope: z.enum(['fts', 'embeddings', 'all']) }).strict();
  const rebuildIndexesResultSchema = resultSchema(z.object({ checked: z.number().int().nonnegative(), rebuilt: z.number().int().nonnegative(), warnings: z.array(z.string()) }).strict());
  const retrieveForReadInputSchema = z.object({ ...requestShape, filter: filterSchema }).strict().refine((value) => value.filter.mode === 'read' && value.filter.company_id === value.subject.id, 'Read filter/subject mismatch');
  const retrieveForUpdateInputSchema = z.object({ ...requestShape, candidate: memory.candidateMemorySchema, target_memory_ids: z.array(idSchema), as_of: utcSchema }).strict().refine((value) => value.subject.id === value.candidate.company_id, 'Candidate/subject company mismatch');
  const buildRetrievalFilterInputSchema = z.object({ ...requestShape, query_text: z.string(), mode: z.enum(['read', 'update']), candidate: memory.candidateMemorySchema.optional(),
    explicit_conditions: businessFiltersSchema, as_of: utcSchema.nullable(), read_scope: z.enum(['focused', 'profile', 'history', 'synthesis']),
  }).strict().refine((value) => value.mode !== 'update' || (value.candidate !== undefined && value.candidate.company_id === value.subject.id), 'Update filter requires same-company candidate');
  const buildRetrievalFilterResultSchema = resultSchema(filterSchema);
  const extractCandidatesInputSchema = z.object({ ...requestShape, source_refs: z.array(sourceRefSchema).min(1) }).strict();
  const extractCandidatesResultSchema = resultSchema(z.object({ candidates: z.array(memory.candidateMemorySchema), failures: z.array(z.object({ source_ref: sourceRefSchema, stage: z.enum(['read', 'model', 'schema', 'evidence']), reason: z.string().min(1), retryable: z.boolean() }).strict()) }).strict());
  const proposeUpdateInputSchema = z.object({ ...requestShape, candidate: memory.candidateMemorySchema, retrieval: retrievalResultSchema }).strict()
    .superRefine((value, context) => {
      if (value.candidate.company_id !== value.subject.id) context.addIssue({ code: 'custom', message: 'Candidate/subject mismatch' });
      if (!['OK', 'NO_MATCH'].includes(value.retrieval.status)) context.addIssue({ code: 'custom', message: 'Incomplete/failed retrieval requires retry or review, not update decisions' });
      if ('data' in value.retrieval && value.retrieval.data.hits.some((hit) => hit.metadata.company_id !== value.subject.id)) context.addIssue({ code: 'custom', message: 'Cross-company retrieval hit' });
      if ('data' in value.retrieval && (value.retrieval.data.history.some((snapshot) => snapshot.metadata.company_id !== value.subject.id) || value.retrieval.data.evidence.some((evidence) => evidence.company_id !== value.subject.id))) context.addIssue({ code: 'custom', message: 'Cross-company historical snapshot or source evidence' });
    });
  const proposeUpdateResultSchema = resultSchema(z.object({ proposal: memory.updateProposalSchema }).strict());
  const getCompanyProfileInputSchema = z.object({ ...requestShape, as_of: utcSchema.nullable() }).strict();
  const generateCompanySynthesisInputSchema = z.object({ ...requestShape, query_text: z.string().min(1), as_of: utcSchema.nullable() }).strict();
  return { ...memory, retrievalFilterSchema: filterSchema, retrievalResultSchema, commitMemoryInputSchema, commitMemoryResultSchema, ingestDocumentInputSchema, ingestDocumentResultSchema,
    appendContextInputSchema, appendContextResultSchema, getMemoryInputSchema, getMemoryResultSchema, resolveSourcesInputSchema, resolveSourcesResultSchema,
    rebuildIndexesInputSchema, rebuildIndexesResultSchema, retrieveForReadInputSchema, retrieveForUpdateInputSchema,
    buildRetrievalFilterInputSchema, buildRetrievalFilterResultSchema, extractCandidatesInputSchema, extractCandidatesResultSchema,
    proposeUpdateInputSchema, proposeUpdateResultSchema, getCompanyProfileInputSchema, generateCompanySynthesisInputSchema };
}
export const contracts = createContractSchemas();
export const { retrievalResultSchema, commitMemoryInputSchema, commitMemoryResultSchema, ingestDocumentInputSchema, ingestDocumentResultSchema,
  appendContextInputSchema, appendContextResultSchema, getMemoryInputSchema, getMemoryResultSchema, resolveSourcesInputSchema, resolveSourcesResultSchema,
  rebuildIndexesInputSchema, rebuildIndexesResultSchema, retrieveForReadInputSchema, retrieveForUpdateInputSchema,
  buildRetrievalFilterInputSchema, buildRetrievalFilterResultSchema, extractCandidatesInputSchema, extractCandidatesResultSchema,
  proposeUpdateInputSchema, proposeUpdateResultSchema, getCompanyProfileInputSchema, generateCompanySynthesisInputSchema } = contracts;
export type RetrievalFilter = z.infer<typeof retrievalFilterSchema>;
export type RetrievalResult = z.infer<typeof retrievalResultSchema>;
export type CompanyProfileResult = z.infer<typeof companyProfileResultSchema>;
export type CompanySynthesisResult = z.infer<typeof companySynthesisResultSchema>;
export type CommitMemoryInput = z.infer<typeof commitMemoryInputSchema>;
export type CommitMemoryResult = z.infer<typeof commitMemoryResultSchema>;
export type IngestDocumentInput = z.infer<typeof ingestDocumentInputSchema>;
export type IngestDocumentResult = z.infer<typeof ingestDocumentResultSchema>;
export type AppendContextInput = z.infer<typeof appendContextInputSchema>;
export type AppendContextResult = z.infer<typeof appendContextResultSchema>;
export type GetMemoryInput = z.infer<typeof getMemoryInputSchema>;
export type GetMemoryResult = z.infer<typeof getMemoryResultSchema>;
export type ResolveSourcesInput = z.infer<typeof resolveSourcesInputSchema>;
export type ResolveSourcesResult = z.infer<typeof resolveSourcesResultSchema>;
export type RebuildIndexesInput = z.infer<typeof rebuildIndexesInputSchema>;
export type RebuildIndexesResult = z.infer<typeof rebuildIndexesResultSchema>;
export type BuildRetrievalFilterInput = z.infer<typeof buildRetrievalFilterInputSchema>;
export type BuildRetrievalFilterResult = z.infer<typeof buildRetrievalFilterResultSchema>;
export type RetrieveForReadInput = z.infer<typeof retrieveForReadInputSchema>;
export type RetrieveForUpdateInput = z.infer<typeof retrieveForUpdateInputSchema>;
export type ExtractCandidatesInput = z.infer<typeof extractCandidatesInputSchema>;
export type ExtractCandidatesResult = z.infer<typeof extractCandidatesResultSchema>;
export type ProposeUpdateInput = z.infer<typeof proposeUpdateInputSchema>;
export type ProposeUpdateResult = z.infer<typeof proposeUpdateResultSchema>;
export type GetCompanyProfileInput = z.infer<typeof getCompanyProfileInputSchema>;
export type GenerateCompanySynthesisInput = z.infer<typeof generateCompanySynthesisInputSchema>;
