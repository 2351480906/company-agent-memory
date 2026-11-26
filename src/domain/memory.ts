import { z } from 'zod';
import { actorSchema, businessTimeBounds, businessTimeSchema, hashSchema, idSchema, lifecycleSchema, reportPeriodSchema, sourceRefsSchema, utcSchema, verificationSchema } from './primitives.js';
import { categoryTopics, contractPolicySchema, memoryCategorySchema, memoryTypeSchema, pendingPolicy, type ContractPolicy } from './taxonomy.js';

const contentShape = {
  memory_category: memoryCategorySchema, memory_type: memoryTypeSchema, topic_key: z.string().min(1),
  title: z.string().trim().min(1), subject_key: idSchema.nullable().optional(), source_refs: sourceRefsSchema,
  effective_from: businessTimeSchema.nullable().optional(), effective_to: businessTimeSchema.nullable().optional(),
  report_periods: z.array(reportPeriodSchema).refine((items) => new Set(items).size === items.length, 'Duplicate periods').optional(),
  event_time: businessTimeSchema.nullable().optional(), work_time: businessTimeSchema.nullable().optional(),
  related_memory_ids: z.array(idSchema).refine((items) => new Set(items).size === items.length, 'Duplicate related IDs').default([]),
};
const stateShape = { tracking_status: z.string().min(1).nullable().optional(), status_as_of: businessTimeSchema.nullable().optional(), risk_status: z.string().min(1).nullable().optional() };
const metadataShape = {
  ...contentShape, ...stateShape, memory_id: idSchema, company_id: idSchema, version: z.number().int().positive(),
  lifecycle_status: lifecycleSchema, verification_status: verificationSchema, created_at: utcSchema, updated_at: utcSchema,
};
type Content = z.infer<z.ZodObject<typeof contentShape>>;
type States = { tracking_status?: string | null | undefined; status_as_of?: string | null | undefined; risk_status?: string | null | undefined };

function checkSourceMarkers(value: { body: string; source_refs: Content['source_refs'] }, context: z.RefinementCtx) {
  for (const match of value.body.matchAll(/\[S(\d+)\]/g)) {
    const index = Number(match[1]);
    if (!Number.isSafeInteger(index) || index < 1 || index > value.source_refs.length || String(index) !== match[1]) {
      context.addIssue({ code: 'custom', path: ['body'], message: 'Source marker must reference the 1-based source_refs entry' });
    }
  }
}

