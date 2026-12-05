import { Fragment, useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CompanyProfileView, MemoryRecordView } from '../../services/memory-client.js';
import {
  buildCompanyTopicRelationMap,
  buildCoreCausalChains,
  type CausalChainNode,
  type CoreCausalChain,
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

function chainToneBadgeClass(tone: CoreCausalChain['tone']): string {
  switch (tone) {
    case 'disputed':
      return 'tone-disputed';
    case 'risk':
      return 'tone-risk';
    case 'tracking':
      return 'tone-tracking';
    default:
      return 'tone-verified';
  }
}

function nodeStatusBadgeClass(tone: CausalChainNode['statusTone']): string {
  switch (tone) {
    case 'disputed':
      return 'tone-disputed';
    case 'risk':
      return 'tone-risk';
    case 'tracking':
      return 'tone-tracking';
    case 'pending':
      return 'tone-pending';
    case 'invalidated':
      return 'tone-invalidated';
    default:
      return 'tone-unverified';
  }
}

/**
 * Core Causal Storyline Relation View for Level 2 "主题关联图谱":
 * - Default mode ("传导主线"): Surfaces 2-3 concrete company-specific cross-topic causal storylines
 *   ("基本面与诱因 -> 关键事件与财务表现 -> 风险定性与后续跟踪") built strictly from real <= as_of
 *   related_memory_ids edges, showing concrete fact headlines & takeaways directly on each card.
 * - Optional secondary mode ("全量主题"): Compact single-line capsule overview of all 5 domains
 *   with on-demand hover relation arcs.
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
  const [viewMode, setViewMode] = useState<'chains' | 'overview'>('chains');
  const [hoveredChainNode, setHoveredChainNode] = useState<{
    chainId: string;
    memoryId: string;
  } | null>(null);

  // Secondary overview mode state
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const [boxes, setBoxes] = useState<Record<string, BoxRect>>({});
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [popover, setPopover] = useState<VizPopoverData | null>(null);
  const [describedId, setDescribedId] = useState<string | null>(null);
  const tooltipId = useId();

  const chainsModel = useMemo(
    () => buildCoreCausalChains({ profile, memories, asOf, maxChains: 3 }),
    [profile, memories, asOf],
  );

  const model = useMemo(
    () => buildCompanyTopicRelationMap({ profile, memories, asOf }),
    [profile, memories, asOf],
  );

  const effectiveMode: 'chains' | 'overview' =
    chainsModel.chains.length > 0 ? viewMode : 'overview';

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
    if (effectiveMode !== 'overview') return;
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
  }, [measure, effectiveMode, model]);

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

        <div className="viz-tmap-nodes is-pill-cloud">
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
                className={`viz-tmap-node is-capsule ${tone} ${isLit ? 'is-lit' : ''} ${isSelf ? 'is-self' : ''} ${isDimmed ? 'is-dimmed' : ''}`}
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
                {node.isDisputed && <i className="viz-dot tone-disputed" aria-hidden="true" />}
                {node.isActiveRisk && !node.isDisputed && (
                  <i className="viz-dot tone-risk" aria-hidden="true" />
                )}
                {node.isOpenTracking && !node.isDisputed && !node.isActiveRisk && (
                  <i className="viz-dot tone-tracking" aria-hidden="true" />
                )}
                <span className="viz-tmap-node-title">{node.topicLabel}</span>
                {node.relatedIds.length > 0 && (
                  <span className="viz-tmap-rel-count" title={`存在 ${node.relatedIds.length} 条跨主题关联`}>
                    联{node.relatedIds.length}
                  </span>
                )}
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
          <span className="viz-col-title">
            {effectiveMode === 'chains' ? '核心关联脉络' : '全量主题胶囊总览'}
          </span>
          <span className="viz-col-sub">
            {effectiveMode === 'chains'
              ? `基于真实 related_memory_ids 跨主题关联自动聚类 ${chainsModel.chains.length} 条跨阶段脉络（呈现关联结构，不自动断言因果方向）· 点击任意卡片查原文`
              : `共 ${model.totalNodes} 项主题记忆 · ${model.relationEdges.length} 条跨主题关联 · 悬浮胶囊高亮关联线并预览摘要`}
          </span>
        </div>

        <div className="viz-tmap-controls">
          {chainsModel.chains.length > 0 && (
            <div className="dossier-mode-switch is-compact" role="group" aria-label="图谱视角切换">
              <button
                type="button"
                className={`dossier-mode-btn ${effectiveMode === 'chains' ? 'is-active' : ''}`}
                aria-pressed={effectiveMode === 'chains'}
                onClick={() => {
                  clearHover();
                  setViewMode('chains');
                }}
              >
                关联脉络 ({chainsModel.chains.length})
              </button>
              <button
                type="button"
                className={`dossier-mode-btn ${effectiveMode === 'overview' ? 'is-active' : ''}`}
                aria-pressed={effectiveMode === 'overview'}
                onClick={() => {
                  setHoveredChainNode(null);
                  setViewMode('overview');
                }}
              >
                全量主题 ({model.totalNodes})
              </button>
            </div>
          )}
        </div>
      </div>

      {effectiveMode === 'chains' ? (
        <div className="viz-chain-stack">
          {chainsModel.chains.map((chain, chainIdx) => {
            const activeHover =
              hoveredChainNode && hoveredChainNode.chainId === chain.id
                ? hoveredChainNode.memoryId
                : null;
            const linkedIds = activeHover
              ? new Set<string>([
                  activeHover,
                  ...chain.edgePairs.flatMap(([u, v]) =>
                    u === activeHover ? [v] : v === activeHover ? [u] : [],
                  ),
                ])
              : null;

            return (
              <article
                key={chain.id}
                className={`viz-chain-card is-${chain.tone}`}
                aria-label={`关联脉络：${chain.title}`}
                onMouseLeave={() => setHoveredChainNode(null)}
              >
                <header className="viz-chain-card-head">
                  <div className="viz-chain-title-group">
                    <span className="viz-chain-index">0{chainIdx + 1}</span>
                    <span className={`status-badge ${chainToneBadgeClass(chain.tone)}`}>
                      {chain.toneLabel}
                    </span>
                    <h4 className="viz-chain-title">{chain.title}</h4>
                  </div>
                  <span className="viz-chain-meta">
                    {chain.nodeIds.length} 项关联记忆 ·{' '}
                    {chain.crossTopicEdgeCount === chain.edgePairs.length
                      ? `${chain.crossTopicEdgeCount} 条跨主题关联`
                      : `${chain.edgePairs.length} 条关联（含 ${chain.crossTopicEdgeCount} 条跨主题）`}
                  </span>
                </header>

                <div
                  className="viz-chain-flow"
                  data-stage-count={chain.stages.length}
                >
                  {chain.stages.map((stageGroup, stIdx) => (
                    <Fragment key={`${chain.id}-${stageGroup.stage}`}>
                      <div className={`viz-chain-stage is-${stageGroup.stage}`}>
                        <div className="viz-chain-stage-head">
                          <span className="viz-chain-stage-label">{stageGroup.label}</span>
                          <span className="viz-chain-stage-count">{stageGroup.nodes.length}</span>
                        </div>

                        <div className="viz-chain-stage-nodes">
                          {stageGroup.nodes.map((node) => {
                            const isSelf = activeHover === node.memoryId;
                            const isLinked = Boolean(linkedIds && linkedIds.has(node.memoryId));
                            const isDimmed = Boolean(linkedIds && !isLinked);
                            const nodeTone = node.isDisputed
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
                                className={`viz-chain-node ${nodeTone} ${node.isAnchor ? 'is-anchor' : ''} ${isSelf ? 'is-self' : ''} ${isLinked && !isSelf ? 'is-lit' : ''} ${isDimmed ? 'is-dimmed' : ''}`}
                                aria-label={`图谱节点：${node.topicLabel} v${node.version} · ${node.title}`}
                                onMouseEnter={() =>
                                  setHoveredChainNode({ chainId: chain.id, memoryId: node.memoryId })
                                }
                                onFocus={() =>
                                  setHoveredChainNode({ chainId: chain.id, memoryId: node.memoryId })
                                }
                                onBlur={() => setHoveredChainNode(null)}
                                onClick={() => onOpenMemory(node.record, 0)}
                              >
                                <div className="viz-chain-node-top">
                                  <span className="viz-chain-node-topic">{node.topicLabel}</span>
                                  {node.statusLabel && (
                                    <span
                                      className={`status-badge viz-chain-node-status ${nodeStatusBadgeClass(node.statusTone)}`}
                                    >
                                      {node.statusLabel}
                                    </span>
                                  )}
                                </div>
                                <strong className="viz-chain-node-title">{node.title}</strong>
                                {node.impression !== node.title && (
                                  <p className="viz-chain-node-copy">{node.impression}</p>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {stIdx < chain.stages.length - 1 &&
                        ((chain.adjacentStageEdgeCounts[stIdx] ?? 0) > 0 ? (
                          <div
                            className="viz-chain-arrow"
                            aria-hidden="true"
                            title={`相邻阶段存在 ${chain.adjacentStageEdgeCounts[stIdx]} 条真实关联`}
                          >
                            <span className="viz-chain-link-chip">关联</span>
                          </div>
                        ) : (
                          <div className="viz-chain-stage-gap" aria-hidden="true" />
                        ))}
                    </Fragment>
                  ))}
                </div>
              </article>
            );
          })}

          {chainsModel.unlinkedCount > 0 && (
            <div className="viz-chain-footer">
              <span>
                {chainsModel.otherConnectedCount > 0 && chainsModel.isolatedMemoriesCount > 0
                  ? `另有 ${chainsModel.otherConnectedCount} 项关联记忆与 ${chainsModel.isolatedMemoriesCount} 项无关联边的独立记录未纳入上述核心脉络`
                  : chainsModel.otherConnectedCount > 0
                    ? `另有 ${chainsModel.otherConnectedCount} 项关联记忆未纳入上述核心脉络`
                    : `另有 ${chainsModel.isolatedMemoriesCount} 项无关联边的独立记录未纳入上述核心脉络`}
              </span>
              <button
                type="button"
                className="link-button"
                onClick={() => setViewMode('overview')}
              >
                查看全量主题 ({model.totalNodes})
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="viz-tmap-stage" ref={stageRef}>
          {stageSize.width > 0 && stageSize.height > 0 && (
            <svg
              className="viz-tmap-svg"
              width={stageSize.width}
              height={stageSize.height}
              viewBox={`0 0 ${stageSize.width} ${stageSize.height}`}
              aria-hidden="true"
            >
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
                      opacity={highlight ? 0.2 : 0.6}
                    />
                  );
                })}

              {highlight &&
                model.relationEdges.map((edge, idx) => {
                  if (!highlight.edges.has(edge.id)) return null;
                  const a = boxes[`node:${edge.fromId}`];
                  const b = boxes[`node:${edge.toId}`];
                  if (!a || !b) return null;

                  const aOnLeft = hubBox ? a.centerX < hubBox.centerX : a.centerX < stageSize.width / 2;
                  const bOnLeft = hubBox ? b.centerX < hubBox.centerX : b.centerX < stageSize.width / 2;

                  let d: string;
                  if (aOnLeft !== bOnLeft) {
                    const leftNode = aOnLeft ? a : b;
                    const rightNode = aOnLeft ? b : a;
                    const x1 = leftNode.right;
                    const y1 = leftNode.centerY;
                    const x2 = rightNode.left;
                    const y2 = rightNode.centerY;
                    const midX = (x1 + x2) / 2;
                    const verticalBend = (idx % 2 === 0 ? -1 : 1) * 16;
                    d = `M ${x1} ${y1} C ${midX} ${y1 + verticalBend}, ${midX} ${y2 + verticalBend}, ${x2} ${y2}`;
                  } else {
                    const x = aOnLeft ? Math.min(a.left, b.left) : Math.max(a.right, b.right);
                    const bow = (aOnLeft ? -1 : 1) * (20 + (idx % 3) * 8);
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
                      strokeWidth={2}
                      opacity={0.92}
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
      )}

      <VizHoverPopover id={tooltipId} data={popover} />
    </section>
  );
}
