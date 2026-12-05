/**
 * Local-only runtime loader & strict V1.3 1.3.0 validator for external ViewModel JSON bundles.
 * Runs purely in browser memory (or dev-server memory); never persists real company data
 * into Git, demo-data.ts, or production build artifacts.
 */

import type { CompanyDataset } from './demo-data.js';
import type {
  AsOfPreset,
  CompanyOverview,
  CompetingHypothesisView,
  CuratedFollowUpFocusItem,
  CuratedMemoryBasisRef,
  CuratedSynthesisRecord,
  DisputeSideView,
  LocalSimulationStatus,
  MemoryEventView,
  MemorySnapshotView,
  MemorySourceBinding,
  ReportPeriod,
  SourceDataOrigin,
  SourceDocumentView,
  SourceRefView,
  SourceSegmentView,
  SynthesisHighlightTerm,
} from './memory-client.js';
import {
  CATEGORY_MAP,
  EVENT_ACTION_LABELS,
  EVENT_SUBTYPE_LABELS,
  isActiveRisk,
  LIFECYCLE_LABELS,
  RISK_LABELS,
  TOPIC_MAP,
  TRACKING_LABELS,
  VERIFICATION_LABELS,
  type EventAction,
  type EventSubtype,
  type LifecycleStatus,
  type MemoryCategory,
  type MemoryType,
  type RiskStatus,
  type TrackingStatus,
  type VerificationStatus,
} from './taxonomy.js';
import {
  compareUtcTimestamps,
  isValidReportPeriod,
  parseStrictUtcMillis,
} from './validation.js';
import {
  classifySourceProvenance,
  getSourceProvenancePrefix,
} from './source-provenance.js';

export type { LocalSimulationStatus };
export { classifySourceProvenance, getSourceProvenancePrefix };

export type LoadedCompanyDataset = CompanyDataset & {
  curated_syntheses?: CuratedSynthesisRecord[] | undefined;
};

export interface ParsedSimulationBundle {
  datasets: LoadedCompanyDataset[];
  label: string;
  scope: string | null;
  complianceNotice: string | null;
  schemaVersion: string;
  dataOrigin: SourceDataOrigin;
  synthetic: boolean;
}

type StoredEvent = Omit<MemoryEventView, 'before_snapshot' | 'after_snapshot'>;

const SUPPORTED_SCHEMA_VERSIONS = new Set<string>([
  '1.3.0',
  'V1.3-frozen-1.3.0-frontend-viewmodel',
]);

const VALID_DATA_ORIGINS = new Set<SourceDataOrigin>(['real_disclosure', 'synthetic', 'unknown']);
const VALID_CATEGORIES = new Set<string>(Object.keys(CATEGORY_MAP));
const VALID_LIFECYCLE = new Set<string>(Object.keys(LIFECYCLE_LABELS));
const VALID_VERIFICATION = new Set<string>(Object.keys(VERIFICATION_LABELS));
const VALID_TRACKING = new Set<string>(Object.keys(TRACKING_LABELS));
const VALID_RISK = new Set<string>(Object.keys(RISK_LABELS));
const VALID_ACTIONS = new Set<string>(Object.keys(EVENT_ACTION_LABELS));
const VALID_SUBTYPES = new Set<string>(Object.keys(EVENT_SUBTYPE_LABELS));
const VALID_ROLES = new Set<NonNullable<SourceSegmentView['role']>>(['user', 'assistant', 'system', 'tool']);
const VALID_ACTOR_TYPES = new Set<MemoryEventView['actor']['type']>(['system', 'agent', 'human']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown, fieldPath: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`数据包字段缺失或非有效字符串：${fieldPath}`);
  }
  return value.trim();
}

function asString(value: unknown, fieldPath: string): string {
  if (typeof value !== 'string') {
    throw new Error(`数据包字段必须为字符串：${fieldPath}`);
  }
  return value;
}

function asOptionalString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.trim() : fallback;
}

function asNullableString(value: unknown, fieldPath: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') {
    throw new Error(`数据包字段必须为字符串或 null：${fieldPath}`);
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asUtcTimestamp(value: unknown, fieldPath: string): string {
  const str = asNonEmptyString(value, fieldPath);
  if (parseStrictUtcMillis(str) === null) {
    throw new Error(
      `数据包字段不符合 V1.3 冻结 UTC 毫秒时间戳契约（YYYY-MM-DDTHH:mm:ss.SSSZ 且须为有效日历日期）：${fieldPath}=${str}`,
    );
  }
  return str;
}

function asNullableUtcTimestamp(value: unknown, fieldPath: string): string | null {
  if (value === null || value === undefined) return null;
  return asUtcTimestamp(value, fieldPath);
}

function asReportPeriod(value: unknown, fieldPath: string): ReportPeriod {
  const str = asNonEmptyString(value, fieldPath);
  if (!isValidReportPeriod(str)) {
    throw new Error(`数据包字段不符合冻结报告期格式（YYYY/YYYYQ[1-4]/YYYYH[1-2]）：${fieldPath}=${str}`);
  }
  return str;
}

function asReportPeriodArray(value: unknown, fieldPath: string): ReportPeriod[] {
  if (!Array.isArray(value)) {
    throw new Error(`数据包字段必须为数组：${fieldPath}`);
  }
  return value.map((item, idx) => asReportPeriod(item, `${fieldPath}[${idx}]`));
}

function asStringArray(value: unknown, fieldPath: string): string[] {
  if (!Array.isArray(value)) {
    throw new Error(`数据包字段必须为字符串数组：${fieldPath}`);
  }
  return value.map((item, idx) => asNonEmptyString(item, `${fieldPath}[${idx}]`));
}

function asOptionalStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

function asPositiveInt(value: unknown, fieldPath: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new Error(`数据包字段必须为正整数：${fieldPath}`);
  }
  return value;
}

function parseDataOriginField(value: unknown, fieldPath: string): SourceDataOrigin | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !VALID_DATA_ORIGINS.has(value as SourceDataOrigin)) {
    throw new Error(`数据包来源属性无效（允许 real_disclosure / synthetic / unknown）：${fieldPath}`);
  }
  return value as SourceDataOrigin;
}

function parseOptionalBoolean(value: unknown, fieldPath: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') {
    throw new Error(`数据包布尔字段类型无效：${fieldPath}`);
  }
  return value;
}

