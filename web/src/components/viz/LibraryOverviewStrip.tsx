import type { CompanyCardSummaryView, CompanyProfileView } from '../../services/memory-client.js';
import {
  computeCategoryCoverageMetrics,
  computeLibraryWallMetrics,
  type WallQuickFilter,
} from '../../services/viz-metrics.js';

/**
 * Single-row Swiss-minimalist aggregate strip for the Level 1 Multi-Company Card Wall.
 * Strictly separates complete-company formal averages from partial/incomplete company counts
 * so production PARTIAL responses never distort full-library statistics.
 */
export function LibraryOverviewStrip({
  companyCards,
  activeQuickFilter,
  onChangeQuickFilter,
}: {
  companyCards: readonly CompanyCardSummaryView[];
  activeQuickFilter: WallQuickFilter;
  onChangeQuickFilter: (next: WallQuickFilter) => void;
}) {
  if (companyCards.length === 0) return null;

  const metrics = computeLibraryWallMetrics(companyCards);
  const { verification, hasIncompleteData } = metrics;
  const denom = Math.max(1, verification.total);
  const pct = (count: number) => `${((count / denom) * 100).toFixed(1)}%`;

  const toggleFilter = (target: Exclude<WallQuickFilter, 'all' | 'alerts'>) => {
    onChangeQuickFilter(activeQuickFilter === target ? 'all' : target);
  };

  const memoryTitle = hasIncompleteData
    ? `完整 ${metrics.completeCompanyCount} 家共 ${metrics.completeActiveMemories} 条；另有 ${metrics.companiesWithIncompleteData} 家数据不完整，已读取 ${metrics.incompleteActiveMemories} 条`
    : undefined;

  const p0Title = hasIncompleteData
    ? metrics.completeCompanyCount > 0
      ? `仅按数据完整的 ${metrics.completeCompanyCount} 家企业计算平均覆盖率，排除 ${metrics.companiesWithIncompleteData} 家不完整企业`
      : '全部企业数据均不完整，暂不计算完整平均覆盖率'
    : undefined;

  return (
    <section className="viz-wall-strip" aria-label="企业记忆库全局概览">
      <div className="viz-wall-metrics">
        <div className="viz-wall-stat">
          <span className="viz-wall-stat-label">归档企业</span>
          <strong className="viz-wall-stat-val">{metrics.companyCount} 家</strong>
        </div>
        <span className="viz-wall-divider" aria-hidden="true" />
        <div className="viz-wall-stat" title={memoryTitle}>
          <span className="viz-wall-stat-label">
            {hasIncompleteData ? '已读取有效记忆' : '当前有效记忆'}
          </span>
          <strong className="viz-wall-stat-val">
            {metrics.totalActiveMemories} 条
            {hasIncompleteData && (
              <small className="viz-wall-stat-sub">
                （完整 {metrics.completeActiveMemories}）
              </small>
            )}
          </strong>
        </div>
        <span className="viz-wall-divider" aria-hidden="true" />
        <div className="viz-wall-stat" title={p0Title}>
          <span className="viz-wall-stat-label">
            {hasIncompleteData
              ? `完整企业 P0 均覆（${metrics.completeCompanyCount}/${metrics.companyCount}）`
              : '核心 P0 平均覆盖'}
          </span>
          <strong className="viz-wall-stat-val">
            {metrics.completeAvgCoreCoveragePct !== null
              ? `${metrics.completeAvgCoreCoveragePct}%`
              : '待完整统计'}
          </strong>
        </div>
        <span className="viz-wall-divider" aria-hidden="true" />
        <div className="viz-wall-quick-filters" role="group" aria-label="按异常类型快筛企业">
          <button
            type="button"
            className={`viz-filter-chip is-disputed ${activeQuickFilter === 'disputed' ? 'is-active' : ''}`}
            aria-pressed={activeQuickFilter === 'disputed'}
            disabled={metrics.companiesWithDispute === 0}
            onClick={() => toggleFilter('disputed')}
          >
            <i className="viz-dot tone-disputed" aria-hidden="true" />
            <span>
              含争议 {metrics.companiesWithDispute} 家{hasIncompleteData ? '（已知）' : ''}
            </span>
          </button>
          <button
            type="button"
            className={`viz-filter-chip is-risk ${activeQuickFilter === 'risk' ? 'is-active' : ''}`}
            aria-pressed={activeQuickFilter === 'risk'}
            disabled={metrics.companiesWithRisk === 0}
            onClick={() => toggleFilter('risk')}
          >
            <i className="viz-dot tone-risk" aria-hidden="true" />
            <span>
              含风险 {metrics.companiesWithRisk} 家{hasIncompleteData ? '（已知）' : ''}
            </span>
          </button>
          {metrics.companiesWithIncompleteData > 0 && (
            <span className="viz-wall-incomplete-note">
              数据不完整 {metrics.companiesWithIncompleteData} 家
            </span>
          )}
        </div>
      </div>

      <div className="viz-wall-verif">
        <div className="viz-wall-verif-head">
          <span className="viz-wall-stat-label">
            {hasIncompleteData ? '已读记忆核验构成（不含未返回项）' : '全库核验构成'}
          </span>
          <span className="viz-wall-verif-legend">
            <span className="viz-legend-pair">
              <i className="viz-dot tone-verified" aria-hidden="true" />
              已核实 {verification.verified}
            </span>
            <span className="viz-legend-pair">
              <i className="viz-dot tone-pending" aria-hidden="true" />
              待复核 {verification.pending}
            </span>
            <span className="viz-legend-pair">
              <i className="viz-dot tone-unverified" aria-hidden="true" />
              未核实 {verification.unverified}
            </span>
            <span className="viz-legend-pair">
              <i className="viz-dot tone-disputed" aria-hidden="true" />
              争议 {verification.disputed}
            </span>
          </span>
        </div>
        <div
          className="viz-stacked-bar is-thin"
          role="img"
          aria-label={`${hasIncompleteData ? '已读取有效记忆' : '全库有效记忆'}核验状态：已核实 ${verification.verified} 条，待复核 ${verification.pending} 条，未核实 ${verification.unverified} 条，存在争议 ${verification.disputed} 条`}
        >
          {verification.verified > 0 && (
            <span
              className="viz-stack-seg seg-verified"
              style={{ width: pct(verification.verified) }}
              title={`已核实：${verification.verified} 条`}
            />
          )}
          {verification.pending > 0 && (
            <span
              className="viz-stack-seg seg-pending"
              style={{ width: pct(verification.pending) }}
              title={`待复核：${verification.pending} 条`}
            />
          )}
          {verification.unverified > 0 && (
            <span
              className="viz-stack-seg seg-unverified"
              style={{ width: pct(verification.unverified) }}
              title={`未核实：${verification.unverified} 条`}
            />
          )}
          {verification.disputed > 0 && (
            <span
              className="viz-stack-seg seg-disputed"
              style={{ width: pct(verification.disputed) }}
              title={`存在争议：${verification.disputed} 条`}
            />
          )}
        </div>
      </div>
    </section>
  );
}

