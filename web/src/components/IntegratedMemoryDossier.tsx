import { Fragment, useMemo, useState } from 'react';
import type { MemoryRecordView } from '../services/memory-client.js';
import {
  CATEGORY_MAP,
  isActiveRisk,
  MEMORY_CATEGORIES,
  TOPIC_MAP,
  TOPIC_ORDER,
  type MemoryCategory,
} from '../services/taxonomy.js';
import {
  buildAttentionSpotlightItems,
  isOpenTrackingStatus,
} from '../services/viz-metrics.js';
import { ChevronRightIcon } from './Icons.js';
import { ExceptionBadges } from './StatusBadges.js';

/**
 * Pure deterministic visual emphasis for real numbers, percentages, and report periods
 * inside financial/operational impressions. Never alters or fabricates any data.
 */
const METRIC_TOKEN_RE =
  /([+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?(?:%|亿元|万元|万|亿|元|家|个|倍|年|个月|pct)?|[+-]?\d+(?:\.\d+)?(?:%|亿元|万元|万|亿|倍|pct)|20\d{2}(?:Q[1-4]|H[1-2]|年))/g;

/** Extracts the first genuine financial KPI figure (excluding bare calendar years like 2025年). */
const FINANCIAL_KPI_RE =
  /([+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?(?:%|亿元|万元|万|亿|倍|pct)|[+-]?\d+(?:\.\d+)?(?:%|亿元|万元|万|亿|倍|pct))/;

function extractPrimaryKpiToken(text: string): string | null {
  const match = text.match(FINANCIAL_KPI_RE);
  return match ? match[1]! : null;
}

function renderMetricEmphasis(text: string) {
  const parts = text.split(METRIC_TOKEN_RE);
  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <strong key={idx} className="dossier-metric-num">
        {part}
      </strong>
    ) : (
      <Fragment key={idx}>{part}</Fragment>
    ),
  );
}

function itemSeverityRank(rec: MemoryRecordView): number {
  const snap = rec.current;
  if (snap.verification_status === 'disputed') return 0;
  if (isActiveRisk(snap.memory_type, snap.risk_status)) return 1;
  if (isOpenTrackingStatus(snap.tracking_status)) return 2;
  if (snap.lifecycle_status === 'invalidated') return 4;
  return 3;
}

function itemToneClass(rec: MemoryRecordView): string {
  const snap = rec.current;
  const classes: string[] = [];
  if (snap.verification_status === 'disputed') classes.push('is-disputed');
  if (isActiveRisk(snap.memory_type, snap.risk_status)) classes.push('is-risk');
  if (snap.lifecycle_status === 'invalidated') classes.push('is-invalidated');
  if (isOpenTrackingStatus(snap.tracking_status)) classes.push('is-tracking');
  return classes.join(' ');
}

function formatRecordDateLabel(
  rec: MemoryRecordView,
  prefer: 'event' | 'work',
): string {
  const snap = rec.current;
  const primary = prefer === 'event' ? snap.event_time : snap.work_time;
  if (primary && primary.length >= 10) return primary.slice(0, 10);
  if (snap.report_periods.length > 0) return snap.report_periods[0]!;
  return snap.changed_at.slice(0, 10);
}

function sortBySeverityThenTopic(items: readonly MemoryRecordView[]): MemoryRecordView[] {
  return [...items].sort((a, b) => {
    const sDiff = itemSeverityRank(a) - itemSeverityRank(b);
    if (sDiff !== 0) return sDiff;
    return (
      (TOPIC_ORDER[a.current.topic_key] ?? 999) -
      (TOPIC_ORDER[b.current.topic_key] ?? 999)
    );
  });
}

function sortByDateDescThenSeverity(
  items: readonly MemoryRecordView[],
  prefer: 'event' | 'work',
): MemoryRecordView[] {
  return [...items].sort((a, b) => {
    const da = formatRecordDateLabel(a, prefer);
    const db = formatRecordDateLabel(b, prefer);
    if (da !== db) return db.localeCompare(da);
    return itemSeverityRank(a) - itemSeverityRank(b);
  });
}

function formatProseSentence(text: string): string {
  const clean = text.trim().replace(/[。；;]+$/, '');
  return `${clean}。`;
}