function resolveBundleProvenance(meta: Record<string, unknown>): {
  dataOrigin: SourceDataOrigin;
  synthetic: boolean;
} {
  const rawOrigin = parseDataOriginField(meta.data_origin, 'data_origin');
  const rawSynthetic = parseOptionalBoolean(meta.synthetic, 'synthetic');

  if (rawOrigin === 'synthetic' && rawSynthetic === false) {
    throw new Error('数据包顶层 provenance 冲突：data_origin="synthetic" 不能与 synthetic=false 同时出现。');
  }
  if (rawOrigin === 'real_disclosure' && rawSynthetic === true) {
    throw new Error('数据包顶层 provenance 冲突：data_origin="real_disclosure" 不能与 synthetic=true 同时出现。');
  }

  if (rawSynthetic === true || rawOrigin === 'synthetic') {
    return { dataOrigin: 'synthetic', synthetic: true };
  }
  if (rawOrigin === 'real_disclosure' && rawSynthetic === false) {
    return { dataOrigin: 'real_disclosure', synthetic: false };
  }
  // Conservative default: without explicit structured declaration (data_origin="real_disclosure" AND synthetic=false),
  // never treat an external bundle as verified real disclosure.
  return { dataOrigin: 'unknown', synthetic: false };
}

function resolveSourceProvenance(
  src: Record<string, unknown>,
  bundleProv: { dataOrigin: SourceDataOrigin; synthetic: boolean },
  fieldPath: string,
): { data_origin: SourceDataOrigin; synthetic: boolean } {
  const rawOrigin = parseDataOriginField(src.data_origin, `${fieldPath}.data_origin`);
  const rawSynthetic = parseOptionalBoolean(src.synthetic, `${fieldPath}.synthetic`);

  if (rawOrigin === 'synthetic' && rawSynthetic === false) {
    throw new Error(`来源 provenance 冲突：${fieldPath} 不能同时声明 data_origin="synthetic" 与 synthetic=false。`);
  }
  if (rawOrigin === 'real_disclosure' && rawSynthetic === true) {
    throw new Error(`来源 provenance 冲突：${fieldPath} 不能同时声明 data_origin="real_disclosure" 与 synthetic=true。`);
  }

  // A synthetic bundle CANNOT be downgraded to real_disclosure by any child source or free-text note.
  if (bundleProv.synthetic || bundleProv.dataOrigin === 'synthetic') {
    if (rawOrigin === 'real_disclosure' || rawSynthetic === false) {
      throw new Error(
        `合规校验失败：合成/虚构数据包中的来源 ${fieldPath} 不得声明为 real_disclosure 或 synthetic=false。`,
      );
    }
    return { data_origin: 'synthetic', synthetic: true };
  }

  if (rawSynthetic === true || rawOrigin === 'synthetic') {
    return { data_origin: 'synthetic', synthetic: true };
  }
  if (rawOrigin === 'real_disclosure' && rawSynthetic === false) {
    return { data_origin: 'real_disclosure', synthetic: false };
  }
  if (rawOrigin === 'unknown') {
    return { data_origin: 'unknown', synthetic: false };
  }

  // Inherit bundle-level structured provenance (either explicit real_disclosure or conservative unknown)
  return {
    data_origin: bundleProv.dataOrigin,
    synthetic: bundleProv.synthetic,
  };
}

function normalizePresets(raw: unknown, fieldPath: string): AsOfPreset[] {
  if (raw === undefined) {
    return [{ value: null, label: '当前最新', description: '当前最新视图' }];
  }
  if (!Array.isArray(raw)) {
    throw new Error(`数据包字段必须为数组：${fieldPath}`);
  }
  if (raw.length === 0) {
    return [{ value: null, label: '当前最新', description: '当前最新视图' }];
  }
  const presets: AsOfPreset[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!isRecord(item)) {
      throw new Error(`数据包字段必须为对象：${fieldPath}[${i}]`);
    }
    const value =
      item.value === null || item.value === undefined
        ? null
        : asUtcTimestamp(item.value, `${fieldPath}[${i}].value`);
    const label = asNonEmptyString(item.label ?? (value ?? '当前最新'), `${fieldPath}[${i}].label`);
    const description = asOptionalString(item.description, '');
    presets.push({ value, label, description });
  }
  return presets;
}

function parseSourceRef(raw: unknown, fieldPath: string): SourceRefView {
  if (!isRecord(raw)) {
    throw new Error(`source_ref 必须为对象：${fieldPath}`);
  }
  if (raw.kind === 'document_chunk') {
    return {
      kind: 'document_chunk',
      document_id: asNonEmptyString(raw.document_id, `${fieldPath}.document_id`),
      chunk_id: asNonEmptyString(raw.chunk_id, `${fieldPath}.chunk_id`),
    };
  }
  if (raw.kind === 'context_message') {
    return {
      kind: 'context_message',
      context_id: asNonEmptyString(raw.context_id, `${fieldPath}.context_id`),
      message_id: asNonEmptyString(raw.message_id, `${fieldPath}.message_id`),
    };
  }
  throw new Error(`source_ref.kind 无效：${fieldPath}`);
}

function sameSourceRef(a: SourceRefView, b: SourceRefView): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'document_chunk' && b.kind === 'document_chunk') {
    return a.document_id === b.document_id && a.chunk_id === b.chunk_id;
  }
  if (a.kind === 'context_message' && b.kind === 'context_message') {
    return a.context_id === b.context_id && a.message_id === b.message_id;
  }
  return false;
}

function parseCompetingHypotheses(
  raw: unknown,
  fieldPath: string,
): CompetingHypothesisView[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    throw new Error(`competing_hypotheses 必须为数组：${fieldPath}`);
  }
  return raw.map((item, idx) => {
    const p = `${fieldPath}[${idx}]`;
    if (!isRecord(item)) throw new Error(`竞争性假设必须为对象：${p}`);
    const status = item.status;
    if (status !== '待验证' && status !== '暂未证实') {
      throw new Error(`竞争性假设状态无效（允许 待验证 / 暂未证实）：${p}.status`);
    }
    return {
      id: asNonEmptyString(item.id, `${p}.id`),
      proponent: asNonEmptyString(item.proponent, `${p}.proponent`),
      summary: asNonEmptyString(item.summary, `${p}.summary`),
      status,
      evidence_anchors: asStringArray(item.evidence_anchors, `${p}.evidence_anchors`),
    };
  });
}

