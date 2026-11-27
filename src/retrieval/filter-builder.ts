import { z } from 'zod';
import { authContextSchema, subjectSchema, idSchema, buildRetrievalFilterInputSchema, retrievalFilterSchema, type BuildRetrievalFilterResult, type RetrievalFilter } from '../domain/contracts.js';
import type { MemoryRetrieval } from '../domain/ports.js';
import { topicLabels } from '../storage/index-text.js';

type Conditions = RetrievalFilter['conditional_filters'];
type Field = keyof Conditions;
const headerSchema = z.object({ request_id: idSchema, subject: subjectSchema });
const authEnvelopeSchema = z.object({ auth: authContextSchema });
const fields = { '主题': 'topic_keys', topic_keys: 'topic_keys', '记忆ID': 'memory_ids', memory_ids: 'memory_ids', '报告期': 'report_periods', report_periods: 'report_periods', '事件起': 'event_from', event_from: 'event_from', '事件止': 'event_to', event_to: 'event_to', '生命周期': 'lifecycle_status', lifecycle_status: 'lifecycle_status', '核验状态': 'verification_status', verification_status: 'verification_status', '跟踪状态': 'tracking_status', tracking_status: 'tracking_status', '风险状态': 'risk_status', risk_status: 'risk_status', '类别': 'memory_categories', memory_categories: 'memory_categories', '类型': 'memory_types', memory_types: 'memory_types', subject_keys: 'subject_keys' } as const satisfies Record<string, Field>;
function date(text: string): string {
  const m = /^(\d{4})年(?:(\d{1,2})月(?:(\d{1,2})日)?)?$/.exec(text);
  return m ? [m[1], ...m.slice(2).filter((v): v is string => v !== undefined).map(v => v.padStart(2, '0'))].join('-') : text;
}
function topic(text: string): string {
  return Object.entries(topicLabels).find(([key, label]) => text === key || text === label)?.[0] ?? text;
}
function failure(request_id: string, status: 'INVALID_INPUT' | 'FORBIDDEN' | 'UNSUPPORTED_SUBJECT', message: string): BuildRetrievalFilterResult {
  return { request_id, status, error: { code: status, message, retryable: false } };
}

/** Deterministic controlled query parser. Free prose stays available for later recall. */
export class RetrievalFilterBuilder implements Pick<MemoryRetrieval, 'buildRetrievalFilter'> {
  async buildRetrievalFilter(raw: unknown): Promise<BuildRetrievalFilterResult> {
    const header = headerSchema.safeParse(raw);
    const requestId = z.object({ request_id: idSchema }).safeParse(raw);
    const request_id = requestId.success ? requestId.data.request_id : 'invalid-request';
    if (!header.success) return failure(request_id, 'INVALID_INPUT', 'Invalid request header');
    if (header.data.subject.type === 'user') return failure(request_id, 'UNSUPPORTED_SUBJECT', 'User memory is unsupported');
    const authorized = authEnvelopeSchema.safeParse(raw);
    if (!authorized.success || !authorized.data.auth.authorized_company_ids.includes(header.data.subject.id) || !authorized.data.auth.capabilities.includes('read')) return failure(request_id, 'FORBIDDEN', 'Company read permission required');
    const parsed = buildRetrievalFilterInputSchema.safeParse(raw);
    if (!parsed.success) return failure(request_id, 'INVALID_INPUT', 'Invalid retrieval request');
    const input = parsed.data;
    const conditional: Conditions = { ...input.explicit_conditions };
    const origins: RetrievalFilter['condition_origins'] = (Object.keys(conditional) as Field[]).map(field => ({ field, origin: 'business', explicit: true }));
    const clauses: Partial<Record<Field, string[] | string>> = {};
    let residual = input.query_text.normalize('NFKC');
    // Clause values end at whitespace or a semicolon. Lists use commas or Chinese enumeration commas.
    const pattern = /([A-Za-z_\u4e00-\u9fff]+)\s*[:=]\s*([^\s;；]+)/g;
    let invalid = false;
    residual = residual.replace(pattern, (whole: string, label: string, value: string) => {
      if (!Object.hasOwn(fields, label)) { invalid = true; return ''; }
      const field = fields[label as keyof typeof fields];
      const next = field === 'event_from' || field === 'event_to' ? date(value) : value.split(/[,、]/).map(v => field === 'topic_keys' ? topic(v) : v);
      if (clauses[field] !== undefined && JSON.stringify(clauses[field]) !== JSON.stringify(next)) invalid = true;
      clauses[field] = next;
      return '';
    });
    // Clear restrictions outside the supported grammar must never silently become soft hints.
    if (/(仅限|只看|只要|限定|必须|排除|不含|不要|不看|失效记忆|已失效|已核实|未核实|截至|截止|之前|之后|[:=])/.test(residual)) invalid = true;
    if (invalid) return failure(request_id, 'INVALID_INPUT', 'Ambiguous explicit restriction; use controlled field:value clauses');
    for (const field of Object.keys(clauses) as Field[]) {
      const value = clauses[field];
      const existing = conditional[field];
      const equal = Array.isArray(value) && Array.isArray(existing) ? JSON.stringify([...value].sort()) === JSON.stringify([...existing].sort()) : value === existing;
      if (existing !== undefined && !equal) return failure(request_id, 'INVALID_INPUT', `Conflicting explicit ${field}`);
      if (existing === undefined) origins.push({ field, origin: 'user', explicit: true });
      else delete clauses[field];
    }
    // Runtime schema validates controlled strings into the frozen condition types.
    const merged = { ...conditional, ...clauses };
    if (input.mode === 'read' && input.read_scope !== 'history' && input.as_of === null && merged.lifecycle_status === undefined) {
      merged.lifecycle_status = ['active'];
      origins.push({ field: 'lifecycle_status', origin: 'rule', explicit: false });
    }
    const base = { mode: input.mode, company_id: input.subject.id, query_text: input.query_text, hard_filters: { company_id: input.subject.id }, conditional_filters: merged, soft_filters: {}, condition_origins: origins, as_of: input.as_of, read_scope: input.read_scope };
    const valid = retrievalFilterSchema.safeParse(base);
    if (!valid.success) return failure(request_id, 'INVALID_INPUT', 'Invalid or conflicting explicit retrieval conditions');
    const inferred = input.mode === 'update' && input.candidate ? [input.candidate.topic_key] : Object.entries(topicLabels).filter(([key, label]) => residual.includes(label) || new RegExp(`\\b${key}\\b`).test(residual)).map(([key]) => key);
    if (!valid.data.conditional_filters.topic_keys && inferred.length) {
      const enriched = retrievalFilterSchema.safeParse({ ...valid.data, soft_filters: { topic_keys: inferred }, condition_origins: [...origins, { field: 'topic_keys', origin: 'rule', explicit: false }] });
      if (enriched.success) return { request_id, status: 'OK', data: enriched.data };
    }
    return { request_id, status: 'OK', data: valid.data };
  }
}


