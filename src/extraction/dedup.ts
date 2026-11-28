/**
 * 批内候选记忆去重与归并层。
 * - company_profile / financial_characteristics：同 (company_id, memory_category, topic_key) 确定性归并，
 *   同步合并 source_refs、单遍重排正文 [Sn] 编号并升序合并 report_periods。
 * - major_event / tracking_issue / review_record：仅对同主题、同规范标题、同关键时间锚点且来源重叠或正文一致的重复项去重，
 *   严禁误合并不同独立事件、跟踪事项或工作记录。
 */
import { candidateMemorySchema, type CandidateMemory } from '../domain/memory.js';
import { businessTimeBounds, type SourceRef } from '../domain/primitives.js';
import { sortReportPeriods, sourceRefKey } from './adapter.js';

export interface DeduplicateResult {
  candidates: CandidateMemory[];
  mergedCount: number;
  droppedDuplicateCount: number;
}

/**
 * 单遍重写正文中的 [Sn] 一基索引标记，避免链式替换冲突。
 */
export function rewriteSourceMarkers(body: string, indexMap: ReadonlyMap<number, number>): string {
  return body.replace(/\[S(\d+)\]/g, (full, digits: string) => {
    const oldIndex = Number(digits);
    const nextIndex = indexMap.get(oldIndex);
    return nextIndex !== undefined ? `[S${nextIndex}]` : full;
  });
}

