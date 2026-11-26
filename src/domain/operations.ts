import { z } from 'zod';
import { authContextSchema, businessTimeBounds, businessTimeSchema, diagnosticsSchema, hashSchema, idSchema, lifecycleSchema, memoryRefSchema, relativePathSchema, reportPeriodSchema, resultSchema, sourceRefSchema, subjectSchema, utcSchema, verificationSchema } from './primitives.js';
import { categoryTopics, contractPolicySchema, memoryCategorySchema, memoryTypeSchema, formalPolicy, type ContractPolicy } from './taxonomy.js';
import { createMemorySchemas } from './memory.js';

function atomicResultSchema<T extends z.ZodType>(data: T) {
  return resultSchema(data).refine(value => value.status !== 'PARTIAL', 'Atomic port returns a complete value or an explicit failure');
}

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
function createBusinessFiltersSchema(policy: ContractPolicy) {
  return businessFiltersSchema.superRefine((filter, context) => {
    const fail = (message: string) => context.addIssue({ code: 'custom', message });
    for (const values of Object.values(filter)) if (Array.isArray(values) && (values.length === 0 || new Set(values).size !== values.length)) fail('Filter lists must be nonempty and unique');
    const tuples: { category: string; type: string; topic: string }[] = Object.entries(categoryTopics).filter(([category]) => category !== 'tracking_issue').flatMap(([category, topics]) => topics.map(topic => ({ category, type: category === 'major_event' ? 'event' : category === 'review_record' ? 'review_record' : 'company_fact', topic })));
    for (const topic of policy.tracking_topics) {
      tuples.push({ category: 'tracking_issue', type: 'regulatory_issue', topic });
      if (policy.independent_risk_enabled) tuples.push({ category: 'tracking_issue', type: 'risk', topic });
    }
    const compatible = tuples.filter(t => (!filter.memory_categories || filter.memory_categories.some(c => c === t.category)) && (!filter.memory_types || filter.memory_types.includes(t.type as z.infer<typeof memoryTypeSchema>)) && (!filter.topic_keys || filter.topic_keys.includes(t.topic)));
    if (filter.memory_categories?.some(c => !compatible.some(t => t.category === c)) || filter.memory_types?.some(type => !compatible.some(t => t.type === type)) || filter.topic_keys?.some(topic => !compatible.some(t => t.topic === topic))) fail('Query category/type/topic conflict or pending dictionary');
    for (const state of filter.tracking_status ?? []) if (!policy.tracking_statuses.includes(state)) fail('Tracking status decision pending');
    for (const state of filter.risk_status ?? []) if (!policy.risk_statuses.includes(state)) fail('Risk status decision pending');
    if (filter.tracking_status && !compatible.some(t => t.category === 'tracking_issue')) fail('Tracking filter inapplicable');
    if (filter.risk_status && !compatible.some(t => t.type === 'risk')) fail('Risk filter inapplicable');
    if (filter.event_from && filter.event_to && businessTimeSchema.safeParse(filter.event_from).success && businessTimeSchema.safeParse(filter.event_to).success && businessTimeBounds(filter.event_from).start >= businessTimeBounds(filter.event_to).end) fail('Reversed event interval');
  });
}
function createRetrievalFilterSchema(policy: ContractPolicy) { return z.object({
  mode: z.enum(['read', 'update']), company_id: idSchema, query_text: z.string(),
  hard_filters: z.object({ company_id: idSchema }).strict(),
  conditional_filters: createBusinessFiltersSchema(policy),
  soft_filters: createBusinessFiltersSchema(policy),
  condition_origins: z.array(z.object({ field: businessFiltersSchema.keyof(), origin: z.enum(['business', 'user', 'rule', 'model']), explicit: z.boolean() }).strict()),
  as_of: utcSchema.nullable(), read_scope: z.enum(['focused', 'profile', 'history', 'synthesis']),
}).strict().superRefine((value, context) => {
  const fail = (message: string) => context.addIssue({ code: 'custom', message });
  if (value.company_id !== value.hard_filters.company_id) fail('Hard company filter mismatch');
  const fields = [value.conditional_filters, value.soft_filters].flatMap(filter => Object.entries(filter).filter(([, value]) => value !== undefined).map(([field]) => field));
  if (new Set(fields).size !== fields.length) fail('A condition cannot occur in both conditional and soft filters');
  if (value.condition_origins.length !== fields.length || new Set(value.condition_origins.map(o => o.field)).size !== fields.length) fail('Exactly one provenance per actual condition required');
  if (!createBusinessFiltersSchema(policy).safeParse({ ...value.soft_filters, ...value.conditional_filters }).success) fail('Conditional and soft filters conflict; discard inferred conflicts before emitting a filter');
  for (const origin of value.condition_origins) {
    if (!fields.includes(origin.field)) fail('Provenance has no actual condition');
    if (origin.explicit && (!(origin.field in value.conditional_filters) || origin.origin === 'model')) fail('Explicit conditions cannot be soft or model invented');
  }
}); }
export const retrievalFilterSchema = createRetrievalFilterSchema(formalPolicy);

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
export const companyProfileResultSchema = resultSchema(z.object({ ...derivedShape, stale: z.boolean() }).strict())
  .refine(value => value.status !== 'OK' || !value.data.stale, 'Stale profile is PARTIAL, not complete success');