function renderProseParagraph(
  items: readonly MemoryRecordView[],
  onOpenMemory: (record: MemoryRecordView, versionIndex?: number) => void,
  showTrackingBadge = false,
) {
  return (
    <p className="dossier-prose-para">
      {items.map((rec) => {
        const snap = rec.current;
        const topicLabel = TOPIC_MAP[snap.topic_key]?.label ?? snap.topic_key;
        const impression = snap.impression ?? snap.title;
        const needsBadge =
          snap.verification_status !== 'verified' ||
          snap.lifecycle_status === 'invalidated' ||
          isActiveRisk(snap.memory_type, snap.risk_status) ||
          (showTrackingBadge && isOpenTrackingStatus(snap.tracking_status));
        return (
          <button
            type="button"
            key={rec.memory_id}
            aria-label={`${topicLabel}：${impression}`}
            title={`「${topicLabel} · v${snap.version}」点击查看详情与原文出处`}
            className={`dossier-prose-clause ${itemToneClass(rec)}`}
            onClick={() => onOpenMemory(rec, 0)}
          >
            <span className="dossier-prose-text">
              {renderMetricEmphasis(formatProseSentence(impression))}
            </span>
            {needsBadge && (
              <span className="dossier-prose-inline-badge">
                <ExceptionBadges snapshot={snap} />
              </span>
            )}
          </button>
        );
      })}
    </p>
  );
}

/**
 * Heterogeneous 5-category integrated dossier for Level 2 "记忆印象":
 * - Default "段落阅读" (Prose Mode) merges company_profile and financial_characteristics
 *   into calm, cohesive narrative paragraphs while keeping every sentence individually
 *   clickable to inspect its underlying V1.3 memory, version history, and [Sn] provenance.
 * - Optional 1-click "分项明细" toggle restores topic-by-topic structured cards.
 * - tracking_issue always keeps explicit status-grouped lanes for risk & tracking clarity.
 */
