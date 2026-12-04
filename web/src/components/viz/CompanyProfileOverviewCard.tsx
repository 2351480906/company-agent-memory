import { useId, useState } from 'react';
import type { CompanyProfileView } from '../../services/memory-client.js';
import type { VerificationStatus } from '../../services/taxonomy.js';
import {
  computeProfileVizMetrics,
  describeProfileChartFocus,
  isSameProfileChartFocus,
  type ProfileChartFocus,
} from '../../services/viz-metrics.js';
import { VizHoverPopover, type VizPopoverData } from './VizHoverPopover.js';

const VERIFICATION_SEGMENTS: readonly {
  status: VerificationStatus;
  label: string;
  strokeVar: string;
  dotClass: string;
  badgeTone: 'verified' | 'navy' | 'invalidated' | 'disputed';
}[] = [
  {
    status: 'verified',
    label: '已核实',
    strokeVar: 'var(--st-verified-fg)',
    dotClass: 'tone-verified',
    badgeTone: 'verified',
  },
  {
    status: 'pending',
    label: '待复核',
    strokeVar: 'var(--st-pending-fg)',
    dotClass: 'tone-pending',
    badgeTone: 'navy',
  },
  {
    status: 'unverified',
    label: '未核实',
    strokeVar: '#9aa8b8',
    dotClass: 'tone-unverified',
    badgeTone: 'invalidated',
  },
  {
    status: 'disputed',
    label: '存在争议',
    strokeVar: 'var(--st-disputed-fg)',
    dotClass: 'tone-disputed',
    badgeTone: 'disputed',
  },
];

/**
 * Swiss-minimalist dual-column profile overview card for Level 2 "记忆印象" and Right Panel "印象".
 * - Left: 5-category topic coverage horizontal bars with dispute/risk micro-dots.
 * - Right: Pure inline SVG verification status Donut Ring + interactive legend pills,
 *   P0 core coverage bar, and strictly orthogonal active risk / open tracking / invalidated archive chips.
 */