function parseDisputeSides(raw: unknown, fieldPath: string): DisputeSideView[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    throw new Error(`dispute_sides 必须为数组：${fieldPath}`);
  }
  return raw.map((item, idx) => {
    const p = `${fieldPath}[${idx}]`;
    if (!isRecord(item)) throw new Error(`dispute_sides 项必须为对象：${p}`);
    return {
      label: asNonEmptyString(item.label, `${p}.label`),
      stance: asNonEmptyString(item.stance, `${p}.stance`),
      anchors: asStringArray(item.anchors, `${p}.anchors`),
    };
  });
}

function buildFallbackQuickQuestions(
  company: CompanyOverview,
  histories: Record<string, MemorySnapshotView[]>,
): string[] {
  const latestSnaps = Object.values(histories)
    .map((vers) => vers[0])
    .filter((snap): snap is MemorySnapshotView => Boolean(snap && snap.lifecycle_status === 'active'));
  const hasRisk = latestSnaps.some((s) => isActiveRisk(s.memory_type, s.risk_status));
  const hasDisputedOrInvalid = Object.values(histories).some(
    (vers) =>
      vers[0]?.verification_status === 'disputed' ||
      vers[0]?.lifecycle_status === 'invalidated' ||
      vers.some((v) => v.verification_status === 'disputed'),
  );
  const questions: string[] = [
    `${company.name}的主营业务与核心财务表现如何？`,
    hasRisk
      ? `${company.name}目前有哪些重点风险与持续跟踪事项？`
      : `${company.name}近期有哪些重大事件与关键进展？`,
  ];
  if (hasDisputedOrInvalid) {
    questions.push(`${company.name}历史上有哪些争议、纠错或失效记忆？`);
  } else {
    questions.push(`请生成${company.name}的综合观察。`);
  }
  return questions;
}

function buildFallbackProfileQuickAsks(
  company: CompanyOverview,
  histories: Record<string, MemorySnapshotView[]>,
): Array<{ label: string; query: string }> {
  const latestSnaps = Object.values(histories)
    .map((vers) => vers[0])
    .filter((snap): snap is MemorySnapshotView => Boolean(snap && snap.lifecycle_status === 'active'));
  const asks: Array<{ label: string; query: string }> = [
    { label: '营收与盈利', query: `${company.name}的营收与盈利表现如何？` },
    { label: '综合观察', query: `请生成${company.name}的综合观察` },
  ];
  const tracking = latestSnaps.find((s) => s.memory_category === 'tracking_issue');
  if (tracking) {
    const topicLabel = TOPIC_MAP[tracking.topic_key]?.label ?? '跟踪事项';
    asks.splice(1, 0, {
      label: topicLabel,
      query: `${company.name}的${topicLabel}目前是什么进展？`,
    });
  }
  return asks;
}

function normalizeQuickAsks(
  raw: unknown,
  company: CompanyOverview,
  histories: Record<string, MemorySnapshotView[]>,
): Array<{ label: string; query: string }> {
  if (Array.isArray(raw)) {
    const valid = raw
      .filter(
        (item): item is { label: string; query: string } =>
          isRecord(item) &&
          typeof item.label === 'string' &&
          item.label.trim().length > 0 &&
          typeof item.query === 'string' &&
          item.query.trim().length > 0,
      )
      .map((item) => ({ label: item.label.trim(), query: item.query.trim() }));
    if (valid.length > 0) return valid;
  }
  return buildFallbackProfileQuickAsks(company, histories);
}

const VALID_HIGHLIGHT_TONES = new Set<NonNullable<SynthesisHighlightTerm['tone']>>([
  'positive',
  'risk',
  'tracking',
  'neutral',
]);

function parseCuratedBasisMemories(
  raw: unknown,
  memoryHistories: Record<string, MemorySnapshotView[]>,
  asOf: string | null,
  fieldPath: string,
  requireNonEmpty: boolean,
): CuratedMemoryBasisRef[] {
  if (!Array.isArray(raw)) {
    throw new Error(`精选综合观察来源绑定 basis_memories 必须为数组：${fieldPath}`);
  }
  if (requireNonEmpty && raw.length === 0) {
    throw new Error(`精选综合观察缺少可验证来源版本绑定（basis_memories 不能为空）：${fieldPath}`);
  }
  const seenIds = new Set<string>();
  const refs: CuratedMemoryBasisRef[] = [];
  for (let idx = 0; idx < raw.length; idx += 1) {
    const bp = `${fieldPath}[${idx}]`;
    const entry = raw[idx];
    if (!isRecord(entry)) {
      throw new Error(`basis_memories 条目必须为对象（含 memory_id 与 version）：${bp}`);
    }
    const mid = asNonEmptyString(entry.memory_id, `${bp}.memory_id`);
    if (
      typeof entry.version !== 'number' ||
      !Number.isInteger(entry.version) ||
      entry.version < 1
    ) {
      throw new Error(`basis_memories.version 必须为正整数：${bp}.version`);
    }
    if (seenIds.has(mid)) {
      throw new Error(`basis_memories 存在重复记忆 ID：${bp}.memory_id=${mid}`);
    }
    seenIds.add(mid);

    const hist = memoryHistories[mid];
    if (!hist || hist.length === 0) {
      throw new Error(`精选综合观察引用了不存在的记忆 ID：${bp}.memory_id=${mid}`);
    }
    const visible =
      asOf === null
        ? [...hist]
        : hist.filter((snap) => compareUtcTimestamps(snap.changed_at, asOf) <= 0);
    if (visible.length === 0) {
      throw new Error(
        `时间一致性错误：${bp} 在 as_of=${asOf} 引用了尚未生成的未来记忆 ${mid}。`,
      );
    }
    visible.sort((a, b) => b.version - a.version);
    const latestVisible = visible[0]!;
    if (latestVisible.version !== entry.version) {
      throw new Error(
        `版本一致性错误：${bp} 声明引用 ${mid}@v${entry.version}，但截止 ${asOf ?? '当前最新'} 的有效可见版本为 v${latestVisible.version}。`,
      );
    }
    if (latestVisible.lifecycle_status !== 'active') {
      throw new Error(
        `生命周期一致性错误：${bp} 引用的 ${mid}@v${latestVisible.version} 在截止 ${asOf ?? '当前最新'} 已处于失效状态，不能作为有效综合观察依据。`,
      );
    }
    refs.push({ memory_id: mid, version: entry.version });
  }
  return refs;
}

