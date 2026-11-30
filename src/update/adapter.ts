/**
 * Memory Update 确定性适配与双层校验层。
 * 职责：解析不可信 LLM 原始决策 JSON，执行目标白名单、来源白名单、跨类型/跨类别不可变性、
 * 跨版本 source_refs 前缀保序、[Sn] 索引校验、status_change 严格推进校验与降级检索防盲目 ADD 保护，
 * 最终经冻结 1.3.0 updateProposalSchema 兜底输出合法 UpdateProposal 或明确 unresolved 结果。
 * 不调用 Storage 持久化，不读写数据库或文件。
 */
import {
  updateProposalSchema,
  type CandidateMemory,
  type MemoryHit,
  type UpdateProposal,
} from '../domain/memory.js';
import type { RetrievalResult } from '../domain/operations.js';
import {
  businessTimeBounds,
  type SourceRef,
} from '../domain/primitives.js';
import {
  mergeSourceRefsPreservingPrefix,
  sanitizeInlineMetadata,
  sourceRefKey,
  type RetrievalCompletenessAssessment,
} from './prompt-builder.js';
import {
  parseStrictWorkTimeDate,
  rawUpdateDecisionSchema,
  type RawUpdateDecision,
  type RawUpdateSourceRef,
} from './raw-schema.js';

export type AdaptedUpdateOutcome =
  | { kind: 'proposal'; proposal: UpdateProposal }
  | { kind: 'unresolved'; reason: string };

export class UpdateValidationError extends Error {
  readonly stage: 'schema' | 'evidence' | 'target' | 'rule';
  /** 脱敏后的确定性重试反馈摘要，绝不回显不可信模型原始自由文本或伪造 ID。 */
  readonly sanitizedFeedback: string;

  constructor(
    stage: 'schema' | 'evidence' | 'target' | 'rule',
    message: string,
    sanitizedFeedback: string,
  ) {
    super(message);
    this.name = 'UpdateValidationError';
    this.stage = stage;
    this.sanitizedFeedback = sanitizedFeedback;
  }
}

export function stripMarkdownJsonFence(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i.exec(trimmed);
  return fenced?.[1] !== undefined ? fenced[1].trim() : trimmed;
}

function mapRawSourceRef(raw: RawUpdateSourceRef): SourceRef {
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
  const parsed = parseStrictWorkTimeDate(raw);
  if (parsed !== null) return parsed;
  throw new UpdateValidationError(
    'schema',
    'Invalid work_time precision; expected YYYY, YYYY-MM, YYYY-MM-DD, or valid ISO 8601 datetime',
    'proposed_patch.time_info.work_time must be a valid YYYY, YYYY-MM, or YYYY-MM-DD calendar date.',
  );
}

function summarizeSchemaIssuePaths(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey> }>,
): string {
  const fields = [...new Set(issues.map((i) => i.path.map(String).join('.') || '<root>'))];
  return fields.slice(0, 8).join(', ');
}