export function CompanyProfileOverviewCard({
  profile,
  riskStatusUnknown = false,
  compact = false,
  focus,
  matchedCount,
  onChangeFocus,
  onOpenGaps,
}: {
  profile: CompanyProfileView;
  riskStatusUnknown?: boolean;
  compact?: boolean;
  focus: ProfileChartFocus;
  matchedCount: number;
  onChangeFocus: (next: ProfileChartFocus) => void;
  onOpenGaps: () => void;
}) {
  const [popover, setPopover] = useState<VizPopoverData | null>(null);
  const [describedStatus, setDescribedStatus] = useState<VerificationStatus | null>(null);
  const tooltipId = useId();

  const clearPopover = () => {
    setPopover(null);
    setDescribedStatus(null);
  };

  const metrics = computeProfileVizMetrics(profile);
  const { verification } = metrics;
  const denom = Math.max(1, verification.total);
  const activeDescription = describeProfileChartFocus(focus);

  const toggleFocus = (target: ProfileChartFocus) => {
    onChangeFocus(isSameProfileChartFocus(focus, target) ? { kind: 'none' } : target);
  };

  // Pure SVG Donut Ring geometry
  const ringSize = compact ? 58 : 72;
  const center = ringSize / 2;
  const radius = compact ? 22 : 27;
  const strokeWidth = compact ? 6.5 : 8;
  const circumference = 2 * Math.PI * radius;

  const activeSlices = VERIFICATION_SEGMENTS.filter((seg) => verification[seg.status] > 0);
  const gapPx = activeSlices.length > 1 ? 1.8 : 0;

  let cumulativeFraction = 0;
  const donutSlices = activeSlices.map((seg) => {
    const count = verification[seg.status];
    const fraction = count / denom;
    const rawLen = fraction * circumference;
    const dashLen = Math.max(2, rawLen - gapPx);
    const dashOffset = -(cumulativeFraction * circumference);
    cumulativeFraction += fraction;
    return {
      ...seg,
      count,
      pct: Math.round(fraction * 100),
      dashLen,
      dashOffset,
    };
  });

  const hasVerificationFocus = focus.kind === 'verification';

  return (
    <section
      className={`panel-card viz-profile-overview ${compact ? 'is-compact' : ''}`}
      aria-label="单企业记忆覆盖与状态概览"
      onMouseLeave={clearPopover}
    >
      <div className="viz-profile-grid">
        {/* LEFT COLUMN: 5-Category Coverage Bars */}
        <div className="viz-profile-col">
          <div className="viz-col-head">
            <span className="viz-col-title">五类主题覆盖</span>
            <span className="viz-col-sub">点击分类联动筛选下方卡片</span>
          </div>

          <div className="viz-cat-bars" role="group" aria-label="按五类记忆分类筛选">
            {metrics.categories.map((cat) => {
              const target: ProfileChartFocus = { kind: 'category', category: cat.category };
              const isSelected = isSameProfileChartFocus(focus, target);
              const fillWidth = cat.coveredTopics > 0 ? Math.max(6, cat.coveragePct) : 0;

              return (
                <button
                  type="button"
                  key={cat.category}
                  className={`viz-cat-row ${isSelected ? 'is-selected' : ''} ${cat.activeCount === 0 ? 'is-empty' : ''}`}
                  aria-pressed={isSelected}
                  onClick={() => toggleFocus(target)}
                >
                  <span className="viz-cat-label">{cat.shortLabel}</span>
                  <span className="viz-cat-track" aria-hidden="true">
                    {fillWidth > 0 && (
                      <span className="viz-cat-fill" style={{ width: `${fillWidth}%` }} />
                    )}
                  </span>
                  <span className="viz-cat-nums">
                    <span className="viz-cat-ratio">
                      {cat.coveredTopics}/{cat.totalTopics}
                    </span>
                    <span className="viz-cat-alerts" aria-hidden="true">
                      {cat.disputedCount > 0 && (
                        <i
                          className="viz-dot tone-disputed"
                          title={`存在争议 ${cat.disputedCount} 条`}
                        />
                      )}
                      {cat.riskCount > 0 && (
                        <i
                          className="viz-dot tone-risk"
                          title={`活跃风险 ${cat.riskCount} 条`}
                        />
                      )}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* RIGHT COLUMN: Orthogonal Verification Donut Ring + P0 + Risk/Tracking/Invalidated */}
        <div className="viz-profile-col viz-profile-col-right">
          <div className="viz-status-block">
            <div className="viz-col-head">
              <span className="viz-col-title">核验状态构成</span>
              <span className="viz-col-sub">当前有效 {metrics.activeTotal} 条</span>
            </div>

            {verification.total > 0 ? (
              <div className="viz-donut-row">
                <svg
                  className="viz-donut-svg"
                  width={ringSize}
                  height={ringSize}
                  viewBox={`0 0 ${ringSize} ${ringSize}`}
                  role="img"
                  aria-label={`核验状态环形分布：共 ${verification.total} 条有效记忆，已核实 ${verification.verified} 条，存在争议 ${verification.disputed} 条`}
                >
                  <circle
                    cx={center}
                    cy={center}
                    r={radius}
                    fill="none"
                    stroke="var(--bg-subtle)"
                    strokeWidth={strokeWidth}
                  />
                  <g transform={`rotate(-90 ${center} ${center})`}>
                    {donutSlices.map((slice) => {
                      const target: ProfileChartFocus = {
                        kind: 'verification',
                        status: slice.status,
                      };
                      const isSelected = isSameProfileChartFocus(focus, target);
                      const dimmed = hasVerificationFocus && !isSelected;
                      return (
                        <circle
                          key={slice.status}
                          cx={center}
                          cy={center}
                          r={radius}
                          fill="none"
                          stroke={slice.strokeVar}
                          strokeWidth={isSelected ? strokeWidth + 1.8 : strokeWidth}
                          strokeDasharray={`${slice.dashLen} ${circumference}`}
                          strokeDashoffset={slice.dashOffset}
                          strokeLinecap="butt"
                          opacity={dimmed ? 0.28 : 1}
                          className="viz-donut-slice"
                          onClick={() => toggleFocus(target)}
                          onMouseEnter={(e) =>
                            setPopover({
                              anchorRect: e.currentTarget.getBoundingClientRect(),
                              kicker: '核验状态分布',
                              title: `${slice.label} · ${slice.count} 条（${slice.pct}%）`,
                              badges: [{ label: `共 ${verification.total} 条`, tone: slice.badgeTone }],
                              hint: isSelected ? '点击取消筛选' : '点击筛选下方对应记忆卡片',
                            })
                          }
                          onMouseLeave={() => setPopover(null)}
                        >
                          <title>{`${slice.label}：${slice.count} 条（${slice.pct}%）`}</title>
                        </circle>
                      );
                    })}
                  </g>
                  <text
                    x={center}
                    y={center - (compact ? 1 : 2)}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize={compact ? '13' : '15'}
                    fontWeight="700"
                    fill="var(--text-primary)"
                    className="viz-svg-num"
                  >
                    {metrics.activeTotal}
                  </text>
                  <text
                    x={center}
                    y={center + (compact ? 10 : 12)}
                    textAnchor="middle"
                    fontSize="8.5"
                    fontWeight="500"
                    fill="var(--text-muted)"
                  >
                    有效
                  </text>
                </svg>

                <div className="viz-verif-pills is-grid" role="group" aria-label="按核验状态筛选">
                  {VERIFICATION_SEGMENTS.map(({ status, label, dotClass, badgeTone }) => {
                    const count = verification[status];
                    const pct = Math.round((count / denom) * 100);
                    const target: ProfileChartFocus = { kind: 'verification', status };
                    const isSelected = isSameProfileChartFocus(focus, target);
                    return (
                      <button
                        type="button"
                        key={status}
                        className={`viz-mini-pill ${isSelected ? 'is-active' : ''}`}
                        aria-pressed={isSelected}
                        aria-describedby={describedStatus === status ? tooltipId : undefined}
                        disabled={count === 0}
                        onClick={() => toggleFocus(target)}
                        onMouseEnter={(e) => {
                          if (count === 0) return;
                          setDescribedStatus(status);
                          setPopover({
                            anchorRect: e.currentTarget.getBoundingClientRect(),
                            kicker: '核验状态筛选',
                            title: `${label} · ${count} 条（${pct}%）`,
                            badges: [{ label: `${pct}%`, tone: badgeTone }],
                            hint: isSelected ? '点击取消筛选' : '点击联动筛选下方记忆卡片',
                          });
                        }}
                        onFocus={(e) => {
                          if (count === 0) return;
                          setDescribedStatus(status);
                          setPopover({
                            anchorRect: e.currentTarget.getBoundingClientRect(),
                            kicker: '核验状态筛选',
                            title: `${label} · ${count} 条（${pct}%）`,
                            badges: [{ label: `${pct}%`, tone: badgeTone }],
                            hint: isSelected ? '点击取消筛选' : '点击联动筛选下方记忆卡片',
                          });
                        }}
                        onMouseLeave={clearPopover}
                        onBlur={clearPopover}
                      >
                        <i className={`viz-dot ${dotClass}`} aria-hidden="true" />
                        <span>
                          {label} {count}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="viz-stacked-empty">当前时点暂无有效记忆</div>
            )}
          </div>

          <div className="viz-p0-block">
            <div className="viz-col-head">
              <span className="viz-col-title">
                核心 P0 覆盖 · {metrics.coreCovered}/{metrics.coreTotal}（{metrics.corePct}%）
              </span>
              {metrics.coreCovered < metrics.coreTotal && (
                <button type="button" className="link-button viz-inline-link" onClick={onOpenGaps}>
                  查看缺口项
                </button>
              )}
            </div>
            <div className="viz-p0-track" aria-hidden="true">
              <span className="viz-p0-fill" style={{ width: `${metrics.corePct}%` }} />
            </div>
          </div>

          <div className="viz-ortho-row" role="group" aria-label="独立风险、跟踪与失效归档快捷筛选">
            {riskStatusUnknown && metrics.activeRiskCount === 0 ? (
              <span className="viz-ortho-note">风险信息待确认</span>
            ) : (
              <>
                <button
                  type="button"
                  className={`viz-filter-chip is-risk ${focus.kind === 'active_risk' ? 'is-active' : ''}`}
                  aria-pressed={focus.kind === 'active_risk'}
                  disabled={metrics.activeRiskCount === 0}
                  onClick={() => toggleFocus({ kind: 'active_risk' })}
                >
                  <i className="viz-dot tone-risk" aria-hidden="true" />
                  <span>活跃风险 {metrics.activeRiskCount}</span>
                </button>
                {riskStatusUnknown && (
                  <span className="viz-ortho-note">数据不完整（仅统计已读）</span>
                )}
              </>
            )}

            <button
              type="button"
              className={`viz-filter-chip is-tracking ${focus.kind === 'open_tracking' ? 'is-active' : ''}`}
              aria-pressed={focus.kind === 'open_tracking'}
              disabled={metrics.openTrackingCount === 0}
              onClick={() => toggleFocus({ kind: 'open_tracking' })}
            >
              <i className="viz-dot tone-tracking" aria-hidden="true" />
              <span>跟踪中 {metrics.openTrackingCount}</span>
            </button>

            {metrics.invalidatedCount > 0 && (
              <button
                type="button"
                className={`viz-filter-chip is-invalidated ${focus.kind === 'invalidated' ? 'is-active' : ''}`}
                aria-pressed={focus.kind === 'invalidated'}
                onClick={() => toggleFocus({ kind: 'invalidated' })}
              >
                <i className="viz-dot tone-invalidated" aria-hidden="true" />
                <span>已失效归档 {metrics.invalidatedCount}</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {activeDescription && (
        <div className="viz-active-focus-bar" role="status">
          <span>
            当前图表筛选：<b>{activeDescription}</b>（显示 {matchedCount} 条）
          </span>
          <button
            type="button"
            className="link-button"
            onClick={() => onChangeFocus({ kind: 'none' })}
          >
            恢复全部
          </button>
        </div>
      )}

      <VizHoverPopover id={tooltipId} data={popover} />
    </section>
  );
}
