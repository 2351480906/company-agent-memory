/**
 * Memory Update LLM 原始决策输出校验层（对齐 Memory_Update_JSON_Schema_V1.0 与冻结 1.3.0 D01/D02/时间精度规则）。
 * 模型输出属于不可信数据，不接受模型提供的版本、企业归属、正式生命周期或正式核验状态。
 * 最终输出须经 adapter.ts 确定性转换并通过 src/domain 中的冻结 updateProposalSchema 兜底校验。
 */
import { z } from 'zod';
import {
  businessTimeSchema,
  idSchema,
  reportPeriodSchema,
  verificationSchema,
} from '../domain/primitives.js';
import { riskStatusSchema, trackingStatusSchema } from '../domain/taxonomy.js';

const nonEmptyString = z.string().trim().min(1);
const nullableDatePrecision = businessTimeSchema.nullable();

const ISO_DATETIME_REGEX =
  /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

/**
 * work_time 仅接受合法业务日期精度（YYYY / YYYY-MM / YYYY-MM-DD）或严格 ISO 8601 日期时间（含合法时分秒与时区范围），
 * 拒绝自然语言与非法公历/时钟时间，避免静默截断精度。
 */
export function parseStrictWorkTimeDate(value: string): string | null {
  const trimmed = value.trim();
  if (businessTimeSchema.safeParse(trimmed).success) return trimmed;
  const isoMatch = ISO_DATETIME_REGEX.exec(trimmed);
  if (
    isoMatch?.[1] !== undefined &&
    businessTimeSchema.safeParse(isoMatch[1]).success &&
    Number.isFinite(Date.parse(trimmed))
  ) {
    return isoMatch[1];
  }
  return null;
}

export const strictWorkTimeSchema = z
  .string()
  .trim()
  .refine(
    (value) => parseStrictWorkTimeDate(value) !== null,
    'work_time must be YYYY, YYYY-MM, YYYY-MM-DD, or a valid ISO 8601 datetime',
  );

export const rawUpdateSourceRefSchema = z.discriminatedUnion('source_type', [
  z
    .object({
      source_type: z.literal('document_chunk'),
      document_id: nonEmptyString,
      chunk_id: nonEmptyString,
    })
    .strict(),
  z
    .object({
      source_type: z.literal('context_message'),
      context_id: nonEmptyString,
      message_id: nonEmptyString,
    })
    .strict(),
]);

export type RawUpdateSourceRef = z.infer<typeof rawUpdateSourceRefSchema>;

export function rawUpdateSourceRefKey(ref: RawUpdateSourceRef): string {
  return ref.source_type === 'document_chunk'
    ? `doc:${ref.document_id}:${ref.chunk_id}`
    : `ctx:${ref.context_id}:${ref.message_id}`;
}

const rawSourceRefsAllowEmptySchema = z
  .array(rawUpdateSourceRefSchema)
  .refine(
    (refs) => new Set(refs.map(rawUpdateSourceRefKey)).size === refs.length,
    'Duplicate evidence_refs in raw update decision',
  );

const rawReportPeriodsSchema = z
  .array(reportPeriodSchema)
  .refine((items) => new Set(items).size === items.length, 'Duplicate report_periods');

export const rawUpdateTimeInfoSchema = z
  .object({
    event_time: nullableDatePrecision,
    report_periods: rawReportPeriodsSchema,
    effective_from: nullableDatePrecision,
    effective_to: nullableDatePrecision,
    status_as_of: nullableDatePrecision,
    work_time: strictWorkTimeSchema.nullable(),
  })
  .strict();

export type RawUpdateTimeInfo = z.infer<typeof rawUpdateTimeInfoSchema>;

export const rawProposedPatchSchema = z
  .object({
    title: nonEmptyString.nullable(),
    body_markdown: nonEmptyString.refine(
      (text) => !text.trimStart().startsWith('---'),
      'body_markdown cannot start with YAML frontmatter',
    ),
    time_info: rawUpdateTimeInfoSchema.nullable(),
    tracking_status_proposal: trackingStatusSchema.nullable(),
    risk_status_proposal: riskStatusSchema.nullable(),
    verification_status_proposal: verificationSchema.nullable(),
  })
  .strict();

export type RawProposedPatch = z.infer<typeof rawProposedPatchSchema>;

export const rawUpdateActionSchema = z.enum([
  'ADD',
  'SKIP',
  'UPDATE',
  'FLAG_DISPUTE',
  'INVALIDATE',
]);

export const rawUpdateSubtypeSchema = z.enum([
  'corroborate',
  'refine',
  'evolve',
  'correct',
  'status_change',
]);