export function createMemorySchemas(configuration: ContractPolicy = pendingPolicy) {
  const policy = contractPolicySchema.parse(configuration);
  function check(value: Content & States, context: z.RefinementCtx) {
    const fail = (field: string, message: string) => context.addIssue({ code: 'custom', path: [field], message });
    const category = value.memory_category;
    const allowedTopics: readonly string[] = category === 'tracking_issue' ? policy.tracking_topics : categoryTopics[category];
    if (!allowedTopics.includes(value.topic_key)) fail('topic_key', category === 'tracking_issue' ? 'CONTRACT_DECISION_PENDING or invalid tracking topic' : 'Topic does not belong to category');
    const validType = category === 'tracking_issue'
      ? value.memory_type === 'regulatory_issue' || (value.memory_type === 'risk' && policy.independent_risk_enabled)
      : value.memory_type === ({ company_profile: 'company_fact', financial_characteristics: 'company_fact', major_event: 'event', review_record: 'review_record' } as const)[category];
    if (!validType) fail('memory_type', 'Category/type mapping invalid or pending approval');
    if (value.risk_status != null && (value.memory_type !== 'risk' || !policy.risk_statuses.includes(value.risk_status))) fail('risk_status', 'Risk state inapplicable or pending approval');
    if (value.tracking_status != null && (category !== 'tracking_issue' || !policy.tracking_statuses.includes(value.tracking_status))) fail('tracking_status', 'Tracking state inapplicable or pending approval');
    if (value.status_as_of != null && (category !== 'tracking_issue' || value.tracking_status == null)) fail('status_as_of', 'Requires an applicable tracking status');
    if (value.tracking_status != null && value.status_as_of == null) fail('status_as_of', 'Tracking observation time required');
    if (value.event_time != null && category !== 'major_event') fail('event_time', 'Event time only applies to major events');
    if (value.work_time != null && category !== 'review_record') fail('work_time', 'Work time only applies to review records');
    if ((value.effective_from != null || value.effective_to != null) && category !== 'company_profile') fail('effective_from', 'Effective interval only applies to profile memories');
    if (value.effective_from && value.effective_to && businessTimeSchema.safeParse(value.effective_from).success && businessTimeSchema.safeParse(value.effective_to).success && businessTimeBounds(value.effective_from).start >= businessTimeBounds(value.effective_to).end) fail('effective_to', 'Reversed effective interval');
  }
  const body = z.string().refine((text) => text.trim().length > 0, 'Body cannot be blank')
    .refine((text) => !text.trimStart().startsWith('---'), 'Body cannot contain frontmatter');
  const suggestionShape = { verification_status: verificationSchema.optional(), ...stateShape, reason: z.string().min(1), evidence_refs: sourceRefsSchema };
  const statusSuggestions = (origin: 'extraction' | 'update') => z.object({ ...suggestionShape, origin: z.literal(origin) }).strict()
    .refine((value) => value.verification_status != null || value.tracking_status != null || value.risk_status != null, 'At least one non-null state observation required')
    .refine((value) => value.tracking_status !== null && value.risk_status !== null, 'Null is metadata absence, not a proposed state clearing operation');
  function checkSuggestion(value: Content, suggestion: z.infer<ReturnType<typeof statusSuggestions>>, evidence: Content['source_refs'], context: z.RefinementCtx) {
    check({ ...value, ...suggestion }, context);
    const refs = new Set(evidence.map(ref => JSON.stringify(ref)));
    if (suggestion.evidence_refs.some(ref => !refs.has(JSON.stringify(ref)))) context.addIssue({ code: 'custom', message: 'Status evidence must be a subset of parent evidence' });
  }
  const proposedMemorySchema = z.object({ ...contentShape, body }).strict().superRefine(check).superRefine(checkSourceMarkers);
  const candidateMemorySchema = z.object({ ...contentShape, body, candidate_id: idSchema, company_id: idSchema, status_suggestions: statusSuggestions('extraction').optional() }).strict()
    .superRefine(check).superRefine(checkSourceMarkers).superRefine((value, context) => {
      if (value.status_suggestions) checkSuggestion(value, value.status_suggestions, value.source_refs, context);
    });
  const memoryMetadataSchema = z.object(metadataShape).strict().superRefine((value, context) => {
    check(value, context);
    if (value.created_at > value.updated_at) context.addIssue({ code: 'custom', path: ['updated_at'], message: 'Publication predates creation' });
    if (value.related_memory_ids.includes(value.memory_id)) context.addIssue({ code: 'custom', path: ['related_memory_ids'], message: 'Self reference forbidden' });
  });
  const historicalSnapshotSchema = z.object({
    memory_id: idSchema, version: z.number().int().positive(), changed_at: utcSchema,
    metadata: memoryMetadataSchema, body, content_hash: hashSchema,
  }).strict().superRefine((value, context) => {
    checkSourceMarkers({ body: value.body, source_refs: value.metadata.source_refs }, context);
    if (value.memory_id !== value.metadata.memory_id || value.version !== value.metadata.version || value.changed_at !== value.metadata.updated_at) context.addIssue({ code: 'custom', message: 'Snapshot ID, version and publication time must match metadata' });
  });
  const memoryHitSchema = z.object({
    metadata: memoryMetadataSchema, body, match_reason: z.array(z.string().min(1)),
    scores: z.object({ cosine: z.number().min(-1).max(1).optional(), bm25: z.number().optional(), rrf: z.number().nonnegative().optional(), rerank: z.number().optional() }).strict().optional(),
  }).strict().superRefine((value, context) => checkSourceMarkers({ body: value.body, source_refs: value.metadata.source_refs }, context));
  const commonProposal = { change_reason: z.string().min(1), evidence_refs: sourceRefsSchema };
  const target = { target_memory_id: idSchema, expected_version: z.number().int().positive() };
  const updateProposalSchema = z.discriminatedUnion('action', [
    z.object({ ...commonProposal, action: z.literal('ADD'), subtype: z.literal('new'), target_memory_id: z.null(), expected_version: z.null(), proposed_memory: proposedMemorySchema, status_suggestions: statusSuggestions('update').optional() }).strict(),
    z.object({ ...commonProposal, ...target, action: z.literal('UPDATE'), subtype: z.enum(['corroborate', 'refine', 'evolve', 'correct', 'status_change']), proposed_memory: proposedMemorySchema, status_suggestions: statusSuggestions('update').optional() }).strict(),
    z.object({ ...commonProposal, ...target, action: z.literal('FLAG_DISPUTE'), subtype: z.literal('conflict'), proposed_memory: proposedMemorySchema }).strict(),
    z.object({ ...commonProposal, ...target, action: z.literal('INVALIDATE'), subtype: z.literal('invalid') }).strict(),
    z.object({ action: z.literal('SKIP'), subtype: z.enum(['duplicate', 'low_value']), target_memory_id: idSchema.nullable(), expected_version: z.number().int().positive().nullable(), change_reason: z.string().min(1), evidence_refs: z.array(sourceRefsSchema.element) }).strict()
      .refine((value) => (value.target_memory_id === null) === (value.expected_version === null), 'SKIP target and expected version must both be present or null'),
  ]).superRefine((value, context) => {
    if ('status_suggestions' in value && value.status_suggestions) {
      checkSuggestion(value.proposed_memory, value.status_suggestions, value.evidence_refs, context);
      checkSuggestion(value.proposed_memory, value.status_suggestions, value.proposed_memory.source_refs, context);
    }
    if (value.action === 'UPDATE' && value.subtype === 'status_change' && value.proposed_memory.memory_category !== 'tracking_issue') context.addIssue({ code: 'custom', message: 'status_change only applies to tracking/risk memories' });
  });
  const memoryEventSchema = z.object({
    event_id: idSchema, operation_id: idSchema, company_id: idSchema, memory_id: idSchema,
    action: z.enum(['ADD', 'UPDATE', 'FLAG_DISPUTE', 'INVALIDATE']),
    subtype: z.enum(['new', 'corroborate', 'refine', 'evolve', 'correct', 'status_change', 'conflict', 'invalid']),
    from_version: z.number().int().positive().nullable(), to_version: z.number().int().positive(),
    snapshot: historicalSnapshotSchema, change_reason: z.string().min(1), evidence_refs: sourceRefsSchema,
    actor: actorSchema, changed_at: utcSchema,
  }).strict().superRefine((value, context) => {
    const validSubtype = value.action === 'ADD' ? value.subtype === 'new' : value.action === 'FLAG_DISPUTE' ? value.subtype === 'conflict' : value.action === 'INVALIDATE' ? value.subtype === 'invalid' : ['corroborate', 'refine', 'evolve', 'correct', 'status_change'].includes(value.subtype);
    const validVersion = value.action === 'ADD' ? value.from_version === null && value.to_version === 1 : value.from_version !== null && value.to_version === value.from_version + 1;
    if (!validSubtype || !validVersion) context.addIssue({ code: 'custom', message: 'Invalid event action/subtype/version pairing' });
    if (value.action === 'UPDATE' && value.subtype === 'status_change' && value.snapshot.metadata.memory_category !== 'tracking_issue') context.addIssue({ code: 'custom', message: 'status_change event only applies to tracking/risk memories' });
    if (value.snapshot.memory_id !== value.memory_id || value.snapshot.version !== value.to_version || value.snapshot.changed_at !== value.changed_at || value.snapshot.metadata.company_id !== value.company_id) context.addIssue({ code: 'custom', message: 'Event and snapshot identity mismatch' });
    if (value.action === 'FLAG_DISPUTE' && value.snapshot.metadata.verification_status !== 'disputed') context.addIssue({ code: 'custom', message: 'Dispute event requires disputed snapshot' });
    if (value.action === 'INVALIDATE' && value.snapshot.metadata.lifecycle_status !== 'invalidated') context.addIssue({ code: 'custom', message: 'Invalidate event requires invalidated snapshot' });
  });
  return { candidateMemorySchema, proposedMemorySchema, memoryMetadataSchema, memoryHitSchema, historicalSnapshotSchema, updateProposalSchema, memoryEventSchema };
}
export const memorySchemas = createMemorySchemas();
export const { candidateMemorySchema, memoryMetadataSchema, memoryHitSchema, historicalSnapshotSchema, updateProposalSchema, memoryEventSchema } = memorySchemas;
export type CandidateMemory = z.infer<typeof candidateMemorySchema>;
export type UpdateProposal = z.infer<typeof updateProposalSchema>;
export type MemoryMetadata = z.infer<typeof memoryMetadataSchema>;
export type MemoryHit = z.infer<typeof memoryHitSchema>;
export type HistoricalSnapshot = z.infer<typeof historicalSnapshotSchema>;
export type MemoryEvent = z.infer<typeof memoryEventSchema>;