export function IntegratedMemoryDossier({
  memories,
  asOf,
  showSpotlight = true,
  onOpenMemory,
}: {
  memories: readonly MemoryRecordView[];
  asOf: string | null;
  showSpotlight?: boolean;
  onOpenMemory: (record: MemoryRecordView, versionIndex?: number) => void;
}) {
  const [viewMode, setViewMode] = useState<'prose' | 'detail'>('prose');
  const spotlightItems = useMemo(
    () => (showSpotlight ? buildAttentionSpotlightItems(memories, asOf) : []),
    [memories, asOf, showSpotlight],
  );

  const groupedByCategory = useMemo(() => {
    const map = new Map<MemoryCategory, MemoryRecordView[]>();
    for (const cat of MEMORY_CATEGORIES) {
      map.set(cat.key, []);
    }
    for (const rec of memories) {
      map.get(rec.current.memory_category)?.push(rec);
    }
    return map;
  }, [memories]);

  const disputedSpotlightCount = spotlightItems.filter((i) => i.isDisputed).length;
  const riskSpotlightCount = spotlightItems.filter((i) => i.isActiveRisk).length;
  const trackingSpotlightCount = spotlightItems.filter((i) => i.isOpenTracking).length;

  return (
    <div className="dossier-stack">
      {/* Calm view-mode toolbar: Prose Narrative (default) vs Topic Detail Cards */}
      <div className="dossier-mode-bar">
        <span className="dossier-mode-hint">
          {viewMode === 'prose'
            ? '段落阅读模式 · 五类记忆各凝练为一段连贯文字，点击任意句子可查看详情与原文出处'
            : '分项明细模式 · 按 V1.3 子主题逐项展开'}
        </span>
        <div className="dossier-mode-switch" role="group" aria-label="底层记忆阅读模式">
          <button
            type="button"
            className={`dossier-mode-btn ${viewMode === 'prose' ? 'is-active' : ''}`}
            aria-pressed={viewMode === 'prose'}
            onClick={() => setViewMode('prose')}
          >
            段落阅读
          </button>
          <button
            type="button"
            className={`dossier-mode-btn ${viewMode === 'detail' ? 'is-active' : ''}`}
            aria-pressed={viewMode === 'detail'}
            onClick={() => setViewMode('detail')}
          >
            分项明细
          </button>
        </div>
      </div>

      {/* Attention Spotlight Band */}
      {spotlightItems.length > 0 && (
        <section className="dossier-spotlight" aria-label="当前重点关注">
          <div className="dossier-spotlight-head">
            <div className="dossier-spotlight-title-wrap">
              <span className="dossier-spotlight-bar" aria-hidden="true" />
              <strong className="dossier-spotlight-title">当前重点关注</strong>
              <span className="dossier-spotlight-sub">
                优先核查争议、活跃风险与持续跟踪项（共 {spotlightItems.length} 项）
              </span>
            </div>
            <div className="dossier-spotlight-counts">
              {disputedSpotlightCount > 0 && (
                <span className="status-badge tone-disputed">争议 {disputedSpotlightCount}</span>
              )}
              {riskSpotlightCount > 0 && (
                <span className="status-badge tone-risk">风险 {riskSpotlightCount}</span>
              )}
              {trackingSpotlightCount > 0 && (
                <span className="status-badge tone-tracking">跟踪 {trackingSpotlightCount}</span>
              )}
            </div>
          </div>

          <div className="dossier-spotlight-list">
            {spotlightItems.map((item) => {
              const badgeWords = [
                item.isDisputed ? '争议' : '',
                item.isActiveRisk ? '活跃风险' : '',
                item.trackingLabel ?? '',
              ]
                .filter(Boolean)
                .join('、');
              return (
                <button
                  type="button"
                  key={`spot-${item.memoryId}`}
                  className={`dossier-spotlight-row ${
                    item.isDisputed ? 'is-disputed' : item.isActiveRisk ? 'is-risk' : 'is-tracking'
                  }`}
                  aria-label={`重点关注：${item.topicLabel}（${badgeWords}）`}
                  onClick={() => onOpenMemory(item.record, 0)}
                >
                  <span className="dossier-spotlight-topic">{item.topicLabel}</span>
                  <span className="dossier-spotlight-cat">{item.categoryShortLabel}</span>
                  <span className="dossier-spotlight-text">{item.impression}</span>
                  <span className="dossier-spotlight-right">
                    <ExceptionBadges snapshot={item.record.current} />
                    <span className="dossier-row-chev" aria-hidden="true">
                      <ChevronRightIcon size={13} />
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* 5 Heterogeneous Integrated Category Panels */}
      {MEMORY_CATEGORIES.map((cat) => {
        const rawItems = groupedByCategory.get(cat.key) ?? [];
        if (rawItems.length === 0) return null;

        if (cat.key === 'company_profile') {
          const sorted = [...rawItems].sort(
            (a, b) =>
              (TOPIC_ORDER[a.current.topic_key] ?? 999) -
              (TOPIC_ORDER[b.current.topic_key] ?? 999),
          );
          return (
            <section key={cat.key} className="memory-section dossier-section">
              <div className="memory-section-head">
                <h3 className="memory-section-title">{cat.label}</h3>
                <span className="memory-section-count">{sorted.length}</span>
                <span className="dossier-section-hint">
                  {viewMode === 'prose'
                    ? '由底层主题记忆聚合为一段连贯画像，悬停/点击任一句查详情与原文'
                    : '点击任意条目查看详情与出处'}
                </span>
              </div>
              {viewMode === 'prose' ? (
                <div className="dossier-card dossier-prose-card" aria-label="企业基础画像汇总">
                  <p className="dossier-prose-para">
                    {sorted.map((rec) => {
                      const snap = rec.current;
                      const topicLabel = TOPIC_MAP[snap.topic_key]?.label ?? snap.topic_key;
                      const impression = snap.impression ?? snap.title;
                      const needsBadge =
                        snap.verification_status !== 'verified' ||
                        snap.lifecycle_status === 'invalidated' ||
                        isActiveRisk(snap.memory_type, snap.risk_status);
                      return (
                        <button
                          type="button"
                          key={rec.memory_id}
                          aria-label={`${topicLabel}：${impression}`}
                          title={`「${topicLabel} · v${snap.version}」点击查看详情与原文出处`}
                          className={`dossier-prose-clause ${itemToneClass(rec)}`}
                          onClick={() => onOpenMemory(rec, 0)}
                        >
                          <span className="dossier-prose-text">
                            {renderMetricEmphasis(formatProseSentence(impression))}
                          </span>
                          {needsBadge && (
                            <span className="dossier-prose-inline-badge">
                              <ExceptionBadges snapshot={snap} />
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </p>
                </div>
              ) : (
                <div className="dossier-card dossier-profile-sheet" aria-label="企业基础画像汇总">
                  {sorted.map((rec) => {
                    const snap = rec.current;
                    const topicLabel = TOPIC_MAP[snap.topic_key]?.label ?? snap.topic_key;
                    const impression = snap.impression ?? snap.title;
                    return (
                      <button
                        type="button"
                        key={rec.memory_id}
                        aria-label={`${topicLabel}：${impression}`}
                        className={`dossier-inline-row ${itemToneClass(rec)}`}
                        onClick={() => onOpenMemory(rec, 0)}
                      >
                        <span className="dossier-inline-body">
                          <strong className="dossier-inline-topic">{topicLabel}：</strong>
                          <span className="dossier-inline-text">{renderMetricEmphasis(impression)}</span>
                        </span>
                        <span className="dossier-cell-meta">
                          <ExceptionBadges snapshot={snap} />
                          <span className="dossier-ver-tag">v{snap.version}</span>
                          <span className="dossier-row-chev" aria-hidden="true">
                            <ChevronRightIcon size={12} />
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          );
        }

        if (cat.key === 'financial_characteristics') {
          const sorted = sortBySeverityThenTopic(rawItems);
          const kpiChips = sorted
            .map((rec) => {
              const snap = rec.current;
              const impression = snap.impression ?? snap.title;
              const kpi = extractPrimaryKpiToken(impression);
              if (!kpi) return null;
              return {
                rec,
                topicLabel: TOPIC_MAP[snap.topic_key]?.label ?? snap.topic_key,
                kpi,
              };
            })
            .filter((item): item is { rec: MemoryRecordView; topicLabel: string; kpi: string } => item !== null);
          return (
            <section key={cat.key} className="memory-section dossier-section">
              <div className="memory-section-head">
                <h3 className="memory-section-title">{cat.label}</h3>
                <span className="memory-section-count">{sorted.length}</span>
                <span className="dossier-section-hint">
                  {viewMode === 'prose'
                    ? '核心指标速览 + 财务特征一段式综述，点击任一句或指标查原文'
                    : '关键指标与异常特征'}
                </span>
              </div>
              {viewMode === 'prose' ? (
                <div className="dossier-card dossier-prose-card">
                  {kpiChips.length > 0 && (
                    <div className="dossier-prose-kpi-strip" aria-label="关键财务指标速览">
                      {kpiChips.map((chip) => (
                        <button
                          type="button"
                          key={`kpi-${chip.rec.memory_id}`}
                          className={`dossier-prose-kpi-chip ${itemToneClass(chip.rec)}`}
                          title={`查看「${chip.topicLabel}」详情与原文`}
                          onClick={() => onOpenMemory(chip.rec, 0)}
                        >
                          <span className="dossier-prose-kpi-label">{chip.topicLabel}</span>
                          <strong className="dossier-prose-kpi-val">{chip.kpi}</strong>
                        </button>
                      ))}
                    </div>
                  )}
                  <p className="dossier-prose-para">
                    {sorted.map((rec) => {
                      const snap = rec.current;
                      const topicLabel = TOPIC_MAP[snap.topic_key]?.label ?? snap.topic_key;
                      const impression = snap.impression ?? snap.title;
                      const needsBadge =
                        snap.verification_status !== 'verified' ||
                        snap.lifecycle_status === 'invalidated' ||
                        isActiveRisk(snap.memory_type, snap.risk_status);
                      return (
                        <button
                          type="button"
                          key={rec.memory_id}
                          aria-label={`${topicLabel}：${impression}`}
                          title={`「${topicLabel} · v${snap.version}」点击查看详情与原文出处`}
                          className={`dossier-prose-clause ${itemToneClass(rec)}`}
                          onClick={() => onOpenMemory(rec, 0)}
                        >
                          <span className="dossier-prose-text">
                            {renderMetricEmphasis(formatProseSentence(impression))}
                          </span>
                          {needsBadge && (
                            <span className="dossier-prose-inline-badge">
                              <ExceptionBadges snapshot={snap} />
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </p>
                </div>
              ) : (
                <div className="dossier-card dossier-finance-grid">
                  {sorted.map((rec) => {
                    const snap = rec.current;
                    const topicLabel = TOPIC_MAP[snap.topic_key]?.label ?? snap.topic_key;
                    const impression = snap.impression ?? snap.title;
                    const kpi = extractPrimaryKpiToken(impression);
                    return (
                      <button
                        type="button"
                        key={rec.memory_id}
                        className={`dossier-finance-cell ${itemToneClass(rec)}`}
                        onClick={() => onOpenMemory(rec, 0)}
                      >
                        <div className="dossier-fact-top">
                          <span className="dossier-topic-wrap">
                            <span className="dossier-topic-strong">{topicLabel}</span>
                            {snap.report_periods.slice(0, 2).map((period) => (
                              <span key={period} className="dossier-period-pill">
                                {period}
                              </span>
                            ))}
                          </span>
                          <span className="dossier-cell-meta">
                            {kpi && <span className="dossier-kpi-pill is-finance">{kpi}</span>}
                            <ExceptionBadges snapshot={snap} />
                            <span className="dossier-ver-tag">v{snap.version}</span>
                            <span className="dossier-row-chev" aria-hidden="true">
                              <ChevronRightIcon size={13} />
                            </span>
                          </span>
                        </div>
                        <p className="dossier-fact-body">{renderMetricEmphasis(impression)}</p>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          );
        }

        if (cat.key === 'major_event') {
          const sorted = sortByDateDescThenSeverity(rawItems, 'event');
          return (
            <section key={cat.key} className="memory-section dossier-section">
              <div className="memory-section-head">
                <h3 className="memory-section-title">{cat.label}</h3>
                <span className="memory-section-count">{sorted.length}</span>
                <span className="dossier-section-hint">
                  {viewMode === 'prose'
                    ? '按发生时间倒序汇总，点击任一句查详情与原文'
                    : '按发生/归档时间倒序'}
                </span>
              </div>
              {viewMode === 'prose' ? (
                <div className="dossier-card dossier-prose-card" aria-label="重大事件汇总">
                  {renderProseParagraph(sorted, onOpenMemory, false)}
                </div>
              ) : (
                <div className="dossier-card dossier-stream-list">
                  {sorted.map((rec) => {
                    const snap = rec.current;
                    const topicLabel = TOPIC_MAP[snap.topic_key]?.label ?? snap.topic_key;
                    const impression = snap.impression ?? snap.title;
                    const dateLabel = formatRecordDateLabel(rec, 'event');
                    return (
                      <button
                        type="button"
                        key={rec.memory_id}
                        className={`dossier-stream-row ${itemToneClass(rec)}`}
                        onClick={() => onOpenMemory(rec, 0)}
                      >
                        <span className="dossier-stream-date">{dateLabel}</span>
                        <span className="dossier-stream-axis" aria-hidden="true">
                          <i className="dossier-stream-dot" />
                        </span>
                        <div className="dossier-stream-main">
                          <div className="dossier-stream-head">
                            <span className="dossier-topic-strong">{topicLabel}</span>
                            <span className="dossier-cell-meta">
                              <ExceptionBadges snapshot={snap} />
                              <span className="dossier-ver-tag">v{snap.version}</span>
                              <span className="dossier-row-chev" aria-hidden="true">
                                <ChevronRightIcon size={13} />
                              </span>
                            </span>
                          </div>
                          <p className="dossier-fact-body">{impression}</p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          );
        }

        if (cat.key === 'tracking_issue') {
          const sorted = sortBySeverityThenTopic(rawItems);
          if (viewMode === 'prose') {
            return (
              <section key={cat.key} className="memory-section dossier-section">
                <div className="memory-section-head">
                  <h3 className="memory-section-title">{cat.label}</h3>
                  <span className="memory-section-count">{sorted.length}</span>
                  <span className="dossier-section-hint">
                    按风险与跟踪优先级汇总，点击任一句查详情与原文
                  </span>
                </div>
                <div className="dossier-card dossier-prose-card" aria-label="持续跟踪事项汇总">
                  {renderProseParagraph(sorted, onOpenMemory, true)}
                </div>
              </section>
            );
          }
          const riskOrDisputed = sorted.filter(
            (r) =>
              r.current.verification_status === 'disputed' ||
              isActiveRisk(r.current.memory_type, r.current.risk_status),
          );
          const riskIds = new Set(riskOrDisputed.map((r) => r.memory_id));
          const activeTracking = sorted.filter(
            (r) => !riskIds.has(r.memory_id) && isOpenTrackingStatus(r.current.tracking_status),
          );
          const activeIds = new Set(activeTracking.map((r) => r.memory_id));
          const closedItems = sorted.filter(
            (r) =>
              !riskIds.has(r.memory_id) &&
              !activeIds.has(r.memory_id) &&
              (r.current.tracking_status === 'completed' ||
                r.current.tracking_status === 'terminated' ||
                r.current.lifecycle_status === 'invalidated'),
          );
          const closedIds = new Set(closedItems.map((r) => r.memory_id));
          const unassignedTracking = sorted.filter(
            (r) =>
              !riskIds.has(r.memory_id) &&
              !activeIds.has(r.memory_id) &&
              !closedIds.has(r.memory_id),
          );

          const lanes: Array<{ key: string; title: string; tone: string; items: MemoryRecordView[] }> = [
            { key: 'alert', title: '活跃风险与争议', tone: 'is-alert', items: riskOrDisputed },
            { key: 'open', title: '推进与持续观察', tone: 'is-open', items: activeTracking },
            { key: 'unassigned', title: '待明确跟踪状态', tone: 'is-unassigned', items: unassignedTracking },
            { key: 'closed', title: '已闭环与阶段归档', tone: 'is-closed', items: closedItems },
          ].filter((lane) => lane.items.length > 0);

          return (
            <section key={cat.key} className="memory-section dossier-section">
              <div className="memory-section-head">
                <h3 className="memory-section-title">{cat.label}</h3>
                <span className="memory-section-count">{sorted.length}</span>
                <span className="dossier-section-hint">按风险与跟踪状态分组</span>
              </div>
              <div className="dossier-card dossier-tracking-board">
                {lanes.map((lane) => (
                  <div key={lane.key} className={`dossier-tracking-group ${lane.tone}`}>
                    {(lanes.length > 1 || lane.key === 'unassigned') && (
                      <div className="dossier-tracking-group-head">
                        <span>{lane.title}</span>
                        <small>{lane.items.length}</small>
                      </div>
                    )}
                    <div className="dossier-tracking-rows">
                      {lane.items.map((rec) => {
                        const snap = rec.current;
                        const topicLabel = TOPIC_MAP[snap.topic_key]?.label ?? snap.topic_key;
                        const impression = snap.impression ?? snap.title;
                        return (
                          <button
                            type="button"
                            key={rec.memory_id}
                            className={`dossier-tracking-row ${itemToneClass(rec)}`}
                            onClick={() => onOpenMemory(rec, 0)}
                          >
                            <div className="dossier-fact-top">
                              <span className="dossier-topic-strong">{topicLabel}</span>
                              <span className="dossier-cell-meta">
                                <ExceptionBadges snapshot={snap} />
                                {snap.status_as_of && (
                                  <span className="dossier-period-pill">
                                    截至 {snap.status_as_of.slice(0, 10)}
                                  </span>
                                )}
                                <span className="dossier-ver-tag">v{snap.version}</span>
                                <span className="dossier-row-chev" aria-hidden="true">
                                  <ChevronRightIcon size={13} />
                                </span>
                              </span>
                            </div>
                            <p className="dossier-fact-body">{impression}</p>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          );
        }

        // 5. review_record -> Prose summary (default) or chronological review work log
        const sorted = sortByDateDescThenSeverity(rawItems, 'work');
        return (
          <section key={cat.key} className="memory-section dossier-section">
            <div className="memory-section-head">
              <h3 className="memory-section-title">{cat.label}</h3>
              <span className="memory-section-count">{sorted.length}</span>
              <span className="dossier-section-hint">
                {viewMode === 'prose'
                  ? '研审结论与复核纪要汇总，点击任一句查详情与原文'
                  : `${CATEGORY_MAP[cat.key].shortLabel}工作日志`}
              </span>
            </div>
            {viewMode === 'prose' ? (
              <div className="dossier-card dossier-prose-card" aria-label="历史审查与工作记录汇总">
                {renderProseParagraph(sorted, onOpenMemory, false)}
              </div>
            ) : (
              <div className="dossier-card dossier-review-log">
                {sorted.map((rec) => {
                  const snap = rec.current;
                  const topicLabel = TOPIC_MAP[snap.topic_key]?.label ?? snap.topic_key;
                  const impression = snap.impression ?? snap.title;
                  const dateLabel = formatRecordDateLabel(rec, 'work');
                  return (
                    <button
                      type="button"
                      key={rec.memory_id}
                      className={`dossier-log-row ${itemToneClass(rec)}`}
                      onClick={() => onOpenMemory(rec, 0)}
                    >
                      <span className="dossier-log-date">{dateLabel}</span>
                      <span className="dossier-topic-strong dossier-log-topic">{topicLabel}</span>
                      <span className="dossier-log-text">{impression}</span>
                      <span className="dossier-cell-meta">
                        <ExceptionBadges snapshot={snap} />
                        <span className="dossier-ver-tag">v{snap.version}</span>
                        <span className="dossier-row-chev" aria-hidden="true">
                          <ChevronRightIcon size={13} />
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