function parseCuratedSyntheses(
  raw: unknown,
  memoryHistories: Record<string, MemorySnapshotView[]>,
  fieldPath: string,
): CuratedSynthesisRecord[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    throw new Error(`精选综合观察 curated_syntheses 必须为数组：${fieldPath}`);
  }
  const seenKeys = new Set<string>();
  const records: CuratedSynthesisRecord[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const p = `${fieldPath}[${i}]`;
    const item = raw[i];
    if (!isRecord(item)) {
      throw new Error(`精选综合观察条目必须为对象：${p}`);
    }
    const asOf =
      item.as_of === null || item.as_of === undefined
        ? null
        : asUtcTimestamp(item.as_of, `${p}.as_of`);
    const dedupeKey = asOf ?? '__LATEST__';
    if (seenKeys.has(dedupeKey)) {
      throw new Error(`精选综合观察存在重复 as_of 节点：${p}.as_of=${dedupeKey}`);
    }
    seenKeys.add(dedupeKey);

    const generatedAt = asUtcTimestamp(item.generated_at, `${p}.generated_at`);
    if (asOf !== null && compareUtcTimestamps(generatedAt, asOf) > 0) {
      throw new Error(
        `时间一致性错误：${p}.generated_at (${generatedAt}) 晚于历史截止时间 as_of (${asOf})。`,
      );
    }

    const companyTheme = asNonEmptyString(item.company_theme, `${p}.company_theme`);
    const overallStance = asNonEmptyString(item.overall_stance, `${p}.overall_stance`);
    const cardStance =
      item.card_stance === undefined || item.card_stance === null
        ? undefined
        : asNonEmptyString(item.card_stance, `${p}.card_stance`);
    const highlights = asStringArray(item.highlights ?? [], `${p}.highlights`);
    const risksAndConcerns = asStringArray(item.risks_and_concerns ?? [], `${p}.risks_and_concerns`);

    const basisMemories = parseCuratedBasisMemories(
      item.basis_memories,
      memoryHistories,
      asOf,
      `${p}.basis_memories`,
      true,
    );

    const rawFollowUps = item.follow_up_focus ?? [];
    if (!Array.isArray(rawFollowUps)) {
      throw new Error(`follow_up_focus 必须为数组：${p}.follow_up_focus`);
    }
    const followUpFocus: CuratedFollowUpFocusItem[] = rawFollowUps.map((fu, fIdx) => {
      const fp = `${p}.follow_up_focus[${fIdx}]`;
      if (!isRecord(fu)) {
        throw new Error(`follow_up_focus 条目必须为结构化对象 { text, basis_memories? }：${fp}`);
      }
      const text = asNonEmptyString(fu.text, `${fp}.text`);
      const itemBasis =
        fu.basis_memories !== undefined
          ? parseCuratedBasisMemories(
              fu.basis_memories,
              memoryHistories,
              asOf,
              `${fp}.basis_memories`,
              false,
            )
          : undefined;
      return {
        text,
        ...(itemBasis && itemBasis.length > 0 ? { basis_memories: itemBasis } : {}),
      };
    });

    let highlightTerms: SynthesisHighlightTerm[] | undefined;
    if (item.highlight_terms !== undefined) {
      if (!Array.isArray(item.highlight_terms)) {
        throw new Error(`highlight_terms 必须为数组：${p}.highlight_terms`);
      }
      const seenHighlightTone = new Map<string, SynthesisHighlightTerm['tone']>();
      highlightTerms = [];
      for (let hIdx = 0; hIdx < item.highlight_terms.length; hIdx += 1) {
        const ht = item.highlight_terms[hIdx];
        const hp = `${p}.highlight_terms[${hIdx}]`;
        if (!isRecord(ht)) throw new Error(`highlight_terms 条目必须为对象：${hp}`);
        const text = asNonEmptyString(ht.text, `${hp}.text`);
        let tone: SynthesisHighlightTerm['tone'];
        if (ht.tone !== undefined) {
          if (
            typeof ht.tone !== 'string' ||
            !VALID_HIGHLIGHT_TONES.has(ht.tone as NonNullable<SynthesisHighlightTerm['tone']>)
          ) {
            throw new Error(`highlight_terms.tone 无效：${hp}.tone`);
          }
          tone = ht.tone as NonNullable<SynthesisHighlightTerm['tone']>;
        }
        const normalizedTone = tone ?? 'neutral';
        if (seenHighlightTone.has(text)) {
          if (seenHighlightTone.get(text) !== normalizedTone) {
            throw new Error(
              `highlight_terms 存在同名冲突色标：${hp}.text="${text}"（${seenHighlightTone.get(text)} vs ${normalizedTone}）`,
            );
          }
          continue;
        }
        seenHighlightTone.set(text, normalizedTone);
        highlightTerms.push({ text, ...(tone ? { tone } : {}) });
      }
    }

    records.push({
      as_of: asOf,
      generated_at: generatedAt,
      company_theme: companyTheme,
      overall_stance: overallStance,
      ...(cardStance ? { card_stance: cardStance } : {}),
      highlights,
      risks_and_concerns: risksAndConcerns,
      follow_up_focus: followUpFocus,
      ...(highlightTerms && highlightTerms.length > 0 ? { highlight_terms: highlightTerms } : {}),
      basis_memories: basisMemories,
    });
  }
  return records.length > 0 ? records : undefined;
}

