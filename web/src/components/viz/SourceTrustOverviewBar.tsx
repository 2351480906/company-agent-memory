import { useId, useMemo, useState } from 'react';
import type { MemoryRecordView, SourceDocumentView } from '../../services/memory-client.js';
import { computeSourceTrustMetrics } from '../../services/viz-metrics.js';
import { VizHoverPopover, type VizPopoverBadge, type VizPopoverData } from './VizHoverPopover.js';

/**
 * Source trust layering (documents vs. human context vs. non-evidence AI)
 * & per-source evidence contribution bar chart with shared VizHoverPopover.
 * Reusable in both Right Memory Panel ("出处" compact) and Level 2 Library ("原始出处" full).
 */
export function SourceTrustOverviewBar({
  sources,
  activeMemories,
  asOf,
  selectedSourceId,
  compact = false,
  onSelectSource,
}: {
  sources: readonly SourceDocumentView[];
  activeMemories: readonly MemoryRecordView[];
  asOf: string | null;
  selectedSourceId?: string | undefined;
  compact?: boolean;
  onSelectSource: (sourceId: string) => void;
}) {
  const [popover, setPopover] = useState<VizPopoverData | null>(null);
  const [describedSourceId, setDescribedSourceId] = useState<string | null>(null);
  const tooltipId = useId();

  const clearPopover = () => {
    setPopover(null);
    setDescribedSourceId(null);
  };

  const metrics = useMemo(
    () => computeSourceTrustMetrics(sources, activeMemories, asOf),
    [sources, activeMemories, asOf],
  );

  if (metrics.totalSources === 0) return null;

  const segDenom = Math.max(1, metrics.totalSegments);
  const segPct = (count: number) => `${((count / segDenom) * 100).toFixed(1)}%`;
  const topContribs = metrics.contributions.slice(0, compact ? 4 : 6);
  const barDenom = Math.max(1, metrics.maxContribution);

  return (
    <section
      className={`panel-card viz-source-overview ${compact ? 'is-compact' : ''}`}
      aria-label="来源可信分层与证据贡献概览"
      onMouseLeave={clearPopover}
    >
      <div className="viz-source-col">
        <div className="viz-col-head">
          <span className="viz-col-title">来源可信分层</span>
          <span className="viz-col-sub">共 {metrics.totalSegments} 条片段</span>
        </div>

        <div
          className="viz-stacked-bar is-thin"
          role="img"
          aria-label={`来源片段构成：权威文档 ${metrics.documentSegments} 段，用户与人工底稿 ${metrics.userContextSegments} 段，AI 辅助参考 ${metrics.assistantContextSegments} 段`}
        >
          {metrics.documentSegments > 0 && (
            <span
              className="viz-stack-seg seg-doc-trust"
              style={{ width: segPct(metrics.documentSegments) }}
              title={`权威文档片段：${metrics.documentSegments} 段`}
            />
          )}
          {metrics.userContextSegments > 0 && (
            <span
              className="viz-stack-seg seg-verified"
              style={{ width: segPct(metrics.userContextSegments) }}
              title={`用户与人工底稿：${metrics.userContextSegments} 段`}
            />
          )}
          {metrics.assistantContextSegments > 0 && (
            <span
              className="viz-stack-seg seg-ai-ref"
              style={{ width: segPct(metrics.assistantContextSegments) }}
              title={`AI 辅助参考（非独立事实证据）：${metrics.assistantContextSegments} 段`}
            />
          )}
          {metrics.otherContextSegments > 0 && (
            <span
              className="viz-stack-seg seg-unverified"
              style={{ width: segPct(metrics.otherContextSegments) }}
              title={`其他上下文片段：${metrics.otherContextSegments} 段`}
            />
          )}
        </div>

        <div className="viz-source-legend">
          <span className="viz-legend-pair">
            <i className="viz-dot tone-navy" aria-hidden="true" />
            权威文档 {metrics.documentCount} 份（{metrics.documentSegments} 段）
          </span>
          <span className="viz-legend-pair">
            <i className="viz-dot tone-verified" aria-hidden="true" />
            人工底稿 {metrics.userContextSegments} 段
          </span>
          {metrics.assistantContextSegments > 0 && (
            <span className="viz-legend-pair">
              <i className="viz-dot tone-invalidated is-hollow" aria-hidden="true" />
              AI 辅助参考 {metrics.assistantContextSegments} 段（非独立证据）
            </span>
          )}
        </div>
      </div>

      {topContribs.length > 0 && (
        <div className="viz-source-col viz-source-contrib">
          <div className="viz-col-head">
            <span className="viz-col-title">证据贡献度（支撑正式记忆）</span>
            <span className="viz-col-sub">悬浮看摘要 · 点击定位材料</span>
          </div>

          <div className="viz-contrib-list" role="group" aria-label="各材料支撑记忆数量">
            {topContribs.map((item) => {
              const widthPct =
                item.supportedMemoryCount > 0
                  ? Math.max(10, Math.round((item.supportedMemoryCount / barDenom) * 100))
                  : 0;
              const isSelected = selectedSourceId === item.sourceId;
              const showItemPopover = (el: HTMLElement) => {
                const badges: VizPopoverBadge[] = [
                  {
                    label: item.sourceKind === 'document' ? '权威文档' : '对话/人工底稿',
                    tone: item.sourceKind === 'document' ? 'navy' : 'verified',
                  },
                  { label: `${item.segmentCount} 段`, tone: 'invalidated' },
                ];
                setDescribedSourceId(item.sourceId);
                setPopover({
                  anchorRect: el.getBoundingClientRect(),
                  kicker: item.kindLabel,
                  title: item.title,
                  badges,
                  summary: item.syntheticNote
                    ? `支撑 ${item.supportedMemoryCount} 条有效记忆 · ${item.syntheticNote}`
                    : `当前时点下支撑 ${item.supportedMemoryCount} 条有效长期记忆（共 ${item.segmentCount} 条可引用片段）。`,
                  hint: '点击定位并展开该材料原文片段',
                });
              };

              return (
                <button
                  type="button"
                  key={item.sourceId}
                  className={`viz-contrib-row ${isSelected ? 'is-selected' : ''}`}
                  aria-describedby={describedSourceId === item.sourceId ? tooltipId : undefined}
                  onClick={() => {
                    clearPopover();
                    onSelectSource(item.sourceId);
                  }}
                  onMouseEnter={(e) => showItemPopover(e.currentTarget)}
                  onFocus={(e) => showItemPopover(e.currentTarget)}
                  onMouseLeave={clearPopover}
                  onBlur={clearPopover}
                >
                  <span className="viz-contrib-name">{item.title}</span>
                  <span className="viz-contrib-track" aria-hidden="true">
                    {widthPct > 0 && (
                      <span
                        className={`viz-contrib-fill ${item.sourceKind === 'context' ? 'is-context' : ''}`}
                        style={{ width: `${widthPct}%` }}
                      />
                    )}
                  </span>
                  <span className="viz-contrib-count">{item.supportedMemoryCount} 条</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <VizHoverPopover id={tooltipId} data={popover} />
    </section>
  );
}