export const companySynthesisResultSchema = resultSchema(z.object({ ...derivedShape, source_memories: z.array(memoryRefSchema).min(1) }).strict());

export function createContractSchemas(configuration: ContractPolicy = formalPolicy) {
  const policy = contractPolicySchema.parse(configuration);
  const memory = createMemorySchemas(policy);
  const filterSchema = createRetrievalFilterSchema(policy);
  const retrievalDataSchema = z.object({ hits: z.array(memory.memoryHitSchema), history: z.array(memory.historicalSnapshotSchema), evidence: z.array(sourceEvidenceSchema), diagnostics: diagnosticsSchema }).strict();
  const retrievalResultSchema = resultSchema(retrievalDataSchema, retrievalDataSchema).superRefine((value, context) => {
    if (value.status === 'OK' && value.data.hits.length === 0) context.addIssue({ code: 'custom', message: 'Complete empty retrieval must be NO_MATCH' });
    if (value.status === 'NO_MATCH' && value.data && (value.data.hits.length || value.data.history.length || value.data.evidence.length)) context.addIssue({ code: 'custom', message: 'NO_MATCH must contain diagnostics and empty result arrays' });
  });
  const commitMemoryInputSchema = z.object({
    request_id: idSchema, operation_id: idSchema, subject: companySubject, auth: authContextSchema,
    proposal: memory.updateProposalSchema, retrieval_status: z.enum(['OK', 'NO_MATCH', 'PARTIAL', 'ERROR']),
  }).strict().superRefine((value, context) => {
    if (!value.auth.authorized_company_ids.includes(value.subject.id) || !value.auth.capabilities.includes('write')) context.addIssue({ code: 'custom', message: 'FORBIDDEN' });
    if (value.proposal.action === 'ADD' && ['ERROR', 'PARTIAL'].includes(value.retrieval_status)) context.addIssue({ code: 'custom', message: 'Retrieval failure cannot authorize ADD' });
  });
  const committed = { operation_id: idSchema, memory_id: idSchema, version: z.number().int().positive(), publication: z.literal('published'), recovery: z.enum(['none', 'indexes_pending']) };
  const commitMemoryResultSchema = resultSchema(z.discriminatedUnion('outcome', [
    z.object({ ...committed, outcome: z.literal('committed') }).strict(),
    z.object({ ...committed, outcome: z.literal('replayed') }).strict(),
    z.object({ operation_id: idSchema, outcome: z.literal('skipped'), replayed: z.boolean(), publication: z.literal('not_applicable') }).strict(),
  ])).superRefine((value, context) => {
    if (value.status !== 'OK' && value.status !== 'PARTIAL') return;
    const incomplete = value.data.outcome !== 'skipped' && value.data.recovery === 'indexes_pending';
    if ((value.status === 'PARTIAL') !== incomplete) context.addIssue({ code: 'custom', message: 'PARTIAL is published with indexes pending; SKIP and fully recovered receipts are OK' });
  });

  const ingestDocumentInputSchema = z.object({ ...requestShape, operation_id: idSchema,
    file: z.object({ filename: z.string().min(1), content: z.instanceof(Uint8Array), sha256: hashSchema }).strict(),
    metadata: z.object({ document_type: z.enum(['annual_report', 'prospectus', 'inquiry_letter', 'company_reply', 'disclosure_material', 'review_material', 'research_report', 'basic_info', 'other']), published_at: utcSchema.nullable(), report_period: reportPeriodSchema.nullable() }).strict(),
  }).strict();
  const ingestDocumentResultSchema = resultSchema(z.object({ document_id: idSchema, chunk_ids: z.array(idSchema), parse_status: z.enum(['pending', 'completed', 'failed']), parse_error: z.string().min(1).nullable(), reused: z.boolean() }).strict()).superRefine((value, context) => {
    if (value.status !== 'OK' && value.status !== 'PARTIAL') return;
    const data = value.data;
    if ((value.status === 'OK') !== (data.parse_status === 'completed') || (data.parse_status === 'failed') !== (data.parse_error !== null) || (data.parse_status !== 'completed' && data.chunk_ids.length > 0)) context.addIssue({ code: 'custom', message: 'Only completed parsing is OK; incomplete persisted documents are PARTIAL without usable chunks' });
  });
  const appendContextInputSchema = z.object({ ...requestShape, operation_id: idSchema, session_id: idSchema,
    context_id: idSchema.optional(), source_type: z.enum(['real_conversation', 'synthetic_conversation', 'research_record']),
    messages: z.array(z.object({ message_id: idSchema, role: z.enum(['user', 'assistant', 'system', 'tool']), body: z.string().min(1), source_refs: z.array(sourceRefSchema), occurred_at: utcSchema }).strict()).min(1),
  }).strict();
  const appendContextResultSchema = atomicResultSchema(z.object({ context_id: idSchema, message_ids: z.array(idSchema).min(1), reused: z.boolean() }).strict());
  const getMemoryInputSchema = z.object({ ...requestShape, memory_id: idSchema, version: z.number().int().positive().optional(), as_of: utcSchema.nullable().optional() }).strict()
    .refine((value) => !(value.version && value.as_of), 'Select exact version or as_of, not both');
  const getMemoryResultSchema = atomicResultSchema(z.object({ snapshot: memory.historicalSnapshotSchema, is_current: z.boolean() }).strict());
  const resolveSourcesInputSchema = z.object({ ...requestShape, source_refs: z.array(sourceRefSchema).min(1), as_of: utcSchema.nullable() }).strict();
  const resolveSourcesResultSchema = resultSchema(z.object({ sources: z.array(sourceResolutionSchema).min(1) }).strict()).superRefine((value, context) => {
    if (value.status !== 'OK' && value.status !== 'PARTIAL') return;
    const found = value.data.sources.filter(s => s.status === 'FOUND').length;
    if (found === 0 || (value.status === 'OK') !== (found === value.data.sources.length)) context.addIssue({ code: 'custom', message: 'OK requires all sources; PARTIAL requires both found and missing; all unavailable is ERROR/NO_MATCH' });
  });
  const rebuildIndexesInputSchema = z.object({ ...requestShape, scope: z.enum(['fts', 'embeddings', 'all']) }).strict();
  const rebuildIndexesResultSchema = resultSchema(z.object({ checked: z.number().int().nonnegative(), rebuilt: z.number().int().nonnegative(), warnings: z.array(z.string().min(1)) }).strict()).superRefine((value, context) => {
    if (value.status !== 'OK' && value.status !== 'PARTIAL') return;
    if (value.data.rebuilt > value.data.checked || (value.status === 'PARTIAL') !== (value.data.warnings.length > 0)) context.addIssue({ code: 'custom', message: 'Index counts/warnings must agree with completion status' });
  });
  const retrieveForReadInputSchema = z.object({ ...requestShape, filter: filterSchema }).strict().refine((value) => value.filter.mode === 'read' && value.filter.company_id === value.subject.id, 'Read filter/subject mismatch');
  const retrieveForUpdateInputSchema = z.object({ ...requestShape, candidate: memory.candidateMemorySchema, target_memory_ids: z.array(idSchema), as_of: utcSchema }).strict().refine((value) => value.subject.id === value.candidate.company_id, 'Candidate/subject company mismatch');
  const buildRetrievalFilterInputSchema = z.object({ ...requestShape, query_text: z.string(), mode: z.enum(['read', 'update']), candidate: memory.candidateMemorySchema.optional(),
    explicit_conditions: createBusinessFiltersSchema(policy), as_of: utcSchema.nullable(), read_scope: z.enum(['focused', 'profile', 'history', 'synthesis']),
  }).strict().refine((value) => value.mode !== 'update' || (value.candidate !== undefined && value.candidate.company_id === value.subject.id), 'Update filter requires same-company candidate');
  const buildRetrievalFilterResultSchema = atomicResultSchema(filterSchema);
  const extractCandidatesInputSchema = z.object({ ...requestShape, source_refs: z.array(sourceRefSchema).min(1) }).strict();
  const extractCandidatesResultSchema = resultSchema(z.object({ candidates: z.array(memory.candidateMemorySchema), failures: z.array(z.object({ source_ref: sourceRefSchema, stage: z.enum(['read', 'model', 'schema', 'evidence']), reason: z.string().min(1), retryable: z.boolean() }).strict()) }).strict()).superRefine((value, context) => {
    if (value.status !== 'OK' && value.status !== 'PARTIAL') return;
    if ((value.status === 'OK') !== (value.data.failures.length === 0) || (value.status === 'PARTIAL' && value.data.candidates.length === 0)) context.addIssue({ code: 'custom', message: 'OK cannot contain failures; PARTIAL requires candidates and failures; all failed is ERROR' });
  });
  const proposeUpdateInputSchema = z.object({ ...requestShape, candidate: memory.candidateMemorySchema, retrieval: retrievalResultSchema }).strict()
    .superRefine((value, context) => {
      if (value.candidate.company_id !== value.subject.id) context.addIssue({ code: 'custom', message: 'Candidate/subject mismatch' });
      if (!['OK', 'NO_MATCH'].includes(value.retrieval.status)) context.addIssue({ code: 'custom', message: 'Incomplete/failed retrieval requires retry or review, not update decisions' });
      if ('data' in value.retrieval && value.retrieval.data && value.retrieval.data.hits.some((hit) => hit.metadata.company_id !== value.subject.id)) context.addIssue({ code: 'custom', message: 'Cross-company retrieval hit' });
      if ('data' in value.retrieval && value.retrieval.data && (value.retrieval.data.history.some((snapshot) => snapshot.metadata.company_id !== value.subject.id) || value.retrieval.data.evidence.some((evidence) => evidence.company_id !== value.subject.id))) context.addIssue({ code: 'custom', message: 'Cross-company historical snapshot or source evidence' });
    });
  const proposeUpdateResultSchema = atomicResultSchema(z.object({ proposal: memory.updateProposalSchema }).strict());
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