function validateAndNormalizeCompanyDataset(
  raw: unknown,
  index: number,
  bundleProv: { dataOrigin: SourceDataOrigin; synthetic: boolean },
): LoadedCompanyDataset {
  const basePath = `companies[${index}]`;
  if (!isRecord(raw)) {
    throw new Error(`数据包 ${basePath} 必须是 JSON 对象。`);
  }
  if (!isRecord(raw.company)) {
    throw new Error(`数据包 ${basePath}.company 缺失或格式无效。`);
  }

  const rawCompany = raw.company;
  const companyId = asNonEmptyString(rawCompany.company_id, `${basePath}.company.company_id`);
  const name = asNonEmptyString(rawCompany.name, `${basePath}.company.name`);
  const code = asNonEmptyString(rawCompany.code, `${basePath}.company.code`);

  // Preserve original board_tag intact (never strip compliance/demo/simulation tags)
  const boardTag = asOptionalString(rawCompany.board_tag, '');

  const company: CompanyOverview = {
    company_id: companyId,
    code,
    name,
    short_name: asOptionalString(rawCompany.short_name, name),
    sector: asOptionalString(rawCompany.sector, '未分类行业'),
    board_tag: boardTag,
    summary: asOptionalString(rawCompany.summary, ''),
    latest_cutoff_label: asOptionalString(rawCompany.latest_cutoff_label, '当前最新'),
    report_periods:
      rawCompany.report_periods === undefined
        ? []
        : asReportPeriodArray(rawCompany.report_periods, `${basePath}.company.report_periods`),
    as_of_presets: normalizePresets(rawCompany.as_of_presets, `${basePath}.company.as_of_presets`),
  };

  if (!Array.isArray(raw.sources)) {
    throw new Error(`数据包 ${companyId} 缺少 sources 数组。`);
  }
  const seenSourceIds = new Set<string>();
  const anchorRegistry = new Map<string, { source: SourceDocumentView; segment: SourceSegmentView }>();
  const sources: SourceDocumentView[] = raw.sources.map((rawSrc, sIdx) => {
    const srcPath = `${basePath}.sources[${sIdx}]`;
    if (!isRecord(rawSrc)) {
      throw new Error(`数据包 ${srcPath} 必须为对象。`);
    }
    const id = asNonEmptyString(rawSrc.id, `${srcPath}.id`);
    if (seenSourceIds.has(id)) {
      throw new Error(`数据包 ${companyId} 存在重复来源 ID：${id}`);
    }
    seenSourceIds.add(id);

    const srcCompanyId = asNonEmptyString(rawSrc.company_id, `${srcPath}.company_id`);
    if (srcCompanyId !== companyId) {
      throw new Error(`来源跨企业归属冲突：${srcPath}.company_id=${srcCompanyId} 与 ${companyId} 不一致。`);
    }

    const sourceKind = rawSrc.source_kind;
    if (sourceKind !== 'document' && sourceKind !== 'context') {
      throw new Error(`来源类型无效（允许 document / context）：${srcPath}.source_kind`);
    }

    const availableAt = asUtcTimestamp(rawSrc.available_at, `${srcPath}.available_at`);
    const publishedAt = asNullableUtcTimestamp(rawSrc.published_at, `${srcPath}.published_at`);
    const reportPeriod =
      rawSrc.report_period === null || rawSrc.report_period === undefined
        ? null
        : asReportPeriod(rawSrc.report_period, `${srcPath}.report_period`);
    const sourceProv = resolveSourceProvenance(rawSrc, bundleProv, srcPath);

    if (!Array.isArray(rawSrc.segments)) {
      throw new Error(`来源缺少 segments 数组：${srcPath}.segments`);
    }

    const segments: SourceSegmentView[] = rawSrc.segments.map((rawSeg, segIdx) => {
      const segPath = `${srcPath}.segments[${segIdx}]`;
      if (!isRecord(rawSeg)) {
        throw new Error(`来源片段必须为对象：${segPath}`);
      }
      const anchor = asNonEmptyString(rawSeg.anchor, `${segPath}.anchor`);
      if (anchorRegistry.has(anchor)) {
        throw new Error(`企业 ${companyId} 存在重复来源锚点：${anchor}`);
      }
      const sourceRef = parseSourceRef(rawSeg.source_ref, `${segPath}.source_ref`);
      if (sourceKind === 'document' && (sourceRef.kind !== 'document_chunk' || sourceRef.document_id !== id)) {
        throw new Error(`来源片段 source_ref 与文档 ID 不一致：${segPath}`);
      }
      if (sourceKind === 'context' && (sourceRef.kind !== 'context_message' || sourceRef.context_id !== id)) {
        throw new Error(`来源片段 source_ref 与上下文 ID 不一致：${segPath}`);
      }

      const rawPage = rawSeg.page;
      let page: number | null = null;
      if (rawPage !== null && rawPage !== undefined) {
        if (typeof rawPage !== 'number' || !Number.isInteger(rawPage) || rawPage < 1) {
          throw new Error(`来源片段 page 必须为正整数或 null：${segPath}.page`);
        }
        page = rawPage;
      }

      let role: SourceSegmentView['role'];
      if (rawSeg.role !== undefined) {
        if (typeof rawSeg.role !== 'string' || !VALID_ROLES.has(rawSeg.role as NonNullable<SourceSegmentView['role']>)) {
          throw new Error(`来源片段 role 无效：${segPath}.role`);
        }
        role = rawSeg.role as NonNullable<SourceSegmentView['role']>;
      }

      const seg: SourceSegmentView = {
        anchor,
        source_ref: sourceRef,
        title: asNonEmptyString(rawSeg.title, `${segPath}.title`),
        page,
        section: asNullableString(rawSeg.section, `${segPath}.section`),
        ...(role ? { role } : {}),
        ...(typeof rawSeg.speaker_label === 'string' && rawSeg.speaker_label.trim()
          ? { speaker_label: rawSeg.speaker_label.trim() }
          : {}),
        available_at: asUtcTimestamp(rawSeg.available_at, `${segPath}.available_at`),
        text: asString(rawSeg.text, `${segPath}.text`),
      };
      return seg;
    });

    const doc: SourceDocumentView = {
      id,
      company_id: companyId,
      source_kind: sourceKind,
      document_type: asNonEmptyString(rawSrc.document_type, `${srcPath}.document_type`),
      kind_label: asNonEmptyString(rawSrc.kind_label, `${srcPath}.kind_label`),
      title: asNonEmptyString(rawSrc.title, `${srcPath}.title`),
      published_at: publishedAt,
      available_at: availableAt,
      report_period: reportPeriod,
      synthetic_note: asOptionalString(rawSrc.synthetic_note, ''),
      data_origin: sourceProv.data_origin,
      synthetic: sourceProv.synthetic,
      segments,
    };

    for (const seg of segments) {
      anchorRegistry.set(seg.anchor, { source: doc, segment: seg });
    }
    return doc;
  });

  if (!isRecord(raw.memory_histories)) {
    throw new Error(`数据包 ${companyId} 缺少 memory_histories 对象。`);
  }

  const memoryHistories: Record<string, MemorySnapshotView[]> = {};
  for (const [memId, rawVersions] of Object.entries(raw.memory_histories)) {
    const histPath = `${basePath}.memory_histories.${memId}`;
    if (!Array.isArray(rawVersions) || rawVersions.length === 0) {
      throw new Error(`记忆版本历史必须为非空数组：${histPath}`);
    }

    const parsedVersions: MemorySnapshotView[] = rawVersions.map((rawSnap, vIdx) => {
      const snapPath = `${histPath}[${vIdx}]`;
      if (!isRecord(rawSnap)) {
        throw new Error(`记忆快照必须为对象：${snapPath}`);
      }

      const snapMemId = asNonEmptyString(rawSnap.memory_id, `${snapPath}.memory_id`);
      if (snapMemId !== memId) {
        throw new Error(`记忆快照 memory_id 与主键不一致：${snapPath}.memory_id=${snapMemId} != ${memId}`);
      }
      const snapCompanyId = asNonEmptyString(rawSnap.company_id, `${snapPath}.company_id`);
      if (snapCompanyId !== companyId) {
        throw new Error(`记忆快照跨企业归属冲突：${snapPath}.company_id=${snapCompanyId} != ${companyId}`);
      }

      const version = asPositiveInt(rawSnap.version, `${snapPath}.version`);
      const changedAt = asUtcTimestamp(rawSnap.changed_at, `${snapPath}.changed_at`);
      const createdAt = asUtcTimestamp(rawSnap.created_at, `${snapPath}.created_at`);
      const updatedAt = asUtcTimestamp(rawSnap.updated_at, `${snapPath}.updated_at`);

      const categoryRaw = asNonEmptyString(rawSnap.memory_category, `${snapPath}.memory_category`);
      if (!VALID_CATEGORIES.has(categoryRaw)) {
        throw new Error(`不支持的冻结 memory_category：${snapPath}.memory_category=${categoryRaw}`);
      }
      const memoryCategory = categoryRaw as MemoryCategory;

      const typeRaw = asNonEmptyString(rawSnap.memory_type, `${snapPath}.memory_type`);
      const allowedTypes = CATEGORY_MAP[memoryCategory].allowedTypes;
      if (!allowedTypes.includes(typeRaw as MemoryType)) {
        throw new Error(
          `非法的 (memory_category, memory_type) 组合：${snapPath} (${memoryCategory} 不允许 ${typeRaw})`,
        );
      }
      const memoryType = typeRaw as MemoryType;

      const topicKey = asNonEmptyString(rawSnap.topic_key, `${snapPath}.topic_key`);
      const topicMeta = TOPIC_MAP[topicKey];
      if (!topicMeta || topicMeta.category !== memoryCategory) {
        throw new Error(
          `非法的 (memory_category, topic_key) 组合：${snapPath} (${memoryCategory} 不包含主题 ${topicKey})`,
        );
      }

      const lifecycleRaw = asNonEmptyString(rawSnap.lifecycle_status, `${snapPath}.lifecycle_status`);
      if (!VALID_LIFECYCLE.has(lifecycleRaw)) {
        throw new Error(`无效 lifecycle_status：${snapPath}.lifecycle_status=${lifecycleRaw}`);
      }
      const lifecycleStatus = lifecycleRaw as LifecycleStatus;

      const verificationRaw = asNonEmptyString(
        rawSnap.verification_status,
        `${snapPath}.verification_status`,
      );
      if (!VALID_VERIFICATION.has(verificationRaw)) {
        throw new Error(`无效 verification_status：${snapPath}.verification_status=${verificationRaw}`);
      }
      const verificationStatus = verificationRaw as VerificationStatus;

      let trackingStatus: TrackingStatus | null = null;
      if (rawSnap.tracking_status !== null && rawSnap.tracking_status !== undefined) {
        const tsRaw = asNonEmptyString(rawSnap.tracking_status, `${snapPath}.tracking_status`);
        if (!VALID_TRACKING.has(tsRaw)) {
          throw new Error(`无效 tracking_status：${snapPath}.tracking_status=${tsRaw}`);
        }
        trackingStatus = tsRaw as TrackingStatus;
      }

      let riskStatus: RiskStatus | null = null;
      if (rawSnap.risk_status !== null && rawSnap.risk_status !== undefined) {
        const rsRaw = asNonEmptyString(rawSnap.risk_status, `${snapPath}.risk_status`);
        if (!VALID_RISK.has(rsRaw)) {
          throw new Error(`无效 risk_status：${snapPath}.risk_status=${rsRaw}`);
        }
        riskStatus = rsRaw as RiskStatus;
      }

      if (!Array.isArray(rawSnap.source_refs) || rawSnap.source_refs.length === 0) {
        throw new Error(`正式记忆快照缺少来源绑定 source_refs：${snapPath}.source_refs`);
      }
      const sourceRefs: MemorySourceBinding[] = rawSnap.source_refs.map((rawRef, rIdx) => {
        const refPath = `${snapPath}.source_refs[${rIdx}]`;
        if (!isRecord(rawRef)) {
          throw new Error(`source_refs 项必须为对象：${refPath}`);
        }
        const marker = asNonEmptyString(rawRef.marker, `${refPath}.marker`);
        const expectedMarker = `[S${rIdx + 1}]`;
        if (marker !== expectedMarker) {
          throw new Error(`source_refs 序号标记不一致：${refPath}.marker=${marker}，期望 ${expectedMarker}`);
        }
        const anchor = asNonEmptyString(rawRef.anchor, `${refPath}.anchor`);
        const ref = parseSourceRef(rawRef.ref, `${refPath}.ref`);
        const registered = anchorRegistry.get(anchor);
        if (!registered) {
          throw new Error(`记忆快照引用了不存在的来源锚点：${refPath}.anchor=${anchor}`);
        }
        if (!sameSourceRef(registered.segment.source_ref, ref)) {
          throw new Error(`记忆快照 source_ref 与来源片段定义不一致：${refPath}`);
        }
        if (
          compareUtcTimestamps(registered.segment.available_at, changedAt) > 0 ||
          compareUtcTimestamps(registered.source.available_at, changedAt) > 0
        ) {
          throw new Error(
            `时间一致性错误：${refPath} 引用了晚于快照时间 ${changedAt} 才收录的来源片段 ${anchor}（segment=${registered.segment.available_at}, source=${registered.source.available_at}）。`,
          );
        }
        return { marker, anchor, ref };
      });

      const competingHypotheses = parseCompetingHypotheses(
        rawSnap.competing_hypotheses,
        `${snapPath}.competing_hypotheses`,
      );

      const snapshot: MemorySnapshotView = {
        memory_id: snapMemId,
        company_id: companyId,
        version,
        changed_at: changedAt,
        created_at: createdAt,
        updated_at: updatedAt,
        memory_category: memoryCategory,
        memory_type: memoryType,
        topic_key: topicKey,
        title: asNonEmptyString(rawSnap.title, `${snapPath}.title`),
        ...(typeof rawSnap.impression === 'string' && rawSnap.impression.trim()
          ? { impression: rawSnap.impression.trim() }
          : {}),
        body: asNonEmptyString(rawSnap.body, `${snapPath}.body`),
        lifecycle_status: lifecycleStatus,
        verification_status: verificationStatus,
        tracking_status: trackingStatus,
        status_as_of: asNullableString(rawSnap.status_as_of, `${snapPath}.status_as_of`),
        risk_status: riskStatus,
        effective_from: asNullableString(rawSnap.effective_from, `${snapPath}.effective_from`),
        effective_to: asNullableString(rawSnap.effective_to, `${snapPath}.effective_to`),
        report_periods:
          rawSnap.report_periods === undefined
            ? []
            : asReportPeriodArray(rawSnap.report_periods, `${snapPath}.report_periods`),
        event_time: asNullableString(rawSnap.event_time, `${snapPath}.event_time`),
        work_time: asNullableString(rawSnap.work_time, `${snapPath}.work_time`),
        related_memory_ids:
          rawSnap.related_memory_ids === undefined
            ? []
            : asStringArray(rawSnap.related_memory_ids, `${snapPath}.related_memory_ids`),
        source_refs: sourceRefs,
        change_reason: asOptionalString(rawSnap.change_reason, ''),
        keywords: asOptionalStringArray(rawSnap.keywords),
        ...(competingHypotheses ? { competing_hypotheses: competingHypotheses } : {}),
      };
      return snapshot;
    });

    // Validate strictly contiguous versions 1..N with non-decreasing timestamps
    const versionsAsc = [...parsedVersions].sort((a, b) => a.version - b.version);
    for (let i = 0; i < versionsAsc.length; i += 1) {
      const snap = versionsAsc[i]!;
      const expectedVer = i + 1;
      if (snap.version !== expectedVer) {
        throw new Error(
          `记忆 ${memId} 版本号不连续或存在重复：期望 v${expectedVer}，实际 v${snap.version}。`,
        );
      }
      if (i > 0) {
        const prev = versionsAsc[i - 1]!;
        if (compareUtcTimestamps(snap.changed_at, prev.changed_at) < 0) {
          throw new Error(
            `记忆 ${memId} 版本时间倒挂：v${snap.version}（${snap.changed_at}）早于 v${prev.version}（${prev.changed_at}）。`,
          );
        }
      }
    }

    // Store newest-first so as_of slicing is deterministic
    memoryHistories[memId] = [...versionsAsc].reverse();
  }

  if (!Array.isArray(raw.events)) {
    throw new Error(`数据包 ${companyId} 缺少 events 数组。`);
  }
  const seenEventIds = new Set<string>();
  const events: StoredEvent[] = raw.events.map((rawEvt, eIdx) => {
    const evtPath = `${basePath}.events[${eIdx}]`;
    if (!isRecord(rawEvt)) {
      throw new Error(`演进事件必须为对象：${evtPath}`);
    }
    const eventId = asNonEmptyString(rawEvt.event_id, `${evtPath}.event_id`);
    if (seenEventIds.has(eventId)) {
      throw new Error(`企业 ${companyId} 存在重复事件 ID：${eventId}`);
    }
    seenEventIds.add(eventId);

    const evtCompanyId = asNonEmptyString(rawEvt.company_id, `${evtPath}.company_id`);
    if (evtCompanyId !== companyId) {
      throw new Error(`演进事件跨企业归属冲突：${evtPath}.company_id=${evtCompanyId} != ${companyId}`);
    }

    const memoryId = asNonEmptyString(rawEvt.memory_id, `${evtPath}.memory_id`);
    const history = memoryHistories[memoryId];
    if (!history) {
      throw new Error(`演进事件引用了不存在的 memory_id：${evtPath}.memory_id=${memoryId}`);
    }

    const categoryRaw = asNonEmptyString(rawEvt.memory_category, `${evtPath}.memory_category`);
    if (!VALID_CATEGORIES.has(categoryRaw)) {
      throw new Error(`演进事件 memory_category 无效：${evtPath}.memory_category=${categoryRaw}`);
    }
    const memoryCategory = categoryRaw as MemoryCategory;

    const topicKey = asNonEmptyString(rawEvt.topic_key, `${evtPath}.topic_key`);
    const topicMeta = TOPIC_MAP[topicKey];
    if (!topicMeta || topicMeta.category !== memoryCategory) {
      throw new Error(`演进事件 (memory_category, topic_key) 组合非法：${evtPath}`);
    }

    const actionRaw = asNonEmptyString(rawEvt.action, `${evtPath}.action`);
    if (!VALID_ACTIONS.has(actionRaw)) {
      throw new Error(`演进事件 action 无效：${evtPath}.action=${actionRaw}`);
    }
    const action = actionRaw as EventAction;

    const subtypeRaw = asNonEmptyString(rawEvt.subtype, `${evtPath}.subtype`);
    if (!VALID_SUBTYPES.has(subtypeRaw)) {
      throw new Error(`演进事件 subtype 无效：${evtPath}.subtype=${subtypeRaw}`);
    }
    const subtype = subtypeRaw as EventSubtype;

    const toVersion = asPositiveInt(rawEvt.to_version, `${evtPath}.to_version`);
    let fromVersion: number | null = null;
    if (rawEvt.from_version !== null && rawEvt.from_version !== undefined) {
      fromVersion = asPositiveInt(rawEvt.from_version, `${evtPath}.from_version`);
      if (fromVersion >= toVersion) {
        throw new Error(
          `演进事件版本顺序错误：${evtPath} from_version(${fromVersion}) 必须小于 to_version(${toVersion})。`,
        );
      }
    }

    const changedAt = asUtcTimestamp(rawEvt.changed_at, `${evtPath}.changed_at`);

    const afterSnap = history.find((snap) => snap.version === toVersion);
    if (!afterSnap) {
      throw new Error(`演进事件目标版本不存在：${evtPath} ${memoryId}@v${toVersion}`);
    }
    if (compareUtcTimestamps(afterSnap.changed_at, changedAt) !== 0) {
      throw new Error(
        `事件与目标快照时间不一致：${evtPath} changed_at(${changedAt}) != ${memoryId}@v${toVersion}.changed_at(${afterSnap.changed_at})。`,
      );
    }

    if (fromVersion !== null) {
      const beforeSnap = history.find((snap) => snap.version === fromVersion);
      if (!beforeSnap) {
        throw new Error(`演进事件前置版本不存在：${evtPath} ${memoryId}@v${fromVersion}`);
      }
      if (compareUtcTimestamps(beforeSnap.changed_at, changedAt) > 0) {
        throw new Error(
          `事件与前置快照时间倒挂：${evtPath} ${memoryId}@v${fromVersion}(${beforeSnap.changed_at}) 晚于事件时间(${changedAt})。`,
        );
      }
    }

    if (!isRecord(rawEvt.actor)) {
      throw new Error(`演进事件缺少 actor 对象：${evtPath}.actor`);
    }
    const actorType = rawEvt.actor.type;
    if (typeof actorType !== 'string' || !VALID_ACTOR_TYPES.has(actorType as MemoryEventView['actor']['type'])) {
      throw new Error(`演进事件 actor.type 无效：${evtPath}.actor.type`);
    }
    const actor: MemoryEventView['actor'] = {
      type: actorType as MemoryEventView['actor']['type'],
      id: asNonEmptyString(rawEvt.actor.id, `${evtPath}.actor.id`),
      label: asNonEmptyString(rawEvt.actor.label, `${evtPath}.actor.label`),
    };

    const evidenceAnchors =
      rawEvt.evidence_anchors === undefined
        ? []
        : asStringArray(rawEvt.evidence_anchors, `${evtPath}.evidence_anchors`);
    for (const anchor of evidenceAnchors) {
      const registered = anchorRegistry.get(anchor);
      if (!registered) {
        throw new Error(`演进事件引用了不存在的来源锚点：${evtPath}.evidence_anchors=${anchor}`);
      }
      if (
        compareUtcTimestamps(registered.segment.available_at, changedAt) > 0 ||
        compareUtcTimestamps(registered.source.available_at, changedAt) > 0
      ) {
        throw new Error(
          `时间一致性错误：${evtPath} 引用了晚于事件时间 ${changedAt} 的来源锚点 ${anchor}。`,
        );
      }
    }

    const disputeSides = parseDisputeSides(rawEvt.dispute_sides, `${evtPath}.dispute_sides`);

    return {
      event_id: eventId,
      operation_id: asNonEmptyString(rawEvt.operation_id, `${evtPath}.operation_id`),
      company_id: companyId,
      memory_id: memoryId,
      memory_title: asNonEmptyString(rawEvt.memory_title, `${evtPath}.memory_title`),
      memory_category: memoryCategory,
      topic_key: topicKey,
      action,
      subtype,
      from_version: fromVersion,
      to_version: toVersion,
      changed_at: changedAt,
      actor,
      change_reason: asOptionalString(rawEvt.change_reason, ''),
      diff_summary: asOptionalString(rawEvt.diff_summary, ''),
      diff_highlights: asOptionalStringArray(rawEvt.diff_highlights),
      evidence_anchors: evidenceAnchors,
      ...(disputeSides ? { dispute_sides: disputeSides } : {}),
    };
  });

  // Sort events newest-first deterministically by numeric epoch milliseconds
  events.sort(
    (a, b) => compareUtcTimestamps(b.changed_at, a.changed_at) || b.to_version - a.to_version,
  );

  const rawQuestions = asOptionalStringArray(raw.quick_questions);
  const quickQuestions =
    rawQuestions.length > 0 ? rawQuestions : buildFallbackQuickQuestions(company, memoryHistories);
  const profileQuickAsks = normalizeQuickAsks(raw.profile_quick_asks, company, memoryHistories);
  const curatedSyntheses = parseCuratedSyntheses(
    raw.curated_syntheses,
    memoryHistories,
    `${basePath}.curated_syntheses`,
  );

  return {
    company,
    quick_questions: quickQuestions,
    profile_quick_asks: profileQuickAsks,
    sources,
    memory_histories: memoryHistories,
    events,
    ...(curatedSyntheses ? { curated_syntheses: curatedSyntheses } : {}),
  };
}

