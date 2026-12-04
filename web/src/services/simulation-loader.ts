/**
 * Local-only runtime loader & validator for V1.3 ViewModel simulation JSON bundles.
 * Runs purely in browser memory (or dev-server memory); never persists real company data
 * into Git, demo-data.ts, or build artifacts.
 */

import type { CompanyDataset } from './demo-data.js';
import type {
  AsOfPreset,
  CompanyOverview,
  MemoryEventView,
  MemorySnapshotView,
  ReportPeriod,
  SourceDocumentView,
} from './memory-client.js';
import { isActiveRisk, TOPIC_MAP } from './taxonomy.js';

export interface LocalSimulationStatus {
  active: boolean;
  label: string | null;
  scope: string | null;
  complianceNotice: string | null;
  companyCount: number;
}

export interface ParsedSimulationBundle {
  datasets: CompanyDataset[];
  label: string;
  scope: string | null;
  complianceNotice: string | null;
  schemaVersion: string | null;
}

type StoredEvent = Omit<MemoryEventView, 'before_snapshot' | 'after_snapshot'>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown, fieldPath: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`仿真数据包字段缺失或非字符串：${fieldPath}`);
  }
  return value.trim();
}

function asOptionalString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.trim() : fallback;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

/**
 * Distinguishes fictional demo/synthetic source notes from real local parsed official document notes.
 * Preserves "【虚构材料】" prefixes for all fictional demo & synthetic conversation sources while
 * preventing real local simulation PDFs from being mislabeled as fictional.
 */
export function isFictionalSourceNote(note: string | null | undefined): boolean {
  if (!note) return false;
  const trimmed = note.trim();
  if (!trimmed) return false;
  if (/^(?:本地真实|真实公开|真实解析)/.test(trimmed) && !/(?:虚构|合成)/.test(trimmed)) {
    return false;
  }
  return true;
}

function normalizePresets(raw: unknown): AsOfPreset[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return [{ value: null, label: '当前最新', description: '当前最新视图' }];
  }
  const presets: AsOfPreset[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const value = item.value === null || item.value === undefined ? null : String(item.value);
    const label = asOptionalString(item.label, value ?? '当前最新');
    const description = asOptionalString(item.description, '');
    presets.push({ value, label, description });
  }
  return presets.length > 0
    ? presets
    : [{ value: null, label: '当前最新', description: '当前最新视图' }];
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