/**
 * Non-interactive 5-segment mini coverage bar embedded inside each Level 1 Company Card.
 * Pure <div>/<span> markup so it never introduces nested interactive buttons inside card buttons.
 */
export function CompanyCoverageMiniBar({ profile }: { profile: CompanyProfileView }) {
  const categories = computeCategoryCoverageMetrics(profile);

  return (
    <div
      className="viz-card-cov"
      aria-label={`五类主题覆盖微条，核心 P0 覆盖 ${profile.core_topics_covered}/${profile.core_topics_total}`}
    >
      <div className="viz-card-cov-bars">
        {categories.map((cat) => {
          const alertText = [
            cat.disputedCount > 0 ? `争议 ${cat.disputedCount}` : '',
            cat.riskCount > 0 ? `风险 ${cat.riskCount}` : '',
          ]
            .filter(Boolean)
            .join('，');
          const tooltip = `${cat.label}：已覆盖 ${cat.coveredTopics}/${cat.totalTopics} 主题（${cat.activeCount} 条有效记忆${alertText ? `，含${alertText}` : ''}）`;
          const fillPct = cat.coveredTopics > 0 ? Math.max(16, cat.coveragePct) : 0;

          return (
            <span key={cat.category} className="viz-card-cov-slot" title={tooltip}>
              <span className="viz-card-cov-track">
                {fillPct > 0 && (
                  <span className="viz-card-cov-fill" style={{ width: `${fillPct}%` }} />
                )}
              </span>
              {(cat.disputedCount > 0 || cat.riskCount > 0) && (
                <i
                  className={`viz-card-cov-dot ${cat.riskCount > 0 ? 'tone-risk' : 'tone-disputed'}`}
                  aria-hidden="true"
                />
              )}
            </span>
          );
        })}
      </div>
      <span
        className="viz-card-cov-p0"
        title={`核心 P0 主题覆盖 ${profile.core_topics_covered}/${profile.core_topics_total}（${profile.core_coverage_pct}%）`}
      >
        P0 {profile.core_topics_covered}/{profile.core_topics_total}
      </span>
    </div>
  );
}