export function parseSimulationBundleJson(
  rawText: string,
  sourceName?: string,
): ParsedSimulationBundle {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw new Error(
      `JSON 解析失败：${err instanceof Error ? err.message : '请确认文件为合法 UTF-8 JSON'}`,
    );
  }

  if (!isRecord(parsed)) {
    throw new Error('数据包顶层必须是包含 schema_version 与 companies 的 JSON 对象。');
  }

  const schemaVersion = asNonEmptyString(parsed.schema_version, 'schema_version');
  if (!SUPPORTED_SCHEMA_VERSIONS.has(schemaVersion)) {
    throw new Error(
      `不支持的数据包 schema_version="${schemaVersion}"（仅支持 ${[...SUPPORTED_SCHEMA_VERSIONS].join(' / ')}）。`,
    );
  }

  const bundleProv = resolveBundleProvenance(parsed);

  if (!Array.isArray(parsed.companies) || parsed.companies.length === 0) {
    throw new Error('数据包中未找到非空的 companies 数组。');
  }

  const datasets: LoadedCompanyDataset[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < parsed.companies.length; i += 1) {
    const ds = validateAndNormalizeCompanyDataset(parsed.companies[i], i, bundleProv);
    if (seenIds.has(ds.company.company_id)) {
      throw new Error(`数据包存在重复企业 ID：${ds.company.company_id}`);
    }
    seenIds.add(ds.company.company_id);
    datasets.push(ds);
  }

  const scope = typeof parsed.scope === 'string' && parsed.scope.trim() ? parsed.scope.trim() : null;
  const complianceNotice =
    typeof parsed.compliance_notice === 'string' && parsed.compliance_notice.trim()
      ? parsed.compliance_notice.trim()
      : null;

  const fallbackLabel =
    sourceName?.trim() ||
    (scope ? scope.slice(0, 36) : `本地数据包（${datasets.length} 家企业）`);

  return {
    datasets,
    label: fallbackLabel,
    scope,
    complianceNotice,
    schemaVersion,
    dataOrigin: bundleProv.dataOrigin,
    synthetic: bundleProv.synthetic,
  };
}