function parseJsonStrict(rawText: string): unknown {
  try {
    return JSON.parse(stripMarkdownJsonFence(rawText));
  } catch (error) {
    throw new UpdateValidationError(
      'schema',
      `Model output is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      'Output was not valid JSON. Return a single JSON object with exactly the 8 required fields.',
    );
  }
}

function buildScopedSourceWhitelist(refs: readonly SourceRef[]): Set<string> {
  const allowed = new Set<string>();
  for (const ref of refs) allowed.add(sourceRefKey(ref));
  return allowed;
}

function validateEvidenceRefs(
  rawRefs: readonly RawUpdateSourceRef[],
  whitelist: ReadonlySet<string>,
  scopeDescription: string,
): SourceRef[] {
  const mapped: SourceRef[] = [];
  const seen = new Set<string>();
  for (const rawRef of rawRefs) {
    const ref = mapRawSourceRef(rawRef);
    const key = sourceRefKey(ref);
    if (!whitelist.has(key)) {
      throw new UpdateValidationError(
        'evidence',
        `Decision referenced a source_ref outside the allowed scope (${scopeDescription})`,
        `evidence_refs contained a source_ref outside ${scopeDescription}; do not cite sources from unrelated memories or fabricate IDs.`,
      );
    }
    if (!seen.has(key)) {
      seen.add(key);
      mapped.push(ref);
    }
  }
  return mapped;
}

function validateRelatedMemoryIds(
  suggestedIds: readonly string[],
  hitsById: ReadonlyMap<string, MemoryHit>,
  companyId: string,
  excludeMemoryId: string | null,
): string[] {
  const valid: string[] = [];
  const seen = new Set<string>();
  for (const id of suggestedIds) {
    if (excludeMemoryId !== null && id === excludeMemoryId) {
      throw new UpdateValidationError(
        'target',
        'suggested_related_memory_ids cannot include target_memory_id itself',
        'suggested_related_memory_ids must not contain target_memory_id itself.',
      );
    }
    const hit = hitsById.get(id);
    if (!hit || hit.metadata.company_id !== companyId) {
      throw new UpdateValidationError(
        'target',
        'suggested_related_memory_ids contained an unknown or cross-company memory_id',
        'suggested_related_memory_ids may only reference memory_ids listed in the candidate old memories list.',
      );
    }
    if (!seen.has(id)) {
      seen.add(id);
      valid.push(id);
    }
  }
  return valid;
}

function requireKnownTargetHit(
  targetId: string,
  hitsById: ReadonlyMap<string, MemoryHit>,
  companyId: string,
): MemoryHit {
  const hit = hitsById.get(targetId);
  if (!hit || hit.metadata.company_id !== companyId) {
    throw new UpdateValidationError(
      'target',
      'target_memory_id is not in the authorized candidate old memories list',
      'target_memory_id must be selected from the provided candidate old memories list for this company.',
    );
  }
  return hit;
}

function requireActiveTargetHit(
  targetId: string,
  hitsById: ReadonlyMap<string, MemoryHit>,
  companyId: string,
): MemoryHit {
  const hit = requireKnownTargetHit(targetId, hitsById, companyId);
  if (hit.metadata.lifecycle_status !== 'active') {
    throw new UpdateValidationError(
      'target',
      'Cannot apply update/dispute/invalidation to an already invalidated memory',
      'target_memory_id must reference an active memory (lifecycle_status="active"); use SKIP if the candidate merely repeats an invalidated memory without new overriding evidence.',
    );
  }
  return hit;
}

function finalizeProposal(candidateProposal: unknown): UpdateProposal {
  const checked = updateProposalSchema.safeParse(candidateProposal);
  if (!checked.success) {
    const detail = checked.error.issues
      .map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`)
      .join('; ');
    const fields = summarizeSchemaIssuePaths(checked.error.issues);
    throw new UpdateValidationError(
      'schema',
      `Frozen UpdateProposal validation failed: ${detail}`,
      `Proposal failed frozen 1.3.0 validation at field(s): ${fields}. Verify [S1]..[Sn] markers match the pre-numbered source list, valid calendar dates, and status constraints.`,
    );
  }
  return checked.data;
}