function normalizeCompanyDataset(raw: unknown, index: number): CompanyDataset {
  if (!isRecord(raw)) {
    throw new Error(`仿真数据包 companies[${index}] 必须是 JSON 对象。`);
  }
  if (!isRecord(raw.company)) {
    throw new Error(`仿真数据包 companies[${index}].company 缺失或格式无效。`);
  }

  const rawCompany = raw.company;
  const companyId = asNonEmptyString(rawCompany.company_id, `companies[${index}].company.company_id`);
  const name = asNonEmptyString(rawCompany.name, `companies[${index}].company.name`);
  const code = asNonEmptyString(rawCompany.code, `companies[${index}].company.code`);

  const rawBoardTag = asOptionalString(rawCompany.board_tag, '');
  const cleanBoardTag = rawBoardTag.replace(/[（(][^）)]*仿真[^）)]*[）)]/g, '').trim();

  const company: CompanyOverview = {
    company_id: companyId,
    code,
    name,
    short_name: asOptionalString(rawCompany.short_name, name),
    sector: asOptionalString(rawCompany.sector, '未分类行业'),
    board_tag: cleanBoardTag,
    summary: asOptionalString(rawCompany.summary, ''),
    latest_cutoff_label: asOptionalString(rawCompany.latest_cutoff_label, '当前最新'),
    report_periods: asStringArray(rawCompany.report_periods) as ReportPeriod[],
    as_of_presets: normalizePresets(rawCompany.as_of_presets),
  };

  if (!Array.isArray(raw.sources)) {
    throw new Error(`仿真数据包 ${companyId} 缺少 sources 数组。`);
  }
  const sources = raw.sources.map((src, sIdx) => {
    if (!isRecord(src)) {
      throw new Error(`仿真数据包 ${companyId}.sources[${sIdx}] 格式无效。`);
    }
    return {
      ...src,
      segments: Array.isArray(src.segments) ? src.segments : [],
    } as unknown as SourceDocumentView;
  });

  if (!isRecord(raw.memory_histories)) {
    throw new Error(`仿真数据包 ${companyId} 缺少 memory_histories 对象。`);
  }
  const memoryHistories: Record<string, MemorySnapshotView[]> = {};
  for (const [memId, rawVersions] of Object.entries(raw.memory_histories)) {
    if (!Array.isArray(rawVersions) || rawVersions.length === 0) continue;
    const normalizedVersions = rawVersions
      .filter((v): v is Record<string, unknown> => isRecord(v))
      .map((snap) => ({
        ...snap,
        report_periods: Array.isArray(snap.report_periods) ? snap.report_periods : [],
        related_memory_ids: Array.isArray(snap.related_memory_ids) ? snap.related_memory_ids : [],
        source_refs: Array.isArray(snap.source_refs) ? snap.source_refs : [],
        keywords: Array.isArray(snap.keywords) ? snap.keywords : [],
      }) as unknown as MemorySnapshotView)
      // Enforce newest-first ordering so as_of slicing is always deterministic
      .sort((a, b) => b.version - a.version);
    if (normalizedVersions.length > 0) {
      memoryHistories[memId] = normalizedVersions;
    }
  }

  if (!Array.isArray(raw.events)) {
    throw new Error(`仿真数据包 ${companyId} 缺少 events 数组。`);
  }
  const events: StoredEvent[] = raw.events
    .filter((evt): evt is Record<string, unknown> => isRecord(evt))
    .map((evt) => {
      const rest = { ...evt };
      delete rest.before_snapshot;
      delete rest.after_snapshot;
      return {
        ...rest,
        diff_highlights: Array.isArray(rest.diff_highlights) ? rest.diff_highlights : [],
        evidence_anchors: Array.isArray(rest.evidence_anchors) ? rest.evidence_anchors : [],
      } as unknown as StoredEvent;
    });

  const rawQuestions = asStringArray(raw.quick_questions);
  const quickQuestions =
    rawQuestions.length > 0 ? rawQuestions : buildFallbackQuickQuestions(company, memoryHistories);
  const profileQuickAsks = normalizeQuickAsks(raw.profile_quick_asks, company, memoryHistories);

  return {
    company,
    quick_questions: quickQuestions,
    profile_quick_asks: profileQuickAsks,
    sources,
    memory_histories: memoryHistories,
    events,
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

  const rawCompanies = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed.companies)
      ? parsed.companies
      : null;

  if (!rawCompanies || rawCompanies.length === 0) {
    throw new Error('仿真数据包中未找到非空的 companies 数组。');
  }

  const datasets: CompanyDataset[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < rawCompanies.length; i += 1) {
    const ds = normalizeCompanyDataset(rawCompanies[i], i);
    if (seenIds.has(ds.company.company_id)) {
      throw new Error(`仿真数据包存在重复企业 ID：${ds.company.company_id}`);
    }
    seenIds.add(ds.company.company_id);
    datasets.push(ds);
  }

  const meta = isRecord(parsed) ? parsed : {};
  const scope = typeof meta.scope === 'string' && meta.scope.trim() ? meta.scope.trim() : null;
  const complianceNotice =
    typeof meta.compliance_notice === 'string' && meta.compliance_notice.trim()
      ? meta.compliance_notice.trim()
      : null;
  const schemaVersion =
    typeof meta.schema_version === 'string' && meta.schema_version.trim()
      ? meta.schema_version.trim()
      : null;

  const fallbackLabel =
    sourceName?.trim() ||
    (scope ? scope.slice(0, 36) : `本地仿真包（${datasets.length} 家企业）`);

  return {
    datasets,
    label: fallbackLabel,
    scope,
    complianceNotice,
    schemaVersion,
  };
}
