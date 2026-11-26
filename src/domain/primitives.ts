import { z } from 'zod';

export const contractVersion = '1.3.0-draft.1';
export const idSchema = z.string().trim().min(1).max(160).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/);
export const utcSchema = z.iso.datetime({ precision: 3 });
export const businessTimeSchema = z.string().regex(/^\d{4}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?)?$/)
  .refine((value) => {
    const day = value.length === 4 ? `${value}-01-01` : value.length === 7 ? `${value}-01` : value;
    const time = Date.parse(`${day}T00:00:00Z`);
    return Number.isFinite(time) && new Date(time).toISOString().startsWith(day);
  }, 'Invalid calendar date');
export const reportPeriodSchema = z.string().regex(/^\d{4}(?:Q[1-4]|H[12])?$/);
/** Half-open UTC bounds preserve the supplied year/month/day precision. */
export function businessTimeBounds(value: string) {
  const valid = businessTimeSchema.parse(value);
  const start = new Date(`${valid.length === 4 ? `${valid}-01-01` : valid.length === 7 ? `${valid}-01` : valid}T00:00:00.000Z`);
  const end = new Date(start);
  if (valid.length === 4) end.setUTCFullYear(end.getUTCFullYear() + 1);
  else if (valid.length === 7) end.setUTCMonth(end.getUTCMonth() + 1);
  else end.setUTCDate(end.getUTCDate() + 1);
  return { start: start.getTime(), end: end.getTime() };
}
export const hashSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const relativePathSchema = z.string().min(1).refine((value) =>
  !/[\\:\x00-\x1f]/.test(value) && !value.startsWith('/') &&
  value.split('/').every((part) => part !== '' && part !== '.' && part !== '..'), 'Expected safe relative path');
export const subjectSchema = z.object({ type: z.enum(['company', 'user']), id: idSchema }).strict();
export const authContextSchema = z.object({
  principal_id: idSchema,
  actor_type: z.enum(['system', 'human']),
  authorized_company_ids: z.array(idSchema),
  capabilities: z.array(z.enum(['read', 'write', 'rebuild_indexes'])),
}).strict();
export const actorSchema = z.object({ principal_id: idSchema, actor_type: z.enum(['system', 'human']) }).strict();
export const sourceRefSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('document_chunk'), document_id: idSchema, chunk_id: idSchema }).strict(),
  z.object({ type: z.literal('context_message'), context_id: idSchema, message_id: idSchema }).strict(),
]);
export const sourceRefsSchema = z.array(sourceRefSchema).min(1).refine((refs) =>
  new Set(refs.map((ref) => JSON.stringify(ref))).size === refs.length, 'Duplicate source references');
export const memoryRefSchema = z.object({ memory_id: idSchema, version: z.number().int().positive() }).strict();
export const lifecycleSchema = z.enum(['active', 'invalidated']);
export const verificationSchema = z.enum(['unverified', 'pending', 'verified', 'disputed']);
export const resultStatuses = ['OK', 'NO_MATCH', 'PARTIAL', 'ERROR', 'INVALID_INPUT', 'FORBIDDEN', 'UNSUPPORTED_SUBJECT'] as const;
export const errorCodeSchema = z.enum(['INVALID_INPUT', 'FORBIDDEN', 'UNSUPPORTED_SUBJECT', 'NO_MATCH',
  'VERSION_CONFLICT', 'IDEMPOTENCY_CONFLICT', 'CONTRACT_DECISION_PENDING', 'MISSING_SNAPSHOT',
  'INCONSISTENT_STORAGE', 'SOURCE_UNAVAILABLE', 'MODEL_UNAVAILABLE', 'INTERNAL_ERROR']);
export const errorSchema = z.object({ code: errorCodeSchema, message: z.string().min(1), retryable: z.boolean() }).strict();
export const diagnosticsSchema = z.object({ candidate_count: z.number().int().nonnegative(), fallback_steps: z.array(z.string()), warnings: z.array(z.string()) }).strict();

export function resultSchema<T extends z.ZodType, N extends z.ZodType = z.ZodNever>(data: T, noMatchData?: N) {
  return z.discriminatedUnion('status', [
    z.object({ request_id: idSchema, status: z.literal('OK'), data }).strict(),
    z.object({ request_id: idSchema, status: z.literal('PARTIAL'), data, error: errorSchema }).strict(),
    z.object({ request_id: idSchema, status: z.literal('NO_MATCH'), error: errorSchema, data: noMatchData ?? z.never().optional() }).strict(),
    ...(['ERROR', 'INVALID_INPUT', 'FORBIDDEN', 'UNSUPPORTED_SUBJECT'] as const).map((status) =>
      z.object({ request_id: idSchema, status: z.literal(status), error: errorSchema }).strict()),
  ]).superRefine((value, context) => {
    if (!('error' in value)) return;
    const error = value.error;
    if (['INVALID_INPUT', 'FORBIDDEN', 'UNSUPPORTED_SUBJECT', 'NO_MATCH'].includes(value.status) && error.code !== value.status) {
      context.addIssue({ code: 'custom', message: 'Status and error code disagree' });
    }
    if (['INVALID_INPUT', 'FORBIDDEN', 'UNSUPPORTED_SUBJECT', 'NO_MATCH'].includes(error.code) && value.status !== error.code) {
      context.addIssue({ code: 'custom', message: 'Authorization/input failures cannot carry partial data' });
    }
    if (['VERSION_CONFLICT', 'IDEMPOTENCY_CONFLICT'].includes(error.code) && (value.status !== 'ERROR' || error.retryable)) {
      context.addIssue({ code: 'custom', message: 'Conflicts are explicit errors; do not retry stale payload blindly' });
    }
  });
}
export type Subject = z.infer<typeof subjectSchema>;
export type AuthContext = z.infer<typeof authContextSchema>;
export type SourceRef = z.infer<typeof sourceRefSchema>;
