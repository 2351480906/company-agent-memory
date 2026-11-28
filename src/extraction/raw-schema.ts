/**
 * 模型原始输出校验层（对齐 Extraction JSON Schema V1.0.1 与冻结 1.3.0 D01/D04/D05 规则）。
 * 模型输出属于不可信数据，不接受模型提供的授权、可信公司身份或正式状态。
 * 最终候选复用 src/domain 中的冻结 1.3.0 Schema，不复制或修改公共契约。
 */
import { z } from 'zod';
import { businessTimeSchema, reportPeriodSchema } from '../domain/primitives.js';
import { categoryTopics, formalPolicy, type MemoryCategory } from '../domain/taxonomy.js';

const nonEmptyString = z.string().trim().min(1);
const nullableDatePrecision = businessTimeSchema.nullable();

/**
 * work_time 仅接受合法业务日期精度（YYYY / YYYY-MM / YYYY-MM-DD）或严格 ISO 8601 日期时间（用于无损提取日期部分），
 * 拒绝自然语言（如“2025年3月”）或非法日历日期（如“2026-04-31”），避免静默截断精度。
 */
const strictWorkTimeSchema = z
  .string()
  .trim()
  .refine((value) => {
    if (businessTimeSchema.safeParse(value).success) return true;
    const isoMatch = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.exec(
      value,
    );
    return isoMatch?.[1] !== undefined && businessTimeSchema.safeParse(isoMatch[1]).success;
  }, 'work_time must be YYYY, YYYY-MM, YYYY-MM-DD, or a valid ISO 8601 datetime');

