/**
 * 批内候选记忆去重与归并层。
 * - company_profile / financial_characteristics：同 (company_id, memory_category, topic_key, subject_key)
 *   确定性归并，同步合并 source_refs、单遍重排正文 [Sn] 编号（不改写前导零标记）、保留全部印证 [Sn] 并升序合并 report_periods。
 * - major_event / tracking_issue / review_record：仅在核心身份（subject_key、标题、时间锚点、状态建议）一致
 *   且正文归一化相等或包含时才去重，绝不因共享来源而误合并不同独立事件、跟踪事项或工作记录。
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
 * 单遍重写正文中的合法 [Sn] 一基索引标记，避免链式替换冲突，且不静默改写前导零（如 [S01]）。
 */
export function rewriteSourceMarkers(body: string, indexMap: ReadonlyMap<number, number>): string {
  return body.replace(/\[S(\d+)\]/g, (full, digits: string) => {
    const oldIndex = Number(digits);
    if (!Number.isSafeInteger(oldIndex) || String(oldIndex) !== digits) {
      return full;
    }
    const nextIndex = indexMap.get(oldIndex);
    return nextIndex !== undefined ? `[S${nextIndex}]` : full;
  });
}

function extractValidMarkerIndices(body: string): number[] {
  const seen = new Set<number>();
  const ordered: number[] = [];
  for (const match of body.matchAll(/\[S(\d+)\]/g)) {
    const digits = match[1]!;
    const idx = Number(digits);
    if (Number.isSafeInteger(idx) && idx >= 1 && String(idx) === digits && !seen.has(idx)) {
      seen.add(idx);
      ordered.push(idx);
    }
  }
  return ordered;
}

function appendMissingSourceMarkers(retainedBody: string, discardedBody: string): string {
  const existing = new Set(extractValidMarkerIndices(retainedBody));
  const missing = extractValidMarkerIndices(discardedBody).filter((idx) => !existing.has(idx));
  if (missing.length === 0) return retainedBody;

  const suffix = missing.map((idx) => `[S${idx}]`).join('');
  const trimmed = retainedBody.trimEnd();
  // 若末尾是中英文句末标点，将补充引用插在标点之前保持排版自然
  const trailingPunct = /([。！？.!?]+)$/.exec(trimmed);
  if (trailingPunct) {
    return `${trimmed.slice(0, trimmed.length - trailingPunct[1]!.length)}${suffix}${trailingPunct[1]!}`;
  }
  return `${trimmed}${suffix}`;
}

function normalizeTextForCompare(text: string): string {
  return text
    .toLowerCase()
    .replace(/\[s\d+\]/gi, '')
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

function isBodyDuplicateOrSubsumed(aBody: string, bBody: string): boolean {
  const normA = normalizeTextForCompare(aBody);
  const normB = normalizeTextForCompare(bBody);
  if (!normA || !normB) return false;
  return normA === normB || normA.includes(normB) || normB.includes(normA);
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
    return appendMissingSourceMarkers(baseBody, incomingBody);
  }
  if (normIncoming.includes(normBase)) {
    return appendMissingSourceMarkers(incomingBody, baseBody);
  }
  return `${baseBody.trimEnd()}\n\n${incomingBody.trimStart()}`;
}

/**
 * 有效期并集语义：
 * - effective_to 为空表示“至今持续有效（上界 +∞）”，只有双方均有限时才取较晚者；
 * - effective_from 为空表示“下界未限定（-∞）”，只有双方均有限时才取较早者。
 */
function mergeEffectiveBounds(
  aFrom: string | null | undefined,
  aTo: string | null | undefined,
  bFrom: string | null | undefined,
  bTo: string | null | undefined,
): { effective_from?: string; effective_to?: string } {
  const mergedFrom =
    aFrom && bFrom
      ? businessTimeBounds(aFrom).start <= businessTimeBounds(bFrom).start
        ? aFrom
        : bFrom
      : undefined;

  const mergedTo =
    aTo && bTo
      ? businessTimeBounds(aTo).end >= businessTimeBounds(bTo).end
        ? aTo
        : bTo
      : undefined;

  if (mergedFrom && mergedTo) {
    if (businessTimeBounds(mergedFrom).start >= businessTimeBounds(mergedTo).end) {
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
  const combinedEvidence: SourceRef[] = [...base.evidence_refs];
  const seen = new Set(combinedEvidence.map(sourceRefKey));
  for (const ref of incoming.evidence_refs) {
    const key = sourceRefKey(ref);
    if (!seen.has(key)) {
      seen.add(key);
      combinedEvidence.push(ref);
    }
  }
  if (base.status_as_of && incoming.status_as_of) {
    const baseEnd = businessTimeBounds(base.status_as_of).end;
    const incomingEnd = businessTimeBounds(incoming.status_as_of).end;
    if (incomingEnd > baseEnd) {
      return { ...incoming, evidence_refs: combinedEvidence };
    }
  }
  return { ...base, evidence_refs: combinedEvidence };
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
  const mergedSubjectKey = base.subject_key ?? incoming.subject_key;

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
    ...(mergedSubjectKey !== undefined ? { subject_key: mergedSubjectKey } : {}),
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

function isExactIndependentDuplicate(a: CandidateMemory, b: CandidateMemory): boolean {
  if (
    a.company_id !== b.company_id ||
    a.memory_category !== b.memory_category ||
    a.topic_key !== b.topic_key ||
    a.memory_type !== b.memory_type
  ) {
    return false;
  }

  if ((a.subject_key ?? null) !== (b.subject_key ?? null)) {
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
  if (a.memory_category === 'tracking_issue') {
    if (
      (a.status_suggestions?.tracking_status ?? null) !==
        (b.status_suggestions?.tracking_status ?? null) ||
      (a.status_suggestions?.risk_status ?? null) !==
        (b.status_suggestions?.risk_status ?? null) ||
      (a.status_suggestions?.status_as_of ?? null) !==
        (b.status_suggestions?.status_as_of ?? null)
    ) {
      return false;
    }
  }

  // 绝不因共享同一 Chunk 就合并正文不同的独立事件/事项；必须正文高度一致（相等或包含）
  return isBodyDuplicateOrSubsumed(a.body, b.body);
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
      const subjectPart = candidate.subject_key ?? '';
      const key = `${candidate.company_id}::${candidate.memory_category}::${candidate.topic_key}::${subjectPart}`;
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
