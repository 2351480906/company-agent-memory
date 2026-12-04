import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CompanyProfileView, MemoryRecordView } from '../../services/memory-client.js';
import {
  buildCompanyTopicRelationMap,
  type TopicMapDomainGroup,
  type TopicMapNode,
} from '../../services/viz-metrics.js';
import { VizHoverPopover, type VizPopoverBadge, type VizPopoverData } from './VizHoverPopover.js';

interface BoxRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  centerX: number;
  centerY: number;
}

/**
 * Bilateral Hub-and-Spoke Cognitive Topic Relation Map for Level 2 "记忆印象":
 * - Left wing: 企业基础画像 + 经营与财务特征
 * - Center hub: Current company identity, P0 coverage, and high-signal alert counts
 * - Right wing: 重大事件 + 持续跟踪事项 + 历史审查与工作记录
 * - SVG layer renders calm hub-to-domain branches + real related_memory_ids cross-topic arcs.
 */
export function CompanyTopicRelationMap({
  profile,
  memories,
  asOf,
  onOpenMemory,
}: {
  profile: CompanyProfileView;
  memories: readonly MemoryRecordView[];
  asOf: string | null;
  onOpenMemory: (record: MemoryRecordView, versionIndex?: number) => void;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const [boxes, setBoxes] = useState<Record<string, BoxRect>>({});
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [popover, setPopover] = useState<VizPopoverData | null>(null);
  const [describedId, setDescribedId] = useState<string | null>(null);
  const tooltipId = useId();

  const model = useMemo(
    () => buildCompanyTopicRelationMap({ profile, memories, asOf }),
    [profile, memories, asOf],
  );

  const measure = useCallback(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const stageRect = stage.getBoundingClientRect();
    if (stageRect.width <= 0 || stageRect.height <= 0) {
      setStageSize({ width: 0, height: 0 });
      setBoxes({});
      return;
    }
    const next: Record<string, BoxRect> = {};
    stage.querySelectorAll<HTMLElement>('[data-tmap-box]').forEach((el) => {
      const key = el.dataset.tmapBox;
      if (!key) return;
      const r = el.getBoundingClientRect();
      next[key] = {
        left: r.left - stageRect.left,
        right: r.right - stageRect.left,
        top: r.top - stageRect.top,
        bottom: r.bottom - stageRect.top,
        centerX: r.left - stageRect.left + r.width / 2,
        centerY: r.top - stageRect.top + r.height / 2,
      };
    });
    setStageSize({ width: Math.round(stageRect.width), height: Math.round(stageRect.height) });
    setBoxes(next);
  }, []);

  useLayoutEffect(() => {
    measure();
    const stage = stageRef.current;
    if (!stage) return;
    window.addEventListener('resize', measure);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => measure());
      observer.observe(stage);
    }
    return () => {
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, [measure, model]);

  const highlight = useMemo(() => {
    if (!hoveredId) return null;
    const nodes = new Set<string>([hoveredId]);
    const edges = new Set<string>();
    for (const edge of model.relationEdges) {
      if (edge.fromId === hoveredId || edge.toId === hoveredId) {
        edges.add(edge.id);
        nodes.add(edge.fromId);
        nodes.add(edge.toId);
      }
    }
    return { nodes, edges };
  }, [hoveredId, model.relationEdges]);

  const clearHover = () => {
    setHoveredId(null);
    setPopover(null);
    setDescribedId(null);
  };

  const showNodePopover = (el: HTMLElement, node: TopicMapNode) => {
    const badges: VizPopoverBadge[] = [{ label: `v${node.version}`, tone: 'navy' }];
    if (node.isDisputed) badges.push({ label: '存在争议', tone: 'disputed' });
    if (node.isActiveRisk) badges.push({ label: '活跃风险', tone: 'risk' });
    if (node.trackingLabel) badges.push({ label: node.trackingLabel, tone: 'tracking' });
    if (node.lifecycleStatus === 'invalidated') {
      badges.push({ label: '已失效', tone: 'invalidated' });
    }
    if (node.relatedIds.length > 0) {
      badges.push({ label: `关联 ${node.relatedIds.length} 项`, tone: 'synth' });
    }

    const rect = el.getBoundingClientRect();
    setHoveredId(node.memoryId);
    setDescribedId(node.memoryId);
    setPopover({
      anchorRect: rect,
      preferBelow: rect.top < 320,
      kicker: `${node.categoryShortLabel}${node.reportPeriods.length > 0 ? ` · ${node.reportPeriods[0]}` : ''}`,
      title: node.topicLabel,
      badges,
      summary: node.impression,
      hint:
        node.relatedIds.length > 0
          ? `已高亮 ${node.relatedIds.length} 条跨主题关联 · 点击查看完整记忆详情`
          : '点击查看完整记忆详情与原始出处',
    });
  };

  if (model.totalNodes === 0) {
    return (
      <section className="panel-card empty-state" aria-label="企业记忆主题关联图谱">
        <b>当前筛选条件下暂无可展示的主题节点</b>
      </section>
    );
  }

  const hubBox = boxes['hub'];

  const renderDomainBranch = (domain: TopicMapDomainGroup) => {
    if (domain.nodes.length === 0) return null;
    const isLeft = domain.side === 'left';
    return (
      <div
        key={domain.category}
        className={`viz-tmap-branch ${isLeft ? 'is-left' : 'is-right'}`}
        data-tmap-box={`domain:${domain.category}`}
      >
        <div className="viz-tmap-branch-head">
          <span className="viz-tmap-branch-title">{domain.label}</span>
          <span className="viz-tmap-branch-count">
            {domain.nodes.length}
            {domain.totalTopics > 0 ? `/${domain.totalTopics}` : ''}
          </span>
        </div>

        <div className="viz-tmap-nodes">
          {domain.nodes.map((node) => {
            const isDimmed = Boolean(highlight && !highlight.nodes.has(node.memoryId));
            const isLit = Boolean(highlight && highlight.nodes.has(node.memoryId));
            const isSelf = hoveredId === node.memoryId;
            const tone = node.isDisputed
              ? 'is-disputed'
              : node.isActiveRisk
                ? 'is-risk'
                : node.isOpenTracking
                  ? 'is-tracking'
                  : node.lifecycleStatus === 'invalidated'
                    ? 'is-invalidated'
                    : '';

            return (
              <button
                type="button"
                key={node.memoryId}
                data-tmap-box={`node:${node.memoryId}`}
                className={`viz-tmap-node ${tone} ${isLit ? 'is-lit' : ''} ${isSelf ? 'is-self' : ''} ${isDimmed ? 'is-dimmed' : ''}`}
                aria-label={`图谱节点：${node.topicLabel} v${node.version}${node.isDisputed ? ' 存在争议' : ''}${node.isActiveRisk ? ' 活跃风险' : ''}${node.relatedIds.length > 0 ? ` 关联 ${node.relatedIds.length} 项` : ''}`}
                aria-describedby={describedId === node.memoryId ? tooltipId : undefined}
                onClick={() => {
                  clearHover();
                  onOpenMemory(node.record, 0);
                }}
                onMouseEnter={(e) => showNodePopover(e.currentTarget, node)}
                onFocus={(e) => showNodePopover(e.currentTarget, node)}
                onMouseLeave={clearHover}
                onBlur={clearHover}
              >
                <span className="viz-tmap-node-top">
                  <span className="viz-tmap-node-title">{node.topicLabel}</span>
                  <span className="viz-tmap-node-meta">
                    {node.isDisputed && <i className="viz-dot tone-disputed" aria-hidden="true" />}
                    {node.isActiveRisk && <i className="viz-dot tone-risk" aria-hidden="true" />}
                    {node.isOpenTracking && !node.isDisputed && !node.isActiveRisk && (
                      <i className="viz-dot tone-tracking" aria-hidden="true" />
                    )}
                    {node.relatedIds.length > 0 && (
                      <span className="viz-tmap-rel-count" title={`存在 ${node.relatedIds.length} 条关联记忆`}>
                        联{node.relatedIds.length}
                      </span>
                    )}
                    <span className="viz-tmap-ver">v{node.version}</span>
                  </span>
                </span>
                <span className="viz-tmap-node-summary">{node.impression}</span>
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <section
      className="panel-card viz-tmap-card"
      aria-label="企业记忆主题关联图谱"
      onMouseLeave={clearHover}
    >
      <div className="viz-tmap-head">
        <div className="viz-col-head">
          <span className="viz-col-title">企业记忆主题关联图谱</span>
          <span className="viz-col-sub">
            共 {model.totalNodes} 项主题记忆 · {model.relationEdges.length} 条跨主题关联（悬浮高亮关联链，点击直达详情）
          </span>
        </div>

        <div className="viz-tmap-legend" aria-label="图谱图例">
          <span className="viz-legend-pair">
            <i className="viz-dot tone-disputed" aria-hidden="true" />
            争议
          </span>
          <span className="viz-legend-pair">
            <i className="viz-dot tone-risk" aria-hidden="true" />
            风险
          </span>
          <span className="viz-legend-pair">
            <i className="viz-dot tone-tracking" aria-hidden="true" />
            跟踪
          </span>
          <span className="viz-legend-pair">
            <i className="viz-tmap-edge-swatch" aria-hidden="true" />
            关联记忆
          </span>
        </div>
      </div>

      <div className="viz-tmap-stage" ref={stageRef}>
        {stageSize.width > 0 && stageSize.height > 0 && (
          <svg
            className="viz-tmap-svg"
            width={stageSize.width}
            height={stageSize.height}
            viewBox={`0 0 ${stageSize.width} ${stageSize.height}`}
            aria-hidden="true"
          >
            {/* 1. Calm Bezier trunks from Center Hub to each visible domain branch */}
            {hubBox &&
              [...model.leftDomains, ...model.rightDomains].map((domain) => {
                if (domain.nodes.length === 0) return null;
                const b = boxes[`domain:${domain.category}`];
                if (!b) return null;
                const isLeft = domain.side === 'left';
                const x1 = isLeft ? hubBox.left : hubBox.right;
                const y1 = hubBox.centerY;
                const x2 = isLeft ? b.right : b.left;
                const y2 = b.top + 18;
                const midX = (x1 + x2) / 2;
                const d = `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`;
                return (
                  <path
                    key={`trunk-${domain.category}`}
                    d={d}
                    fill="none"
                    stroke="var(--border-strong)"
                    strokeWidth="1.25"
                    opacity={highlight ? 0.25 : 0.65}
                  />
                );
              })}

            {/* 2. Real related_memory_ids cross-topic relation arcs */}
            {model.relationEdges.map((edge, idx) => {
              const a = boxes[`node:${edge.fromId}`];
              const b = boxes[`node:${edge.toId}`];
              if (!a || !b) return null;

              const isLit = Boolean(highlight && highlight.edges.has(edge.id));
              const isDimmed = Boolean(highlight && !isLit);

              const aOnLeft = hubBox ? a.centerX < hubBox.centerX : a.centerX < stageSize.width / 2;
              const bOnLeft = hubBox ? b.centerX < hubBox.centerX : b.centerX < stageSize.width / 2;

              let d: string;
              if (aOnLeft !== bOnLeft) {
                // Cross-wing sweeping curve cleanly passing through the hub channel
                const leftNode = aOnLeft ? a : b;
                const rightNode = aOnLeft ? b : a;
                const x1 = leftNode.right;
                const y1 = leftNode.centerY;
                const x2 = rightNode.left;
                const y2 = rightNode.centerY;
                const midX = (x1 + x2) / 2;
                const verticalBend = (idx % 2 === 0 ? -1 : 1) * 14;
                d = `M ${x1} ${y1} C ${midX} ${y1 + verticalBend}, ${midX} ${y2 + verticalBend}, ${x2} ${y2}`;
              } else {
                // Same-wing outer gutter arc so it never cuts across node text
                const x = aOnLeft ? Math.min(a.left, b.left) : Math.max(a.right, b.right);
                const bow = (aOnLeft ? -1 : 1) * (18 + (idx % 3) * 7);
                const ctrlX = Math.max(4, Math.min(stageSize.width - 4, x + bow));
                d = `M ${x} ${a.centerY} C ${ctrlX} ${a.centerY}, ${ctrlX} ${b.centerY}, ${x} ${b.centerY}`;
              }

              const stroke = edge.isAttention
                ? 'var(--st-disputed-fg)'
                : 'var(--accent-slate)';

              return (
                <path
                  key={edge.id}
                  d={d}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={isLit ? 2.2 : 1.35}
                  strokeDasharray={isLit ? undefined : '4 3'}
                  opacity={isDimmed ? 0.08 : isLit ? 0.95 : 0.48}
                />
              );
            })}
          </svg>
        )}

        <div className="viz-tmap-wing is-left" aria-label="基本盘与经营特征域">
          {model.leftDomains.map(renderDomainBranch)}
        </div>

        <div className="viz-tmap-hub-col">
          <div className="viz-tmap-hub" data-tmap-box="hub">
            <span className="viz-tmap-hub-kicker">企业记忆中枢</span>
            <strong className="viz-tmap-hub-name">{model.companyName}</strong>
            <span className="viz-tmap-hub-sector">{model.sector}</span>
            <div className="viz-tmap-hub-metrics">
              <span>
                <b>{model.activeCount}</b> 项记忆
              </span>
              <span>
                P0 <b>{model.coreCovered}/{model.coreTotal}</b>
              </span>
            </div>
            {(model.disputedCount > 0 || model.riskCount > 0 || model.dataIncomplete) && (
              <div className="viz-tmap-hub-alerts">
                {model.disputedCount > 0 && (
                  <span className="status-badge tone-disputed">争议 {model.disputedCount}</span>
                )}
                {model.riskCount > 0 && (
                  <span className="status-badge tone-risk">风险 {model.riskCount}</span>
                )}
                {model.dataIncomplete && (
                  <span className="status-badge tone-pending">数据不完整</span>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="viz-tmap-wing is-right" aria-label="事件、跟踪与审查域">
          {model.rightDomains.map(renderDomainBranch)}
        </div>
      </div>

      <VizHoverPopover id={tooltipId} data={popover} />
    </section>
  );
}