export const rawSourceRefSchema = z.discriminatedUnion('source_type', [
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

export type RawSourceRef = z.infer<typeof rawSourceRefSchema>;

export function rawSourceRefKey(ref: RawSourceRef): string {
  return ref.source_type === 'document_chunk'
    ? `doc:${ref.document_id}:${ref.chunk_id}`
    : `ctx:${ref.context_id}:${ref.message_id}`;
}

const rawSourceRefsSchema = z
  .array(rawSourceRefSchema)
  .min(1)
  .refine(
    (refs) => new Set(refs.map(rawSourceRefKey)).size === refs.length,
    'Duplicate source_refs in raw extraction',
  );

const rawReportPeriodsSchema = z
  .array(reportPeriodSchema)
  .refine((items) => new Set(items).size === items.length, 'Duplicate report_periods');

const rawTimeInfoCompanyProfileSchema = z
  .object({
    event_time: z.null(),
    report_periods: rawReportPeriodsSchema,
    effective_from: nullableDatePrecision,
    effective_to: nullableDatePrecision,
    status_as_of: z.null(),
    work_time: z.null(),
  })
  .strict();

const rawTimeInfoFinancialSchema = z
  .object({
    event_time: z.null(),
    report_periods: rawReportPeriodsSchema,
    effective_from: z.null(),
    effective_to: z.null(),
    status_as_of: z.null(),
    work_time: z.null(),
  })
  .strict();

const rawTimeInfoMajorEventSchema = z
  .object({
    event_time: nullableDatePrecision,
    report_periods: rawReportPeriodsSchema,
    effective_from: z.null(),
    effective_to: z.null(),
    status_as_of: z.null(),
    work_time: z.null(),
  })
  .strict();

const rawTimeInfoTrackingSchema = z
  .object({
    event_time: z.null(),
    report_periods: rawReportPeriodsSchema,
    effective_from: z.null(),
    effective_to: z.null(),
    status_as_of: nullableDatePrecision,
    work_time: z.null(),
  })
  .strict();

const rawTimeInfoReviewRecordSchema = z
  .object({
    event_time: z.null(),
    report_periods: rawReportPeriodsSchema,
    effective_from: z.null(),
    effective_to: z.null(),
    status_as_of: z.null(),
    work_time: strictWorkTimeSchema.nullable(),
  })
  .strict();

const rawTrackingStatusSchema = z.enum(
  formalPolicy.tracking_statuses as [string, ...string[]],
);

export const rawCompanyProfileCandidateSchema = z
  .object({
    topic_key: z.enum(categoryTopics.company_profile),
    title: nonEmptyString,
    body_markdown: nonEmptyString,
    source_refs: rawSourceRefsSchema,
    time_info: rawTimeInfoCompanyProfileSchema.nullable(),
  })
  .strict();

export const rawFinancialCharacteristicsCandidateSchema = z
  .object({
    topic_key: z.enum(categoryTopics.financial_characteristics),
    title: nonEmptyString,
    body_markdown: nonEmptyString,
    source_refs: rawSourceRefsSchema,
    time_info: rawTimeInfoFinancialSchema.nullable(),
  })
  .strict();

export const rawMajorEventCandidateSchema = z
  .object({
    topic_key: z.enum(categoryTopics.major_event),
    title: nonEmptyString,
    body_markdown: nonEmptyString,
    source_refs: rawSourceRefsSchema,
    time_info: rawTimeInfoMajorEventSchema.nullable(),
  })
  .strict();

export const rawReviewRecordCandidateSchema = z
  .object({
    topic_key: z.enum(categoryTopics.review_record),
    title: nonEmptyString,
    body_markdown: nonEmptyString,
    source_refs: rawSourceRefsSchema,
    time_info: rawTimeInfoReviewRecordSchema.nullable(),
  })
  .strict();

export const rawTrackingIssueCandidateSchema = z
  .object({
    topic_key: z.enum(categoryTopics.tracking_issue),
    title: nonEmptyString,
    body_markdown: nonEmptyString,
    source_refs: rawSourceRefsSchema,
    time_info: rawTimeInfoTrackingSchema.nullable(),
    tracking_kind: z.enum(['standard_tracking', 'independent_risk']),
    tracking_status: rawTrackingStatusSchema.nullable(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const statusAsOf = value.time_info?.status_as_of ?? null;
    if (value.tracking_status === null && statusAsOf !== null) {
      ctx.addIssue({
        code: 'custom',
        path: ['time_info', 'status_as_of'],
        message: 'status_as_of must be null when tracking_status is null',
      });
    }
    if (value.tracking_status !== null && statusAsOf === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['time_info', 'status_as_of'],
        message: 'status_as_of is required when tracking_status is non-null',
      });
    }
  });

export const rawCategoryCandidateSchemas = {
  company_profile: rawCompanyProfileCandidateSchema,
  financial_characteristics: rawFinancialCharacteristicsCandidateSchema,
  major_event: rawMajorEventCandidateSchema,
  tracking_issue: rawTrackingIssueCandidateSchema,
  review_record: rawReviewRecordCandidateSchema,
} as const satisfies Record<MemoryCategory, z.ZodType>;

/**
 * 顶层封套校验：仅验证五个固定类别键为 null 或非空数组，便于后续按候选逐条隔离过滤。
 */
export const rawExtractionEnvelopeSchema = z
  .object({
    company_profile: z.array(z.unknown()).min(1).nullable(),
    financial_characteristics: z.array(z.unknown()).min(1).nullable(),
    major_event: z.array(z.unknown()).min(1).nullable(),
    tracking_issue: z.array(z.unknown()).min(1).nullable(),
    review_record: z.array(z.unknown()).min(1).nullable(),
  })
  .strict();

export const rawExtractionResultSchema = z
  .object({
    company_profile: z.array(rawCompanyProfileCandidateSchema).min(1).nullable(),
    financial_characteristics: z.array(rawFinancialCharacteristicsCandidateSchema).min(1).nullable(),
    major_event: z.array(rawMajorEventCandidateSchema).min(1).nullable(),
    tracking_issue: z.array(rawTrackingIssueCandidateSchema).min(1).nullable(),
    review_record: z.array(rawReviewRecordCandidateSchema).min(1).nullable(),
  })
  .strict();

export type RawExtractionEnvelope = z.infer<typeof rawExtractionEnvelopeSchema>;
export type RawExtractionResult = z.infer<typeof rawExtractionResultSchema>;
export type RawCompanyProfileCandidate = z.infer<typeof rawCompanyProfileCandidateSchema>;
export type RawFinancialCharacteristicsCandidate = z.infer<
  typeof rawFinancialCharacteristicsCandidateSchema
>;
export type RawMajorEventCandidate = z.infer<typeof rawMajorEventCandidateSchema>;
export type RawTrackingIssueCandidate = z.infer<typeof rawTrackingIssueCandidateSchema>;
export type RawReviewRecordCandidate = z.infer<typeof rawReviewRecordCandidateSchema>;
export type RawCategoryCandidate =
  | RawCompanyProfileCandidate
  | RawFinancialCharacteristicsCandidate
  | RawMajorEventCandidate
  | RawTrackingIssueCandidate
  | RawReviewRecordCandidate;
