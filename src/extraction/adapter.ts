/**
 * 原始提取输出到冻结 1.3.0 CandidateMemory 的确定性适配与双层校验层。
 * 职责：注入可信 company_id、生成 candidate_id、按规则映射 memory_type、
 * 校验来源白名单与 [Sn] 索引、规范化时间信息并执行单条候选质量过滤。
 * 不查询旧记忆做更新决策，不直接写入 Storage。
 */
import { randomUUID } from 'node:crypto';
import {
  candidateMemorySchema,
  type CandidateMemory,
} from '../domain/memory.js';
import {
  businessTimeSchema,
  type SourceRef,
} from '../domain/primitives.js';
import type { MemoryCategory, MemoryType } from '../domain/taxonomy.js';
import {
  rawCategoryCandidateSchemas,
  rawExtractionEnvelopeSchema,
  rawExtractionResultSchema,
  rawSourceRefSchema,
  type RawCategoryCandidate,
  type RawExtractionResult,
  type RawSourceRef,
} from './raw-schema.js';

export interface AdaptResult {
  candidates: CandidateMemory[];
  warnings: string[];
}

export interface DroppedCandidateFailure {
  category: MemoryCategory;
  index: number;
  stage: 'schema' | 'evidence';
  reason: string;
  affectedSourceRefs: SourceRef[];
}

export interface BatchAdaptResult extends AdaptResult {
  dropped: DroppedCandidateFailure[];
}

export class ExtractionValidationError extends Error {
  readonly stage: 'schema' | 'evidence';

  constructor(stage: 'schema' | 'evidence', message: string) {
    super(message);
    this.name = 'ExtractionValidationError';
    this.stage = stage;
  }
}

export function stripMarkdownJsonFence(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i.exec(trimmed);
  return fenced?.[1] !== undefined ? fenced[1].trim() : trimmed;
}

export function sourceRefKey(ref: SourceRef): string {
  return ref.type === 'document_chunk'
    ? `doc:${ref.document_id}:${ref.chunk_id}`
    : `ctx:${ref.context_id}:${ref.message_id}`;
}

function mapRawSourceRef(raw: RawSourceRef): SourceRef {
  return raw.source_type === 'document_chunk'
    ? { type: 'document_chunk', document_id: raw.document_id, chunk_id: raw.chunk_id }
    : { type: 'context_message', context_id: raw.context_id, message_id: raw.message_id };
}

export function sortReportPeriods(periods: readonly string[]): string[] {
  const rank = (p: string): number => {
    const year = Number(p.slice(0, 4)) * 100;
    const suffix = p.slice(4);
    if (suffix === 'Q1') return year + 10;
    if (suffix === 'Q2') return year + 20;
    if (suffix === 'H1') return year + 25;
    if (suffix === 'Q3') return year + 30;
    if (suffix === 'Q4') return year + 40;
    if (suffix === 'H2') return year + 45;
    return year + 99;
  };
  return [...new Set(periods)].sort((a, b) => rank(a) - rank(b));
}

function normalizeWorkTime(raw: string | null): string | null {
  if (raw === null) return null;
  if (businessTimeSchema.safeParse(raw).success) return raw;
  const prefix = /^(\d{4}(?:-\d{2}(?:-\d{2})?)?)/.exec(raw.trim())?.[1];
  if (prefix && businessTimeSchema.safeParse(prefix).success) return prefix;
  return null;
}

function mapMemoryType(
  category: MemoryCategory,
  trackingKind?: 'standard_tracking' | 'independent_risk',
): MemoryType {
  if (category === 'tracking_issue') {
    return trackingKind === 'independent_risk' ? 'risk' : 'regulatory_issue';
  }
  if (category === 'major_event') return 'event';
  if (category === 'review_record') return 'review_record';
  return 'company_fact';
}

const CATEGORIES: readonly MemoryCategory[] = [
  'company_profile',
  'financial_characteristics',
  'major_event',
  'tracking_issue',
  'review_record',
];

function extractBestEffortAllowedRefs(
  rawItem: unknown,
  whitelist: ReadonlySet<string>,
  fallbackRefs: readonly SourceRef[],
): SourceRef[] {
  if (rawItem && typeof rawItem === 'object' && 'source_refs' in rawItem) {
    const maybeRefs = (rawItem as { source_refs?: unknown }).source_refs;
    if (Array.isArray(maybeRefs)) {
      const valid: SourceRef[] = [];
      const seen = new Set<string>();
      for (const entry of maybeRefs) {
        const checked = rawSourceRefSchema.safeParse(entry);
        if (!checked.success) continue;
        const mapped = mapRawSourceRef(checked.data);
        const key = sourceRefKey(mapped);
        if (whitelist.has(key) && !seen.has(key)) {
          seen.add(key);
          valid.push(mapped);
        }
      }
      if (valid.length > 0) return valid;
    }
  }
  return [...fallbackRefs];
}