function normalizeTextForCompare(text: string): string {
  return text
    .toLowerCase()
    .replace(/\[s\d+\]/gi, '')
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

function mergeSourceRefsAndRewriteBody(
  baseRefs: readonly SourceRef[],
  incoming: CandidateMemory,
): { mergedRefs: SourceRef[]; rewrittenBody: string } {
  const mergedRefs: SourceRef[] = [...baseRefs];
  const keyToOneBasedIndex = new Map<string, number>();
  mergedRefs.forEach((ref, idx) => {
    keyToOneBasedIndex.set(sourceRefKey(ref), idx + 1);
  });

  const indexMap = new Map<number, number>();
  incoming.source_refs.forEach((ref, idx) => {
    const key = sourceRefKey(ref);
    let mapped = keyToOneBasedIndex.get(key);
    if (mapped === undefined) {
      mergedRefs.push(ref);
      mapped = mergedRefs.length;
      keyToOneBasedIndex.set(key, mapped);
    }
    indexMap.set(idx + 1, mapped);
  });

  return {
    mergedRefs,
    rewrittenBody: rewriteSourceMarkers(incoming.body, indexMap),
  };
}

function mergeBodies(baseBody: string, incomingBody: string): string {
  const normBase = normalizeTextForCompare(baseBody);
  const normIncoming = normalizeTextForCompare(incomingBody);
  if (!normIncoming || normBase === normIncoming || normBase.includes(normIncoming)) {
    return baseBody;
  }
  if (normIncoming.includes(normBase)) {
    return incomingBody;
  }
  return `${baseBody.trimEnd()}\n\n${incomingBody.trimStart()}`;
}

function mergeEffectiveBounds(
  aFrom: string | null | undefined,
  aTo: string | null | undefined,
  bFrom: string | null | undefined,
  bTo: string | null | undefined,
): { effective_from?: string; effective_to?: string } {
  let mergedFrom = aFrom ?? bFrom ?? undefined;
  if (aFrom && bFrom) {
    mergedFrom =
      businessTimeBounds(aFrom).start <= businessTimeBounds(bFrom).start ? aFrom : bFrom;
  }

  let mergedTo = aTo ?? bTo ?? undefined;
  if (aTo && bTo) {
    mergedTo = businessTimeBounds(aTo).end >= businessTimeBounds(bTo).end ? aTo : bTo;
  }

  if (mergedFrom && mergedTo) {
    if (businessTimeBounds(mergedFrom).start >= businessTimeBounds(mergedTo).end) {
      // 保守回退到首条候选的有效区间，避免构造出倒挂区间
      return {
        ...(aFrom ? { effective_from: aFrom } : {}),
        ...(aTo ? { effective_to: aTo } : {}),
      };
    }
  }

  return {
    ...(mergedFrom ? { effective_from: mergedFrom } : {}),
    ...(mergedTo ? { effective_to: mergedTo } : {}),
  };
}

function mergeStatusSuggestions(
  base: CandidateMemory['status_suggestions'],
  incoming: CandidateMemory['status_suggestions'],
): CandidateMemory['status_suggestions'] {
  if (!base) return incoming;
  if (!incoming) return base;
  if (base.status_as_of && incoming.status_as_of) {
    const baseEnd = businessTimeBounds(base.status_as_of).end;
    const incomingEnd = businessTimeBounds(incoming.status_as_of).end;
    if (incomingEnd > baseEnd) return incoming;
  }
  return base;
}

function mergeTwoCandidates(base: CandidateMemory, incoming: CandidateMemory): CandidateMemory {
  const { mergedRefs, rewrittenBody } = mergeSourceRefsAndRewriteBody(base.source_refs, incoming);
  const mergedBody = mergeBodies(base.body, rewrittenBody);

  const combinedPeriods = [
    ...(base.report_periods ?? []),
    ...(incoming.report_periods ?? []),
  ];
  const mergedPeriods = combinedPeriods.length > 0 ? sortReportPeriods(combinedPeriods) : undefined;

  const effectiveBounds =
    base.memory_category === 'company_profile'
      ? mergeEffectiveBounds(
          base.effective_from,
          base.effective_to,
          incoming.effective_from,
          incoming.effective_to,
        )
      : {};

  const mergedStatus = mergeStatusSuggestions(base.status_suggestions, incoming.status_suggestions);

  const payload: CandidateMemory = {
    candidate_id: base.candidate_id,
    company_id: base.company_id,
    memory_category: base.memory_category,
    memory_type: base.memory_type,
    topic_key: base.topic_key,
    title: base.title,
    body: mergedBody,
    source_refs: mergedRefs,
    related_memory_ids: [...new Set([...base.related_memory_ids, ...incoming.related_memory_ids])],
    ...(mergedPeriods !== undefined ? { report_periods: mergedPeriods } : {}),
    ...(base.event_time ?? incoming.event_time
      ? { event_time: base.event_time ?? incoming.event_time }
      : {}),
    ...(base.work_time ?? incoming.work_time
      ? { work_time: base.work_time ?? incoming.work_time }
      : {}),
    ...effectiveBounds,
    ...(mergedStatus !== undefined ? { status_suggestions: mergedStatus } : {}),
  };

  return candidateMemorySchema.parse(payload);
}

function hasOverlappingSources(a: readonly SourceRef[], b: readonly SourceRef[]): boolean {
  const keys = new Set(a.map(sourceRefKey));
  return b.some((ref) => keys.has(sourceRefKey(ref)));
}

function isExactIndependentDuplicate(a: CandidateMemory, b: CandidateMemory): boolean {
  if (
    a.company_id !== b.company_id ||
    a.memory_category !== b.memory_category ||
    a.topic_key !== b.topic_key ||
    a.memory_type !== b.memory_type
  ) {
    return false;
  }

  if (normalizeTextForCompare(a.title) !== normalizeTextForCompare(b.title)) {
    return false;
  }

  if (a.memory_category === 'major_event' && (a.event_time ?? null) !== (b.event_time ?? null)) {
    return false;
  }
  if (a.memory_category === 'review_record' && (a.work_time ?? null) !== (b.work_time ?? null)) {
    return false;
  }
  if (
    a.memory_category === 'tracking_issue' &&
    (a.status_suggestions?.status_as_of ?? null) !== (b.status_suggestions?.status_as_of ?? null)
  ) {
    return false;
  }

  return (
    hasOverlappingSources(a.source_refs, b.source_refs) ||
    normalizeTextForCompare(a.body) === normalizeTextForCompare(b.body)
  );
}

export function deduplicateAndMergeCandidates(
  candidates: readonly CandidateMemory[],
): DeduplicateResult {
  const result: CandidateMemory[] = [];
  const topicIndexByKey = new Map<string, number>();
  let mergedCount = 0;
  let droppedDuplicateCount = 0;

  for (const candidate of candidates) {
    if (
      candidate.memory_category === 'company_profile' ||
      candidate.memory_category === 'financial_characteristics'
    ) {
      const key = `${candidate.company_id}::${candidate.memory_category}::${candidate.topic_key}`;
      const existingIdx = topicIndexByKey.get(key);
      if (existingIdx !== undefined) {
        result[existingIdx] = mergeTwoCandidates(result[existingIdx]!, candidate);
        mergedCount += 1;
      } else {
        topicIndexByKey.set(key, result.length);
        result.push(candidate);
      }
      continue;
    }

    const dupIdx = result.findIndex((existing) => isExactIndependentDuplicate(existing, candidate));
    if (dupIdx !== -1) {
      result[dupIdx] = mergeTwoCandidates(result[dupIdx]!, candidate);
      droppedDuplicateCount += 1;
    } else {
      result.push(candidate);
    }
  }

  return { candidates: result, mergedCount, droppedDuplicateCount };
}
