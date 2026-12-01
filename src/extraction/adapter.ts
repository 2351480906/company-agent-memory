/**
 * 原始提取输出到冻结 1.3.0 CandidateMemory 的确定性适配与双层校验层。
 * 职责：注入可信 company_id、生成 candidate_id、按规则映射 memory_type、
 * 校验来源白名单、AI 历史回复独立性守卫、[Sn] 索引与时间精度，并执行单条候选质量过滤。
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
import type { ContextMessageTrustMeta } from './prompt-builder.js';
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
  /** 脱敏后的确定性重试反馈摘要，不包含模型原始自由文本，防止重试提示词注入。 */
  sanitizedFeedback: string;
  affectedSourceRefs: SourceRef[];
}

export interface BatchAdaptResult extends AdaptResult {
  dropped: DroppedCandidateFailure[];
}

export class ExtractionValidationError extends Error {
  readonly stage: 'schema' | 'evidence';
  readonly sanitizedFeedback: string;

  constructor(stage: 'schema' | 'evidence', message: string, sanitizedFeedback?: string) {
    super(message);
    this.name = 'ExtractionValidationError';
    this.stage = stage;
    this.sanitizedFeedback =
      sanitizedFeedback ??
      (stage === 'evidence'
        ? 'Candidate source_refs violated the authorized source whitelist or evidence policy.'
        : 'Model output violated the extraction JSON schema.');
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

function normalizeWorkTimeStrict(raw: string | null): string | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (businessTimeSchema.safeParse(trimmed).success) return trimmed;
  const isoMatch = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.exec(
    trimmed,
  );
  if (isoMatch?.[1] && businessTimeSchema.safeParse(isoMatch[1]).success) {
    return isoMatch[1];
  }
  throw new ExtractionValidationError(
    'schema',
    'Invalid work_time precision; expected YYYY, YYYY-MM, YYYY-MM-DD, or ISO 8601 datetime',
    'work_time must be a valid YYYY, YYYY-MM, or YYYY-MM-DD calendar date.',
  );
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

function hasUnsupportedContextSource(
  refs: readonly SourceRef[],
  contextTrustByRefKey?: ReadonlyMap<string, ContextMessageTrustMeta>,
): boolean {
  return refs.some((ref) => {
    if (ref.type !== 'context_message') return false;
    const trust = contextTrustByRefKey?.get(sourceRefKey(ref));
    const independentlyTrusted = trust?.independent_refs?.some((candidate) => sourceRefKey(candidate) === sourceRefKey(ref)) === true;
    return !trust || trust.role !== 'user' || (trust.source_type !== 'real_conversation' && trust.source_type !== 'research_record') || !independentlyTrusted;
  });
}

function summarizeSchemaIssuePaths(issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey> }>): string {
  const fields = [...new Set(issues.map((i) => i.path.map(String).join('.') || '<root>'))];
  return fields.slice(0, 6).join(', ');
}

function adaptSingleCandidate(params: {
  category: MemoryCategory;
  item: RawCategoryCandidate;
  companyId: string;
  whitelist: ReadonlySet<string>;
  contextTrustByRefKey?: ReadonlyMap<string, ContextMessageTrustMeta>;
  idGenerator: () => string;
  warnings: string[];
}): CandidateMemory {
  const { category, item, companyId, whitelist, contextTrustByRefKey, idGenerator, warnings } =
    params;
  const mappedRefs = item.source_refs.map(mapRawSourceRef);
  for (const ref of mappedRefs) {
    if (!whitelist.has(sourceRefKey(ref))) {
      throw new ExtractionValidationError(
        'evidence',
        `Hallucinated or unauthorized source_ref: ${JSON.stringify(ref)}`,
        `${category} candidate referenced a source_ref not in the authorized manifest; only choose IDs listed in the source manifest.`,
      );
    }
  }

  if (hasUnsupportedContextSource(mappedRefs, contextTrustByRefKey)) {
    throw new ExtractionValidationError(
      'evidence',
      'Candidate directly cites an assistant reply, synthetic conversation, or other Context that is not trusted as independent evidence',
      `${category} candidate cannot directly cite AI, synthetic, ordinary research-question, or indirectly backed Context; cite an independently trusted human record or verified original source.`,
    );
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
    if (statusAsOf === null) {
      throw new ExtractionValidationError(
        'schema',
        `tracking_status '${trackingStatus}' requires a non-null status_as_of`,
        'tracking_issue with non-null tracking_status must include a valid time_info.status_as_of.',
      );
    }
    statusSuggestions = {
      origin: 'extraction',
      tracking_status: trackingStatus,
      status_as_of: statusAsOf,
      reason: `Extracted tracking status '${trackingStatus}' as of ${statusAsOf}`,
      evidence_refs: mappedRefs,
    };
  }

  const sortedPeriods = timeInfo?.report_periods.length
    ? sortReportPeriods(timeInfo.report_periods)
    : undefined;

  const workTime =
    category === 'review_record' ? normalizeWorkTimeStrict(timeInfo?.work_time ?? null) : null;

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
    const fields = summarizeSchemaIssuePaths(domainCheck.error.issues);
    throw new ExtractionValidationError(
      'schema',
      `Domain CandidateMemory validation failed: ${detail}`,
      `${category} candidate failed domain validation on field(s): ${fields}. Ensure valid [S1]..[Sn] markers, valid dates, and no frontmatter.`,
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
      'Output was not valid JSON. Return a single valid JSON object with the exact 5 required top-level category keys.',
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
  contextTrustByRefKey?: ReadonlyMap<string, ContextMessageTrustMeta>;
  idGenerator?: () => string;
}): AdaptResult {
  const parsedJson = parseJsonStrict(params.rawText);
  const rawCheck = rawExtractionResultSchema.safeParse(parsedJson);
  if (!rawCheck.success) {
    const detail = rawCheck.error.issues
      .map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`)
      .join('; ');
    const fields = summarizeSchemaIssuePaths(rawCheck.error.issues);
    throw new ExtractionValidationError(
      'schema',
      `Raw extraction schema violation: ${detail}`,
      `Output violated schema at field(s): ${fields}.`,
    );
  }

  return adaptRawExtraction(
    rawCheck.data,
    params.companyId,
    params.allowedSourceRefs,
    params.idGenerator,
    params.contextTrustByRefKey,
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
  contextTrustByRefKey?: ReadonlyMap<string, ContextMessageTrustMeta>;
  idGenerator?: () => string;
}): BatchAdaptResult {
  const parsedJson = parseJsonStrict(params.rawText);
  const envelopeCheck = rawExtractionEnvelopeSchema.safeParse(parsedJson);
  if (!envelopeCheck.success) {
    const detail = envelopeCheck.error.issues
      .map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`)
      .join('; ');
    const fields = summarizeSchemaIssuePaths(envelopeCheck.error.issues);
    throw new ExtractionValidationError(
      'schema',
      `Raw extraction envelope violation: ${detail}`,
      `Top-level JSON must have exactly the 5 category keys (each null or a non-empty array); invalid at: ${fields}.`,
    );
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
        const fields = summarizeSchemaIssuePaths(itemCheck.error.issues);
        dropped.push({
          category,
          index,
          stage: 'schema',
          reason: `${category}[${index}] schema violation: ${detail}`,
          sanitizedFeedback: `${category}[${index}] violated schema on field(s): ${fields}.`,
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
          ...(params.contextTrustByRefKey ? { contextTrustByRefKey: params.contextTrustByRefKey } : {}),
          idGenerator,
          warnings,
        });
        candidates.push(adapted);
      } catch (error) {
        const stage = error instanceof ExtractionValidationError ? error.stage : 'schema';
        const sanitizedFeedback =
          error instanceof ExtractionValidationError
            ? error.sanitizedFeedback
            : `${category}[${index}] failed candidate validation.`;
        dropped.push({
          category,
          index,
          stage,
          reason: `${category}[${index}] ${error instanceof Error ? error.message : String(error)}`,
          sanitizedFeedback,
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
  contextTrustByRefKey?: ReadonlyMap<string, ContextMessageTrustMeta>,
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
          ...(contextTrustByRefKey ? { contextTrustByRefKey } : {}),
          idGenerator,
          warnings,
        }),
      );
    }
  }

  return { candidates, warnings };
}