function adaptSingleCandidate(params: {
  category: MemoryCategory;
  item: RawCategoryCandidate;
  companyId: string;
  whitelist: ReadonlySet<string>;
  idGenerator: () => string;
  warnings: string[];
}): CandidateMemory {
  const { category, item, companyId, whitelist, idGenerator, warnings } = params;
  const mappedRefs = item.source_refs.map(mapRawSourceRef);
  for (const ref of mappedRefs) {
    if (!whitelist.has(sourceRefKey(ref))) {
      throw new ExtractionValidationError(
        'evidence',
        `Hallucinated or unauthorized source_ref: ${JSON.stringify(ref)}`,
      );
    }
  }

  let timeInfo = item.time_info;
  if (
    timeInfo !== null &&
    timeInfo.event_time === null &&
    timeInfo.report_periods.length === 0 &&
    timeInfo.effective_from === null &&
    timeInfo.effective_to === null &&
    timeInfo.status_as_of === null &&
    timeInfo.work_time === null
  ) {
    warnings.push(`Normalized all-empty time_info to null for topic ${item.topic_key}`);
    timeInfo = null;
  }

  const trackingKind = 'tracking_kind' in item ? item.tracking_kind : undefined;
  const trackingStatus = 'tracking_status' in item ? item.tracking_status : null;
  const memoryType = mapMemoryType(category, trackingKind);

  let statusSuggestions: CandidateMemory['status_suggestions'];
  if (category === 'tracking_issue' && trackingStatus !== null) {
    const statusAsOf = timeInfo?.status_as_of ?? null;
    if (statusAsOf !== null) {
      statusSuggestions = {
        origin: 'extraction',
        tracking_status: trackingStatus,
        status_as_of: statusAsOf,
        reason: `Extracted tracking status '${trackingStatus}' as of ${statusAsOf}`,
        evidence_refs: mappedRefs,
      };
    } else {
      warnings.push(
        `Omitted status_suggestions for '${item.title}': tracking_status='${trackingStatus}' lacks status_as_of`,
      );
    }
  }

  const sortedPeriods = timeInfo?.report_periods.length
    ? sortReportPeriods(timeInfo.report_periods)
    : undefined;

  const workTime =
    category === 'review_record' ? normalizeWorkTime(timeInfo?.work_time ?? null) : null;
  if (category === 'review_record' && timeInfo?.work_time && workTime === null) {
    warnings.push(`Dropped non-ISO work_time '${timeInfo.work_time}' for '${item.title}'`);
  }
  if (category !== 'major_event' && timeInfo?.event_time) {
    warnings.push(`Ignored inapplicable event_time '${timeInfo.event_time}' on ${category}`);
  }
  if (category !== 'review_record' && timeInfo?.work_time) {
    warnings.push(`Ignored inapplicable work_time '${timeInfo.work_time}' on ${category}`);
  }
  if (category !== 'company_profile' && (timeInfo?.effective_from || timeInfo?.effective_to)) {
    warnings.push(`Ignored inapplicable effective interval on ${category}`);
  }

  const candidatePayload = {
    candidate_id: idGenerator(),
    company_id: companyId,
    memory_category: category,
    memory_type: memoryType,
    topic_key: item.topic_key,
    title: item.title,
    body: item.body_markdown,
    source_refs: mappedRefs,
    related_memory_ids: [],
    ...(sortedPeriods !== undefined ? { report_periods: sortedPeriods } : {}),
    ...(category === 'major_event' && timeInfo?.event_time
      ? { event_time: timeInfo.event_time }
      : {}),
    ...(category === 'review_record' && workTime ? { work_time: workTime } : {}),
    ...(category === 'company_profile' && timeInfo?.effective_from
      ? { effective_from: timeInfo.effective_from }
      : {}),
    ...(category === 'company_profile' && timeInfo?.effective_to
      ? { effective_to: timeInfo.effective_to }
      : {}),
    ...(statusSuggestions !== undefined ? { status_suggestions: statusSuggestions } : {}),
  };

  const domainCheck = candidateMemorySchema.safeParse(candidatePayload);
  if (!domainCheck.success) {
    const detail = domainCheck.error.issues
      .map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`)
      .join('; ');
    throw new ExtractionValidationError(
      'schema',
      `Domain CandidateMemory validation failed: ${detail}`,
    );
  }

  return domainCheck.data;
}

function parseJsonStrict(rawText: string): unknown {
  try {
    return JSON.parse(stripMarkdownJsonFence(rawText));
  } catch (error) {
    throw new ExtractionValidationError(
      'schema',
      `Model output is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * 严格整批解析与适配：任意候选不合法即抛出 ExtractionValidationError。
 */
export function parseAndAdaptExtraction(params: {
  rawText: string;
  companyId: string;
  allowedSourceRefs: readonly SourceRef[];
  idGenerator?: () => string;
}): AdaptResult {
  const parsedJson = parseJsonStrict(params.rawText);
  const rawCheck = rawExtractionResultSchema.safeParse(parsedJson);
  if (!rawCheck.success) {
    const detail = rawCheck.error.issues
      .map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`)
      .join('; ');
    throw new ExtractionValidationError('schema', `Raw extraction schema violation: ${detail}`);
  }

  return adaptRawExtraction(
    rawCheck.data,
    params.companyId,
    params.allowedSourceRefs,
    params.idGenerator,
  );
}

/**
 * 候选级质量校验与隔离过滤：
 * 顶层 JSON 封套非法时抛出 ExtractionValidationError（触发批次级重试）；
 * 单条候选结构/来源/[Sn] 校验失败时逐条隔离记录到 dropped，保留同批合法候选。
 */
export function parseAndAdaptExtractionBatch(params: {
  rawText: string;
  companyId: string;
  allowedSourceRefs: readonly SourceRef[];
  idGenerator?: () => string;
}): BatchAdaptResult {
  const parsedJson = parseJsonStrict(params.rawText);
  const envelopeCheck = rawExtractionEnvelopeSchema.safeParse(parsedJson);
  if (!envelopeCheck.success) {
    const detail = envelopeCheck.error.issues
      .map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`)
      .join('; ');
    throw new ExtractionValidationError('schema', `Raw extraction envelope violation: ${detail}`);
  }

  const idGenerator = params.idGenerator ?? (() => `cand_${randomUUID().replace(/-/g, '')}`);
  const whitelist = new Set(params.allowedSourceRefs.map(sourceRefKey));
  const candidates: CandidateMemory[] = [];
  const warnings: string[] = [];
  const dropped: DroppedCandidateFailure[] = [];

  for (const category of CATEGORIES) {
    const rawItems = envelopeCheck.data[category];
    if (!rawItems) continue;

    const itemSchema = rawCategoryCandidateSchemas[category];
    for (let index = 0; index < rawItems.length; index++) {
      const rawItem = rawItems[index];
      const itemCheck = itemSchema.safeParse(rawItem);
      if (!itemCheck.success) {
        const detail = itemCheck.error.issues
          .map((i) => `${i.path.join('.') || '<item>'}: ${i.message}`)
          .join('; ');
        dropped.push({
          category,
          index,
          stage: 'schema',
          reason: `${category}[${index}] schema violation: ${detail}`,
          affectedSourceRefs: extractBestEffortAllowedRefs(
            rawItem,
            whitelist,
            params.allowedSourceRefs,
          ),
        });
        continue;
      }

      try {
        const adapted = adaptSingleCandidate({
          category,
          item: itemCheck.data as RawCategoryCandidate,
          companyId: params.companyId,
          whitelist,
          idGenerator,
          warnings,
        });
        candidates.push(adapted);
      } catch (error) {
        const stage = error instanceof ExtractionValidationError ? error.stage : 'schema';
        dropped.push({
          category,
          index,
          stage,
          reason: `${category}[${index}] ${error instanceof Error ? error.message : String(error)}`,
          affectedSourceRefs: extractBestEffortAllowedRefs(
            rawItem,
            whitelist,
            params.allowedSourceRefs,
          ),
        });
      }
    }
  }

  return { candidates, warnings, dropped };
}

export function adaptRawExtraction(
  raw: RawExtractionResult,
  companyId: string,
  allowedSourceRefs: readonly SourceRef[],
  idGenerator: () => string = () => `cand_${randomUUID().replace(/-/g, '')}`,
): AdaptResult {
  const whitelist = new Set(allowedSourceRefs.map(sourceRefKey));
  const candidates: CandidateMemory[] = [];
  const warnings: string[] = [];

  for (const category of CATEGORIES) {
    const items = raw[category];
    if (!items) continue;

    for (const item of items) {
      candidates.push(
        adaptSingleCandidate({
          category,
          item,
          companyId,
          whitelist,
          idGenerator,
          warnings,
        }),
      );
    }
  }

  return { candidates, warnings };
}