export function adaptRawUpdateDecision(params: {
  raw: RawUpdateDecision;
  candidate: CandidateMemory;
  retrieval: RetrievalResult;
  completeness: RetrievalCompletenessAssessment;
}): AdaptedUpdateOutcome {
  const { raw, candidate, retrieval, completeness } = params;
  const companyId = candidate.company_id;

  if (raw.decision_status === 'unresolved') {
    return {
      kind: 'unresolved',
      reason:
        sanitizeInlineMetadata(raw.reason, 400) ||
        'Model returned unresolved without a readable reason',
    };
  }

  const hits: readonly MemoryHit[] =
    retrieval.status === 'OK' || retrieval.status === 'NO_MATCH'
      ? (retrieval.data?.hits ?? [])
      : [];
  const hitsById = new Map<string, MemoryHit>();
  for (const hit of hits) {
    hitsById.set(hit.metadata.memory_id, hit);
  }

  if (raw.action === 'ADD') {
    // 检索降级或候选池截断时，确定性拦截 ADD，转入 unresolved 保护，防止重复建卡
    if (completeness.retrievalStatus === 'degraded' || completeness.candidatePoolTruncated) {
      const reasons = completeness.degradationReasons.join('; ') || 'retrieval coverage incomplete';
      return {
        kind: 'unresolved',
        reason: `Retrieval coverage is degraded/truncated (${reasons}); refusing blind ADD`,
      };
    }

    // ADD 仅允许使用新候选自身的 source_refs，禁止混入无关旧记忆的来源
    const mappedEvidenceRefs = validateEvidenceRefs(
      raw.evidence_refs,
      buildScopedSourceWhitelist(candidate.source_refs),
      'candidate.source_refs',
    );

    const validatedCandidateRelated = validateRelatedMemoryIds(
      candidate.related_memory_ids,
      hitsById,
      companyId,
      null,
    );
    const validatedRelated = validateRelatedMemoryIds(
      raw.suggested_related_memory_ids,
      hitsById,
      companyId,
      null,
    );
    const mergedRelated = [...new Set([...validatedCandidateRelated, ...validatedRelated])];

    // ADD 证据须覆盖候选记忆自带来源，确保继承的 status_suggestions.evidence_refs 恒为双子集
    const proposalEvidenceRefs = mergeSourceRefsPreservingPrefix(
      candidate.source_refs,
      mappedEvidenceRefs,
    );

    const proposedMemory = {
      memory_category: candidate.memory_category,
      memory_type: candidate.memory_type,
      topic_key: candidate.topic_key,
      title: candidate.title,
      ...(candidate.subject_key !== undefined ? { subject_key: candidate.subject_key } : {}),
      source_refs: candidate.source_refs,
      ...(candidate.effective_from !== undefined
        ? { effective_from: candidate.effective_from }
        : {}),
      ...(candidate.effective_to !== undefined ? { effective_to: candidate.effective_to } : {}),
      ...(candidate.report_periods !== undefined
        ? { report_periods: sortReportPeriods(candidate.report_periods) }
        : {}),
      ...(candidate.event_time !== undefined ? { event_time: candidate.event_time } : {}),
      ...(candidate.work_time !== undefined ? { work_time: candidate.work_time } : {}),
      related_memory_ids: mergedRelated,
      body: candidate.body,
    };

    // 独立风险首建（MF-1）：DefaultMemoryExtraction 不输出 risk_status，
    // 而 SourceStorage.validateApproval 要求 StateApprover 的状态键严格对齐 proposal.status_suggestions。
    // 因此 ADD 新建 memory_type='risk' 且候选未自带 risk_status 时，确定性补充初始建议 risk_status='identified'（仍须 StateApprover 批准）。
    const baseSuggestions = candidate.status_suggestions;
    let statusSuggestions:
      | {
          origin: 'update';
          verification_status?: 'unverified' | 'pending' | 'verified' | 'disputed';
          tracking_status?: string;
          status_as_of?: string;
          risk_status?: string;
          reason: string;
          evidence_refs: SourceRef[];
        }
      | undefined;

    if (candidate.memory_type === 'risk' && baseSuggestions?.risk_status == null) {
      statusSuggestions = {
        ...(baseSuggestions?.verification_status !== undefined
          ? { verification_status: baseSuggestions.verification_status }
          : {}),
        ...(baseSuggestions?.tracking_status != null
          ? {
              tracking_status: baseSuggestions.tracking_status,
              ...(baseSuggestions.status_as_of != null
                ? { status_as_of: baseSuggestions.status_as_of }
                : {}),
            }
          : {}),
        risk_status: 'identified',
        origin: 'update',
        reason: baseSuggestions?.reason ?? raw.reason,
        evidence_refs: baseSuggestions?.evidence_refs ?? proposalEvidenceRefs,
      };
    } else if (baseSuggestions) {
      statusSuggestions = {
        ...(baseSuggestions.verification_status !== undefined
          ? { verification_status: baseSuggestions.verification_status }
          : {}),
        ...(baseSuggestions.tracking_status != null
          ? {
              tracking_status: baseSuggestions.tracking_status,
              ...(baseSuggestions.status_as_of != null
                ? { status_as_of: baseSuggestions.status_as_of }
                : {}),
            }
          : {}),
        ...(baseSuggestions.risk_status != null ? { risk_status: baseSuggestions.risk_status } : {}),
        origin: 'update',
        reason: baseSuggestions.reason,
        evidence_refs: baseSuggestions.evidence_refs,
      };
    }

    const proposal = finalizeProposal({
      action: 'ADD',
      subtype: 'new',
      target_memory_id: null,
      expected_version: null,
      change_reason: raw.reason,
      evidence_refs: proposalEvidenceRefs,
      proposed_memory: proposedMemory,
      ...(statusSuggestions !== undefined ? { status_suggestions: statusSuggestions } : {}),
    });
    return { kind: 'proposal', proposal };
  }

  if (raw.action === 'SKIP') {
    if (raw.target_memory_id === null) {
      const mappedEvidenceRefs = validateEvidenceRefs(
        raw.evidence_refs,
        buildScopedSourceWhitelist(candidate.source_refs),
        'candidate.source_refs',
      );
      const proposal = finalizeProposal({
        action: 'SKIP',
        subtype: 'low_value',
        target_memory_id: null,
        expected_version: null,
        change_reason: raw.reason,
        evidence_refs: mappedEvidenceRefs,
      });
      return { kind: 'proposal', proposal };
    }

    // SKIP 允许命中同企业 active 或 invalidated 目标记忆（防止重复录入已失效内容导致错误事实复活）
    const targetHit = requireKnownTargetHit(raw.target_memory_id, hitsById, companyId);
    const mappedEvidenceRefs = validateEvidenceRefs(
      raw.evidence_refs,
      buildScopedSourceWhitelist([...targetHit.metadata.source_refs, ...candidate.source_refs]),
      'the selected target memory and candidate source_refs',
    );
    const proposal = finalizeProposal({
      action: 'SKIP',
      subtype: 'duplicate',
      target_memory_id: targetHit.metadata.memory_id,
      expected_version: targetHit.metadata.version,
      change_reason: raw.reason,
      evidence_refs: mappedEvidenceRefs,
    });
    return { kind: 'proposal', proposal };
  }

  if (raw.action === 'INVALIDATE') {
    const targetHit = requireActiveTargetHit(raw.target_memory_id!, hitsById, companyId);
    const mappedEvidenceRefs = validateEvidenceRefs(
      raw.evidence_refs,
      buildScopedSourceWhitelist([...targetHit.metadata.source_refs, ...candidate.source_refs]),
      'the selected target memory and candidate source_refs',
    );
    const proposal = finalizeProposal({
      action: 'INVALIDATE',
      subtype: 'invalid',
      target_memory_id: targetHit.metadata.memory_id,
      expected_version: targetHit.metadata.version,
      change_reason: raw.reason,
      evidence_refs: mappedEvidenceRefs,
    });
    return { kind: 'proposal', proposal };
  }

  // UPDATE 或 FLAG_DISPUTE
  const targetHit = requireActiveTargetHit(raw.target_memory_id!, hitsById, companyId);
  const targetMeta = targetHit.metadata;
  const patch = raw.proposed_patch!;

  if (
    candidate.subject_key && targetMeta.subject_key &&
    candidate.subject_key !== targetMeta.subject_key &&
    !(raw.action === 'FLAG_DISPUTE' && candidate.memory_category === 'review_record' && targetMeta.memory_category !== 'review_record')
  ) {
    throw new UpdateValidationError(
      'rule',
      'Explicit subject_key mismatch between candidate and selected target',
      'Do not UPDATE or merge a dispute into a different explicit subject. Use ADD with a related memory link or return unresolved.',
    );
  }

  if (raw.action === 'UPDATE') {
    // 硬红线：禁止跨类别、跨主题、以及 regulatory_issue <-> risk 原地互转
    if (candidate.memory_category !== targetMeta.memory_category) {
      throw new UpdateValidationError(
        'rule',
        `Cross-category UPDATE rejected (${candidate.memory_category} -> ${targetMeta.memory_category})`,
        'Cannot UPDATE a target memory with a different memory_category. Use ADD (with suggested_related_memory_ids if related) or unresolved.',
      );
    }
    if (candidate.memory_type !== targetMeta.memory_type) {
      throw new UpdateValidationError(
        'rule',
        `Cross-type UPDATE rejected (${candidate.memory_type} -> ${targetMeta.memory_type})`,
        'Cannot UPDATE across different memory_type (such as regulatory_issue vs risk). Keep the existing memory and use ADD with suggested_related_memory_ids.',
      );
    }
    if (candidate.topic_key !== targetMeta.topic_key) {
      throw new UpdateValidationError(
        'rule',
        `Cross-topic UPDATE rejected (${candidate.topic_key} -> ${targetMeta.topic_key})`,
        'Cannot UPDATE a target memory with a different topic_key. Select a same-topic memory or use ADD with suggested_related_memory_ids.',
      );
    }
  } else {
    // FLAG_DISPUTE 边界校验：始终禁止 regulatory_issue <-> risk 跨类型误匹配；
    // 除 review_record（核查/人工反馈记录）显式允许对既有事实/事件/跟踪记忆发起争议外，其余类别须保持同类别、同类型、同主题
    if (
      candidate.memory_category === 'tracking_issue' &&
      targetMeta.memory_category === 'tracking_issue' &&
      candidate.memory_type !== targetMeta.memory_type
    ) {
      throw new UpdateValidationError(
        'rule',
        `Cross-type FLAG_DISPUTE rejected (${candidate.memory_type} -> ${targetMeta.memory_type})`,
        'Cannot FLAG_DISPUTE across regulatory_issue and risk. Keep the existing memory and ADD the distinct object with suggested_related_memory_ids.',
      );
    }
    if (candidate.memory_category !== 'review_record') {
      if (
        candidate.memory_category !== targetMeta.memory_category ||
        candidate.memory_type !== targetMeta.memory_type ||
        candidate.topic_key !== targetMeta.topic_key
      ) {
        throw new UpdateValidationError(
          'rule',
          `Cross-category/topic FLAG_DISPUTE rejected (${candidate.memory_category}/${candidate.topic_key} -> ${targetMeta.memory_category}/${targetMeta.topic_key})`,
          'FLAG_DISPUTE requires matching memory_category, memory_type, and topic_key (unless the candidate is a review_record). Choose a matching memory, ADD, or unresolved.',
        );
      }
    }
  }

  const validatedCandidateRelated = validateRelatedMemoryIds(
    candidate.related_memory_ids.filter((id) => id !== targetMeta.memory_id),
    hitsById,
    companyId,
    targetMeta.memory_id,
  );
  const validatedRelated = validateRelatedMemoryIds(
    raw.suggested_related_memory_ids,
    hitsById,
    companyId,
    targetMeta.memory_id,
  );
  const mergedRelated = [
    ...new Set([
      ...targetMeta.related_memory_ids,
      ...validatedCandidateRelated,
      ...validatedRelated,
    ]),
  ].filter((id) => id !== targetMeta.memory_id);

  // 严格前缀保序合并，与 prompt-builder 预编号的 [S1]..[Sm] 100% 一致；
  // evidence_refs 严格限定在此集合内，杜绝无关 hit 来源污染或产生幽灵 [Sn] 槽位
  const finalSourceRefs = mergeSourceRefsPreservingPrefix(
    targetMeta.source_refs,
    candidate.source_refs,
  );
  const mappedEvidenceRefs = validateEvidenceRefs(
    raw.evidence_refs,
    buildScopedSourceWhitelist(finalSourceRefs),
    'the selected target memory and candidate source_refs',
  );

  // 按目标记忆所属类别严格过滤时间字段（非适用字段不写入 proposed_memory）
  // 区分 time_info === null（保留旧记忆时间并吸收同类别候选新增报告期/缺失时间锚点）与 time_info !== null（显式更新/纠错）
  const category = targetMeta.memory_category;
  const sameCategory = candidate.memory_category === category;
  const timeInfo = patch.time_info;
  const isCorrect = raw.action === 'UPDATE' && raw.subtype === 'correct';

  let reportPeriods: string[] | undefined;
  if (isCorrect && timeInfo !== null) {
    reportPeriods =
      timeInfo.report_periods.length > 0 ? sortReportPeriods(timeInfo.report_periods) : undefined;
  } else {
    const combined = [
      ...(targetMeta.report_periods ?? []),
      ...(timeInfo?.report_periods ?? []),
      ...(sameCategory && !isCorrect ? (candidate.report_periods ?? []) : []),
    ];
    reportPeriods = combined.length > 0 ? sortReportPeriods(combined) : undefined;
  }

  const candidateEventTime = sameCategory ? (candidate.event_time ?? null) : null;
  const candidateWorkTime = sameCategory ? (candidate.work_time ?? null) : null;
  const candidateEffectiveFrom = sameCategory ? (candidate.effective_from ?? null) : null;
  const candidateEffectiveTo = sameCategory ? (candidate.effective_to ?? null) : null;

  const eventTime =
    category !== 'major_event'
      ? null
      : isCorrect && timeInfo !== null
        ? timeInfo.event_time
        : (timeInfo?.event_time ?? targetMeta.event_time ?? candidateEventTime);

  const workTime =
    category !== 'review_record'
      ? null
      : isCorrect && timeInfo !== null
        ? normalizeWorkTimeStrict(timeInfo.work_time)
        : (normalizeWorkTimeStrict(timeInfo?.work_time ?? null) ??
          targetMeta.work_time ??
          candidateWorkTime);

  let effectiveFrom: string | null = null;
  let effectiveTo: string | null = null;
  if (category === 'company_profile') {
    if (timeInfo === null) {
      effectiveFrom = targetMeta.effective_from ?? candidateEffectiveFrom;
      effectiveTo = targetMeta.effective_to ?? (effectiveFrom === targetMeta.effective_from ? candidateEffectiveTo : null);
    } else if (isCorrect) {
      effectiveFrom = timeInfo.effective_from;
      effectiveTo = timeInfo.effective_to;
    } else {
      effectiveFrom = timeInfo.effective_from ?? targetMeta.effective_from ?? candidateEffectiveFrom;
      if (timeInfo.effective_to !== null) {
        effectiveTo = timeInfo.effective_to;
      } else {
        const fromUpdated =
          timeInfo.effective_from !== null &&
          timeInfo.effective_from !== (targetMeta.effective_from ?? null);
        const wouldReverse =
          effectiveFrom !== null &&
          targetMeta.effective_to != null &&
          businessTimeBounds(effectiveFrom).start >=
            businessTimeBounds(targetMeta.effective_to).end;
        effectiveTo = fromUpdated || wouldReverse ? null : (targetMeta.effective_to ?? null);
      }
    }
  }

  const proposedMemory = {
    memory_category: targetMeta.memory_category,
    memory_type: targetMeta.memory_type,
    topic_key: targetMeta.topic_key,
    title: patch.title ?? targetMeta.title,
    ...(targetMeta.subject_key !== undefined ? { subject_key: targetMeta.subject_key } : {}),
    source_refs: finalSourceRefs,
    ...(effectiveFrom !== null ? { effective_from: effectiveFrom } : {}),
    ...(effectiveTo !== null ? { effective_to: effectiveTo } : {}),
    ...(reportPeriods !== undefined && reportPeriods.length > 0
      ? { report_periods: reportPeriods }
      : {}),
    ...(eventTime !== null ? { event_time: eventTime } : {}),
    ...(workTime !== null ? { work_time: workTime } : {}),
    related_memory_ids: mergedRelated,
    body: patch.body_markdown,
  };

  if (raw.action === 'FLAG_DISPUTE') {
    // 冻结 1.3.0 的 FLAG_DISPUTE 不接受 status_suggestions（Storage 自动置 verification_status='disputed'），
    // 吸收模型输出的 verification_status_proposal='disputed'，拒绝夹带跟踪/风险或矛盾核验状态变更。
    if (patch.tracking_status_proposal !== null || patch.risk_status_proposal !== null) {
      throw new UpdateValidationError(
        'rule',
        'FLAG_DISPUTE cannot carry tracking_status_proposal or risk_status_proposal',
        'FLAG_DISPUTE must set tracking_status_proposal and risk_status_proposal to null; only verification_status_proposal ("disputed" or null) is allowed.',
      );
    }
    if (
      patch.verification_status_proposal !== null &&
      patch.verification_status_proposal !== 'disputed'
    ) {
      throw new UpdateValidationError(
        'rule',
        'FLAG_DISPUTE verification_status_proposal must be "disputed" or null',
        'FLAG_DISPUTE may only set verification_status_proposal to "disputed" or null.',
      );
    }

    // 争议提案必须同时保留旧来源与本次冲突新来源，且全部包含在 finalSourceRefs 中
    const disputeEvidenceRefs = mergeSourceRefsPreservingPrefix(
      targetMeta.source_refs,
      mergeSourceRefsPreservingPrefix(mappedEvidenceRefs, candidate.source_refs),
    );

    const proposal = finalizeProposal({
      action: 'FLAG_DISPUTE',
      subtype: 'conflict',
      target_memory_id: targetMeta.memory_id,
      expected_version: targetMeta.version,
      change_reason: raw.reason,
      evidence_refs: disputeEvidenceRefs,
      proposed_memory: proposedMemory,
    });
    return { kind: 'proposal', proposal };
  }

  // action === 'UPDATE'
  const subtype = raw.subtype!;
  if (subtype === 'corroborate') {
    const priorKeys = new Set(targetMeta.source_refs.map(sourceRefKey));
    const hasNewSource = mappedEvidenceRefs.some((ref) => !priorKeys.has(sourceRefKey(ref)));
    if (!hasNewSource) {
      throw new UpdateValidationError(
        'rule',
        'UPDATE/corroborate requires at least one new source_ref not already in the target memory',
        'UPDATE/corroborate must introduce at least one independent source_ref not already recorded in the target memory; use SKIP for repeated excerpts from the same source.',
      );
    }
  }
  const trackingProposal = patch.tracking_status_proposal;
  const riskProposal = patch.risk_status_proposal;
  const verificationProposal = patch.verification_status_proposal;
  const rawStatusAsOf = timeInfo?.status_as_of ?? null;

  if (trackingProposal !== null && category !== 'tracking_issue') {
    throw new UpdateValidationError(
      'rule',
      'tracking_status_proposal is only applicable to tracking_issue memories',
      'Set tracking_status_proposal to null for non-tracking_issue memories.',
    );
  }
  if (rawStatusAsOf !== null && trackingProposal === null) {
    throw new UpdateValidationError(
      'schema',
      'proposed_patch.time_info.status_as_of cannot be non-null when tracking_status_proposal is null',
      category === 'tracking_issue'
        ? 'When setting proposed_patch.time_info.status_as_of (including when correcting an observation date), tracking_status_proposal must also be non-null (repeat the current tracking_status if unchanged).'
        : 'Set proposed_patch.time_info.status_as_of to null for non-tracking_issue memories.',
    );
  }
  if (riskProposal !== null && targetMeta.memory_type !== 'risk') {
    throw new UpdateValidationError(
      'rule',
      'risk_status_proposal is only applicable to memory_type="risk"',
      'Set risk_status_proposal to null unless target memory_type is "risk".',
    );
  }

  let effectiveStatusAsOf: string | null = null;
  if (trackingProposal !== null) {
    effectiveStatusAsOf =
      rawStatusAsOf ??
      (candidate.status_suggestions?.tracking_status === trackingProposal
        ? (candidate.status_suggestions.status_as_of ?? null)
        : null);
    if (effectiveStatusAsOf === null) {
      throw new UpdateValidationError(
        'schema',
        'tracking_status_proposal requires a valid status_as_of date',
        'When tracking_status_proposal is non-null, proposed_patch.time_info.status_as_of must be provided as YYYY, YYYY-MM, or YYYY-MM-DD.',
      );
    }
  }

  if (subtype === 'status_change') {
    if (category !== 'tracking_issue') {
      throw new UpdateValidationError(
        'rule',
        'UPDATE/status_change only applies to tracking_issue memories',
        'status_change subtype only applies to tracking_issue memories; choose evolve, refine, correct, or corroborate instead.',
      );
    }
    if (trackingProposal === null && riskProposal === null) {
      throw new UpdateValidationError(
        'rule',
        'UPDATE/status_change requires tracking_status_proposal or risk_status_proposal',
        'When subtype is status_change, provide a non-null tracking_status_proposal (with time_info.status_as_of) and/or risk_status_proposal.',
      );
    }

    const nextTracking = trackingProposal ?? targetMeta.tracking_status ?? null;
    const nextRisk = riskProposal ?? targetMeta.risk_status ?? null;
    const nextStatusAsOf = effectiveStatusAsOf ?? targetMeta.status_as_of ?? null;

    if (
      nextStatusAsOf !== null &&
      targetMeta.status_as_of != null &&
      businessTimeBounds(nextStatusAsOf).start < businessTimeBounds(targetMeta.status_as_of).start
    ) {
      throw new UpdateValidationError(
        'rule',
        'UPDATE/status_change cannot regress status_as_of earlier than previous observation',
        'status_change cannot set status_as_of earlier than the existing status_as_of; use subtype="correct" for correcting historical dates.',
      );
    }

    const statusChanged =
      nextRisk !== (targetMeta.risk_status ?? null) ||
      nextTracking !== (targetMeta.tracking_status ?? null);
    const observationAdvanced =
      nextTracking !== null &&
      nextStatusAsOf !== null &&
      targetMeta.status_as_of != null &&
      businessTimeBounds(nextStatusAsOf).start > businessTimeBounds(targetMeta.status_as_of).start;

    if (!statusChanged && !observationAdvanced) {
      throw new UpdateValidationError(
        'rule',
        'UPDATE/status_change requires tracking/risk status change or a strictly later status_as_of',
        'status_change requires either a changed tracking_status/risk_status or a strictly later status_as_of; otherwise choose evolve, refine, corroborate, or SKIP.',
      );
    }
  }

  const hasAnyStatusSuggestion =
    trackingProposal !== null || riskProposal !== null || verificationProposal !== null;

  const statusSuggestions = hasAnyStatusSuggestion
    ? {
        origin: 'update' as const,
        ...(verificationProposal !== null ? { verification_status: verificationProposal } : {}),
        ...(trackingProposal !== null
          ? { tracking_status: trackingProposal, status_as_of: effectiveStatusAsOf! }
          : {}),
        ...(riskProposal !== null ? { risk_status: riskProposal } : {}),
        reason: raw.reason,
        evidence_refs: mappedEvidenceRefs,
      }
    : undefined;

  const proposal = finalizeProposal({
    action: 'UPDATE',
    subtype,
    target_memory_id: targetMeta.memory_id,
    expected_version: targetMeta.version,
    change_reason: raw.reason,
    evidence_refs: mappedEvidenceRefs,
    proposed_memory: proposedMemory,
    ...(statusSuggestions !== undefined ? { status_suggestions: statusSuggestions } : {}),
  });

  return { kind: 'proposal', proposal };
}

export function parseAndAdaptUpdateDecision(params: {
  rawText: string;
  candidate: CandidateMemory;
  retrieval: RetrievalResult;
  completeness: RetrievalCompletenessAssessment;
}): AdaptedUpdateOutcome {
  const parsedJson = parseJsonStrict(params.rawText);
  const rawCheck = rawUpdateDecisionSchema.safeParse(parsedJson);
  if (!rawCheck.success) {
    const detail = rawCheck.error.issues
      .map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`)
      .join('; ');
    const fields = summarizeSchemaIssuePaths(rawCheck.error.issues);
    throw new UpdateValidationError(
      'schema',
      `Raw update decision schema violation: ${detail}`,
      `Output violated the update JSON schema at field(s): ${fields}. Follow the strict action/subtype/target_memory_id/proposed_patch matrix.`,
    );
  }

  return adaptRawUpdateDecision({
    raw: rawCheck.data,
    candidate: params.candidate,
    retrieval: params.retrieval,
    completeness: params.completeness,
  });
}