export const rawUpdateDecisionSchema = z
  .object({
    decision_status: z.enum(['decided', 'unresolved']),
    action: rawUpdateActionSchema.nullable(),
    subtype: rawUpdateSubtypeSchema.nullable(),
    target_memory_id: idSchema.nullable(),
    reason: nonEmptyString,
    evidence_refs: rawSourceRefsAllowEmptySchema,
    proposed_patch: rawProposedPatchSchema.nullable(),
    suggested_related_memory_ids: z
      .array(idSchema)
      .refine((ids) => new Set(ids).size === ids.length, 'Duplicate suggested_related_memory_ids'),
  })
  .strict()
  .superRefine((value, ctx) => {
    const fail = (path: string[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message });

    if (value.decision_status === 'unresolved') {
      if (value.action !== null) fail(['action'], 'unresolved must have action = null');
      if (value.subtype !== null) fail(['subtype'], 'unresolved must have subtype = null');
      if (value.target_memory_id !== null) {
        fail(['target_memory_id'], 'unresolved must have target_memory_id = null');
      }
      if (value.proposed_patch !== null) {
        fail(['proposed_patch'], 'unresolved must have proposed_patch = null');
      }
      if (value.suggested_related_memory_ids.length > 0) {
        fail(['suggested_related_memory_ids'], 'unresolved must have empty suggested_related_memory_ids');
      }
      return;
    }

    if (value.action === null) {
      fail(['action'], 'decided decision must specify an action');
      return;
    }

    if (
      value.target_memory_id !== null &&
      value.suggested_related_memory_ids.includes(value.target_memory_id)
    ) {
      fail(
        ['suggested_related_memory_ids'],
        'suggested_related_memory_ids cannot include target_memory_id itself',
      );
    }

    switch (value.action) {
      case 'ADD':
        if (value.target_memory_id !== null) {
          fail(['target_memory_id'], 'ADD must have target_memory_id = null');
        }
        if (value.subtype !== null) fail(['subtype'], 'ADD must have subtype = null');
        if (value.proposed_patch !== null) {
          fail(['proposed_patch'], 'ADD must have proposed_patch = null');
        }
        if (value.evidence_refs.length === 0) {
          fail(['evidence_refs'], 'ADD requires at least one evidence_ref');
        }
        break;
      case 'SKIP':
        if (value.subtype !== null) fail(['subtype'], 'SKIP must have subtype = null');
        if (value.proposed_patch !== null) {
          fail(['proposed_patch'], 'SKIP must have proposed_patch = null');
        }
        if (value.suggested_related_memory_ids.length > 0) {
          fail(['suggested_related_memory_ids'], 'SKIP must have empty suggested_related_memory_ids');
        }
        break;
      case 'UPDATE':
        if (value.target_memory_id === null) {
          fail(['target_memory_id'], 'UPDATE requires a non-null target_memory_id');
        }
        if (value.subtype === null) {
          fail(['subtype'], 'UPDATE requires a valid subtype');
        }
        if (value.proposed_patch === null) {
          fail(['proposed_patch'], 'UPDATE requires a non-null proposed_patch');
        }
        if (value.evidence_refs.length === 0) {
          fail(['evidence_refs'], 'UPDATE requires at least one evidence_ref');
        }
        break;
      case 'FLAG_DISPUTE':
        if (value.target_memory_id === null) {
          fail(['target_memory_id'], 'FLAG_DISPUTE requires a non-null target_memory_id');
        }
        if (value.subtype !== null) {
          fail(['subtype'], 'FLAG_DISPUTE must have subtype = null');
        }
        if (value.proposed_patch === null) {
          fail(['proposed_patch'], 'FLAG_DISPUTE requires a non-null proposed_patch');
        }
        if (value.evidence_refs.length === 0) {
          fail(['evidence_refs'], 'FLAG_DISPUTE requires at least one evidence_ref');
        }
        break;
      case 'INVALIDATE':
        if (value.target_memory_id === null) {
          fail(['target_memory_id'], 'INVALIDATE requires a non-null target_memory_id');
        }
        if (value.subtype !== null) {
          fail(['subtype'], 'INVALIDATE must have subtype = null');
        }
        if (value.proposed_patch !== null) {
          fail(['proposed_patch'], 'INVALIDATE must have proposed_patch = null');
        }
        if (value.suggested_related_memory_ids.length > 0) {
          fail(
            ['suggested_related_memory_ids'],
            'INVALIDATE must have empty suggested_related_memory_ids',
          );
        }
        if (value.evidence_refs.length === 0) {
          fail(['evidence_refs'], 'INVALIDATE requires at least one evidence_ref');
        }
        break;
    }
  });

export type RawUpdateDecision = z.infer<typeof rawUpdateDecisionSchema>;
