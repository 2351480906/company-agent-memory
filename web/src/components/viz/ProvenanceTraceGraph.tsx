import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type {
  CompanyProfileView,
  CompanySynthesisView,
  MemoryRecordView,
  SourceDocumentView,
} from '../../services/memory-client.js';
import {
  buildProvenanceTraceGraph,
  type TraceGraphScope,
} from '../../services/viz-metrics.js';
import { SourceKindTag } from '../SourceProvenanceView.js';
import { ExternalLinkIcon, SynthesisIcon } from '../Icons.js';
import { VizHoverPopover, type VizPopoverData } from './VizHoverPopover.js';

interface NodeAnchorBox {
  left: number;
  right: number;
  centerY: number;
}

type TraceFocusNode =
  | { kind: 'source'; id: string }
  | { kind: 'memory'; id: string }
  | { kind: 'synthesis'; id: string };

/**
 * Deterministic 3-column minimalist layered provenance trace graph for Level 2 "溯源脉络" tab:
 *   Column 1: Raw Sources (1-line pills, <= as_of)
 *   Column 2: Formal Long-Term Memories (1-line pills + right-gutter related_memory_ids arcs)
 *   Column 3: 6th-Category Company Synthesis Dimensions (1-line dashed pills; non-memory boundary)
 *
 * Full summaries & impressions appear on hover via VizHoverPopover so the graph stays airy & graphic.
 */
export function ProvenanceTraceGraph({
  profile,
  synthesis,
  synthesisPending = false,
  sources,
  asOf,
  onOpenMemory,
  onOpenAnchor,
  onGenerateSynthesis,
}: {
  profile: CompanyProfileView;
  synthesis: CompanySynthesisView | null;
  synthesisPending?: boolean;
  sources: readonly SourceDocumentView[];
  asOf: string | null;
  onOpenMemory: (record: MemoryRecordView, versionIndex?: number) => void;
  onOpenAnchor: (sourceId: string, anchor: string) => void;
  onGenerateSynthesis?: (() => void) | undefined;
}) {
  const [scope, setScope] = useState<TraceGraphScope>('focus');
  const [includeInvalidated, setIncludeInvalidated] = useState(false);
  const [hoveredNode, setHoveredNode] = useState<TraceFocusNode | null>(null);
  const [pinnedNode, setPinnedNode] = useState<TraceFocusNode | null>(null);
  const [popover, setPopover] = useState<VizPopoverData | null>(null);

  const stageRef = useRef<HTMLDivElement>(null);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const [nodeBoxes, setNodeBoxes] = useState<Record<string, NodeAnchorBox>>({});

  useEffect(() => {
    setScope('focus');
    setIncludeInvalidated(false);
    setHoveredNode(null);
    setPinnedNode(null);
    setPopover(null);
  }, [profile.company.company_id, asOf]);

  const model = useMemo(
    () =>
      buildProvenanceTraceGraph({
        profile,
        synthesis,
        sources,
        asOf,
        scope,
        includeInvalidated,
      }),
    [profile, synthesis, sources, asOf, scope, includeInvalidated],
  );

  const measureBoxes = useCallback(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const stageRect = stage.getBoundingClientRect();
    if (stageRect.width <= 0 || stageRect.height <= 0) {
      setStageSize({ width: 0, height: 0 });
      setNodeBoxes({});
      return;
    }
    const nextBoxes: Record<string, NodeAnchorBox> = {};
    const els = stage.querySelectorAll<HTMLElement>('[data-trace-node]');
    els.forEach((el) => {
      const key = el.dataset.traceNode;
      if (!key) return;
      const rect = el.getBoundingClientRect();
      nextBoxes[key] = {
        left: rect.left - stageRect.left,
        right: rect.right - stageRect.left,
        centerY: rect.top - stageRect.top + rect.height / 2,
      };
    });
    setStageSize({ width: Math.round(stageRect.width), height: Math.round(stageRect.height) });
    setNodeBoxes(nextBoxes);
  }, []);

  useLayoutEffect(() => {
    measureBoxes();
    const stage = stageRef.current;
    if (!stage) return;

    const handleResize = () => measureBoxes();
    window.addEventListener('resize', handleResize);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => measureBoxes());
      observer.observe(stage);
    }

    return () => {
      window.removeEventListener('resize', handleResize);
      observer?.disconnect();
    };
  }, [measureBoxes, model]);

  const activeFocus = hoveredNode ?? pinnedNode;
  const highlight = useMemo(() => {
    if (!activeFocus) return null;
    const srcSet = new Set<string>();
    const memSet = new Set<string>();
    const dimSet = new Set<string>();
    const srcEdgeSet = new Set<string>();
    const relEdgeSet = new Set<string>();
    const synEdgeSet = new Set<string>();

    if (activeFocus.kind === 'source') {
      srcSet.add(activeFocus.id);
      for (const edge of model.sourceEdges) {
        if (edge.sourceId === activeFocus.id) {
          srcEdgeSet.add(edge.id);
          memSet.add(edge.memoryId);
        }
      }
      for (const edge of model.synthesisEdges) {
        if (memSet.has(edge.memoryId)) {
          synEdgeSet.add(edge.id);
          dimSet.add(edge.dimensionKey);
        }
      }
    } else if (activeFocus.kind === 'memory') {
      memSet.add(activeFocus.id);
      for (const edge of model.sourceEdges) {
        if (edge.memoryId === activeFocus.id) {
          srcEdgeSet.add(edge.id);
          srcSet.add(edge.sourceId);
        }
      }
      for (const edge of model.relationEdges) {
        if (edge.fromMemoryId === activeFocus.id || edge.toMemoryId === activeFocus.id) {
          relEdgeSet.add(edge.id);
          memSet.add(edge.fromMemoryId);
          memSet.add(edge.toMemoryId);
        }
      }
      for (const edge of model.synthesisEdges) {
        if (edge.memoryId === activeFocus.id) {
          synEdgeSet.add(edge.id);
          dimSet.add(edge.dimensionKey);
        }
      }
    } else if (activeFocus.kind === 'synthesis') {
      dimSet.add(activeFocus.id);
      for (const edge of model.synthesisEdges) {
        if (edge.dimensionKey === activeFocus.id) {
          synEdgeSet.add(edge.id);
          memSet.add(edge.memoryId);
        }
      }
      for (const edge of model.sourceEdges) {
        if (memSet.has(edge.memoryId)) {
          srcEdgeSet.add(edge.id);
          srcSet.add(edge.sourceId);
        }
      }
      for (const edge of model.relationEdges) {
        if (memSet.has(edge.fromMemoryId) && memSet.has(edge.toMemoryId)) {
          relEdgeSet.add(edge.id);
        }
      }
    }

    return { srcSet, memSet, dimSet, srcEdgeSet, relEdgeSet, synEdgeSet };
  }, [activeFocus, model]);

  const showPopover = (el: HTMLElement, payload: Omit<VizPopoverData, 'anchorRect'>) => {
    const rect = el.getBoundingClientRect();
    setPopover({
      anchorRect: {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
      },
      ...payload,
    });
  };

  const hasAnyMemories = model.activeMemories.length > 0 || model.invalidatedMemories.length > 0;

  if (!hasAnyMemories) {
    return (
      <section className="panel-card empty-state" aria-label="溯源脉络空态">
        <b>当前时点下暂无可绘制的记忆溯源脉络</b>
        <p className="muted-copy">待沉淀正式企业记忆与来源依据后，此处将自动呈现完整溯源链路。</p>
      </section>
    );
  }

  return (
    <div
      className="viz-trace-wrap"
      aria-label="记忆溯源脉络视图"
      onMouseLeave={() => {
        setHoveredNode(null);
        setPopover(null);
      }}
    >
      <div className="panel-card viz-trace-toolbar">
        <div className="viz-trace-controls">
          <div className="pill-filter-row" role="group" aria-label="溯源脉络显示范围">
            <button
              type="button"
              className={`pill-btn ${model.effectiveScope === 'focus' ? 'active' : ''}`}
              aria-pressed={model.effectiveScope === 'focus'}
              disabled={model.focusMemoryCount === 0}
              onClick={() => {
                setScope('focus');
                setPinnedNode(null);
              }}
            >
              核心关联与异常链 ({model.focusMemoryCount})
            </button>
            <button
              type="button"
              className={`pill-btn ${model.effectiveScope === 'all' ? 'active' : ''}`}
              aria-pressed={model.effectiveScope === 'all'}
              onClick={() => {
                setScope('all');
                setPinnedNode(null);
              }}
            >
              全部有效记忆 ({model.totalActiveMemoryCount})
            </button>
          </div>

          {model.availableInvalidatedCount > 0 && (
            <label className="viz-trace-toggle">
              <input
                type="checkbox"
                checked={includeInvalidated}
                onChange={(e) => {
                  setIncludeInvalidated(e.target.checked);
                  setPinnedNode(null);
                }}
              />
              <span>含已失效归档 ({model.availableInvalidatedCount})</span>
            </label>
          )}
        </div>

        <div className="viz-trace-meta-row">
          <div className="viz-trace-legend">
            <span className="viz-legend-pair">
              <i className="viz-line-swatch is-source" aria-hidden="true" />
              来源引用 ({model.sourceEdges.length})
            </span>
            <span className="viz-legend-pair">
              <i className="viz-line-swatch is-relation" aria-hidden="true" />
              记忆关联 ({model.relationEdges.length})
            </span>
            <span className="viz-legend-pair">
              <i className="viz-line-swatch is-synth" aria-hidden="true" />
              综合观察引用 ({model.synthesisEdges.length})
            </span>
          </div>

          {pinnedNode ? (
            <button
              type="button"
              className="link-button"
              onClick={() => setPinnedNode(null)}
            >
              解除链路锁定
            </button>
          ) : (
            <span className="viz-col-sub">悬浮查看详情并聚焦单链，点击直达</span>
          )}
        </div>

        {model.fallbackToAllReason && (
          <div className="viz-trace-note" role="note">
            当前时点下暂无异常或跨记忆关联边，已自动展示全部有效记忆脉络。
          </div>
        )}
      </div>

      <div className="panel-card viz-trace-canvas">
        <div className="viz-trace-stage" ref={stageRef}>
          {stageSize.width > 0 && stageSize.height > 0 && (
            <svg
              className="viz-trace-svg"
              width={stageSize.width}
              height={stageSize.height}
              viewBox={`0 0 ${stageSize.width} ${stageSize.height}`}
              aria-hidden="true"
            >
              {/* 1. Source -> Memory edges */}
              {model.sourceEdges.map((edge) => {
                const from = nodeBoxes[`src:${edge.sourceId}`];
                const to = nodeBoxes[`mem:${edge.memoryId}`];
                if (!from || !to) return null;
                const x1 = from.right;
                const y1 = from.centerY;
                const x2 = to.left;
                const y2 = to.centerY;
                const dx = Math.max(24, (x2 - x1) * 0.48);
                const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
                const isLit = highlight ? highlight.srcEdgeSet.has(edge.id) : false;
                const isDim = highlight !== null && !isLit;
                const stroke = edge.isInvalidated
                  ? 'var(--st-invalid-fg)'
                  : edge.isDisputed
                    ? 'var(--st-disputed-fg)'
                    : 'var(--accent-slate)';

                return (
                  <path
                    key={edge.id}
                    d={d}
                    fill="none"
                    stroke={stroke}
                    strokeWidth={isLit ? 2 : 1.25}
                    strokeDasharray={edge.isInvalidated ? '4 3' : undefined}
                    opacity={isDim ? 0.12 : isLit ? 0.95 : 0.34}
                  />
                );
              })}

              {/* 2. Memory <-> Memory related_memory_ids arcs in right gutter of middle column */}
              {model.relationEdges.map((edge, idx) => {
                const from = nodeBoxes[`mem:${edge.fromMemoryId}`];
                const to = nodeBoxes[`mem:${edge.toMemoryId}`];
                if (!from || !to) return null;
                const x = Math.max(from.right, to.right);
                const y1 = from.centerY;
                const y2 = to.centerY;
                const span = Math.abs(y2 - y1);
                const bow = 14 + Math.min(20, (idx % 3) * 6 + span * 0.03);
                const d = `M ${x} ${y1} C ${x + bow} ${y1}, ${x + bow} ${y2}, ${x} ${y2}`;
                const isLit = highlight ? highlight.relEdgeSet.has(edge.id) : false;
                const isDim = highlight !== null && !isLit;
                const stroke = edge.isAttention ? 'var(--accent-ink)' : 'var(--accent-slate)';

                return (
                  <g key={edge.id} opacity={isDim ? 0.1 : isLit ? 1 : 0.48}>
                    <path
                      d={d}
                      fill="none"
                      stroke={stroke}
                      strokeWidth={isLit ? 2.1 : 1.35}
                      strokeDasharray={isLit ? undefined : '3 2'}
                    />
                    <circle cx={x} cy={y1} r={isLit ? 2.8 : 2} fill={stroke} />
                    <circle cx={x} cy={y2} r={isLit ? 2.8 : 2} fill={stroke} />
                  </g>
                );
              })}

              {/* 3. Active Memory -> 6th-Category Synthesis edges */}
              {model.synthesisEdges.map((edge) => {
                const from = nodeBoxes[`mem:${edge.memoryId}`];
                const to = nodeBoxes[`syn:${edge.dimensionKey}`];
                if (!from || !to) return null;
                const x1 = from.right;
                const y1 = from.centerY;
                const x2 = to.left;
                const y2 = to.centerY;
                const dx = Math.max(28, (x2 - x1) * 0.46);
                const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
                const isLit = highlight ? highlight.synEdgeSet.has(edge.id) : false;
                const isDim = highlight !== null && !isLit;
                const stroke = edge.isCaution ? 'var(--st-disputed-fg)' : 'var(--synth-accent)';

                return (
                  <path
                    key={edge.id}
                    d={d}
                    fill="none"
                    stroke={stroke}
                    strokeWidth={isLit ? 2 : 1.2}
                    strokeDasharray="4 3"
                    opacity={isDim ? 0.1 : isLit ? 0.92 : 0.34}
                  />
                );
              })}
            </svg>
          )}

          {/* COLUMN 1: 1-LINE RAW PROVENANCE SOURCES */}
          <div className="viz-trace-col" aria-label="溯源列：原始出处">
            <div className="viz-trace-col-head">
              <b>原始出处</b>
              <span>{model.sources.length} 份</span>
            </div>
            <div className="viz-trace-col-list is-compact">
              {model.sources.length > 0 ? (
                model.sources.map((src) => {
                  const isLit = highlight ? highlight.srcSet.has(src.id) : false;
                  const isDim = highlight !== null && !isLit;
                  return (
                    <button
                      type="button"
                      key={src.id}
                      data-trace-node={`src:${src.id}`}
                      className={`viz-trace-node is-source is-slim ${isLit ? 'is-highlighted' : ''} ${isDim ? 'is-dimmed' : ''}`}
                      onMouseEnter={(e) => {
                        setHoveredNode({ kind: 'source', id: src.id });
                        showPopover(e.currentTarget, {
                          kicker: `${src.sourceKind === 'context' ? '对话 / 人工底稿' : '文档资料'} · ${src.kindLabel}`,
                          title: `${src.syntheticNote ? '【虚构】' : ''}${src.title}`,
                          summary: `当前共支撑 ${src.refCount} 处原文引用锚点（${src.anchors.join('、')}）。`,
                          hint: '点击跳转原始出处定位原文',
                        });
                      }}
                      onMouseLeave={() => {
                        setHoveredNode(null);
                        setPopover(null);
                      }}
                      onFocus={(e) => {
                        setHoveredNode({ kind: 'source', id: src.id });
                        showPopover(e.currentTarget, {
                          kicker: src.kindLabel,
                          title: src.title,
                          summary: `引用 ${src.refCount} 处锚点`,
                        });
                      }}
                      onBlur={() => {
                        setHoveredNode(null);
                        setPopover(null);
                      }}
                      onClick={() => {
                        const firstAnchor = src.anchors[0];
                        if (firstAnchor) onOpenAnchor(src.id, firstAnchor);
                      }}
                    >
                      <SourceKindTag kind={src.sourceKind} compact />
                      <span className="viz-trace-slim-text">{src.title}</span>
                      <span className="viz-trace-slim-meta">{src.refCount}</span>
                      <span className="viz-trace-node-end" aria-hidden="true">
                        <ExternalLinkIcon size={11} />
                      </span>
                    </button>
                  );
                })
              ) : (
                <div className="viz-trace-col-empty">无可用出处</div>
              )}
            </div>
          </div>

          {/* COLUMN 2: 1-LINE FORMAL LONG-TERM MEMORIES */}
          <div className="viz-trace-col" aria-label="溯源列：正式长期记忆">
            <div className="viz-trace-col-head">
              <b>正式长期记忆</b>
              <span>{model.activeMemories.length} 条</span>
            </div>
            <div className="viz-trace-col-list is-compact">
              {model.activeMemories.map((mem) => {
                const isLit = highlight ? highlight.memSet.has(mem.memoryId) : false;
                const isDim = highlight !== null && !isLit;
                const stateClass =
                  mem.verificationStatus === 'disputed'
                    ? 'tone-node-disputed'
                    : mem.isActiveRisk
                      ? 'tone-node-risk'
                      : '';

                return (
                  <button
                    type="button"
                    key={mem.memoryId}
                    data-trace-node={`mem:${mem.memoryId}`}
                    className={`viz-trace-node is-memory is-slim ${stateClass} ${isLit ? 'is-highlighted' : ''} ${isDim ? 'is-dimmed' : ''}`}
                    onMouseEnter={(e) => {
                      setHoveredNode({ kind: 'memory', id: mem.memoryId });
                      showPopover(e.currentTarget, {
                        kicker: `${mem.categoryShortLabel} · v${mem.version}`,
                        title: mem.topicLabel,
                        badges: [
                          ...(mem.verificationStatus === 'disputed'
                            ? [{ label: '存在争议', tone: 'disputed' as const }]
                            : []),
                          ...(mem.isActiveRisk
                            ? [{ label: '活跃风险', tone: 'risk' as const }]
                            : []),
                          ...(mem.isOpenTracking
                            ? [{ label: '跟踪中', tone: 'tracking' as const }]
                            : []),
                        ],
                        summary: mem.impression,
                        hint:
                          mem.relatedCount > 0
                            ? `关联 ${mem.relatedCount} 条记忆 · 点击查看完整详情`
                            : '点击打开记忆详情抽屉',
                      });
                    }}
                    onMouseLeave={() => {
                      setHoveredNode(null);
                      setPopover(null);
                    }}
                    onFocus={(e) => {
                      setHoveredNode({ kind: 'memory', id: mem.memoryId });
                      showPopover(e.currentTarget, {
                        kicker: `${mem.categoryShortLabel} · v${mem.version}`,
                        title: mem.topicLabel,
                        summary: mem.impression,
                      });
                    }}
                    onBlur={() => {
                      setHoveredNode(null);
                      setPopover(null);
                    }}
                    onClick={() => onOpenMemory(mem.record, 0)}
                  >
                    <span className="viz-trace-topic">{mem.topicLabel}</span>
                    <span className="viz-trace-badges">
                      {mem.verificationStatus === 'disputed' && (
                        <span className="status-badge tone-disputed">争议</span>
                      )}
                      {mem.isActiveRisk && <span className="status-badge tone-risk">风险</span>}
                      {mem.isOpenTracking && !mem.isActiveRisk && (
                        <span className="status-badge tone-tracking">跟踪</span>
                      )}
                      <span className="viz-trace-ver">v{mem.version}</span>
                    </span>
                  </button>
                );
              })}

              {model.invalidatedMemories.length > 0 && (
                <div className="viz-trace-invalid-group" aria-label="已失效归档记忆">
                  <div className="viz-trace-invalid-head">已失效归档（不参与综合观察）</div>
                  {model.invalidatedMemories.map((mem) => {
                    const isLit = highlight ? highlight.memSet.has(mem.memoryId) : false;
                    const isDim = highlight !== null && !isLit;
                    return (
                      <button
                        type="button"
                        key={mem.memoryId}
                        data-trace-node={`mem:${mem.memoryId}`}
                        className={`viz-trace-node is-memory is-slim is-invalidated ${isLit ? 'is-highlighted' : ''} ${isDim ? 'is-dimmed' : ''}`}
                        onMouseEnter={(e) => {
                          setHoveredNode({ kind: 'memory', id: mem.memoryId });
                          showPopover(e.currentTarget, {
                            kicker: `已失效归档 · v${mem.version}`,
                            title: mem.topicLabel,
                            badges: [{ label: '已失效', tone: 'invalidated' }],
                            summary: mem.impression,
                            hint: '点击查看澄清证伪详情',
                          });
                        }}
                        onMouseLeave={() => {
                          setHoveredNode(null);
                          setPopover(null);
                        }}
                        onClick={() => onOpenMemory(mem.record, 0)}
                      >
                        <span className="viz-trace-slim-text is-struck">
                          {mem.topicLabel} · {mem.impression}
                        </span>
                        <span className="viz-trace-badges">
                          <span className="status-badge tone-invalidated">已失效</span>
                          <span className="viz-trace-ver">v{mem.version}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* COLUMN 3: 1-LINE 6TH-CATEGORY COMPANY SYNTHESIS */}
          <div className="viz-trace-col" aria-label="溯源列：第六类综合观察">
            <div className="viz-trace-col-head">
              <b className="inline-icon-label">
                <SynthesisIcon size={12} />
                <span>综合观察</span>
              </b>
              <span>按需派生</span>
            </div>
            <div className="viz-trace-col-list is-compact">
              {synthesis && model.synthesisNodes.length > 0 ? (
                model.synthesisNodes.map((dim) => {
                  const isPinned = pinnedNode?.kind === 'synthesis' && pinnedNode.id === dim.key;
                  const isLit = highlight ? highlight.dimSet.has(dim.key) : false;
                  const isDim = highlight !== null && !isLit;
                  return (
                    <button
                      type="button"
                      key={dim.key}
                      data-trace-node={`syn:${dim.key}`}
                      className={`viz-trace-node is-synthesis is-slim ${isPinned ? 'is-pinned' : ''} ${isLit ? 'is-highlighted' : ''} ${isDim ? 'is-dimmed' : ''}`}
                      aria-pressed={isPinned}
                      onMouseEnter={(e) => {
                        setHoveredNode({ kind: 'synthesis', id: dim.key });
                        showPopover(e.currentTarget, {
                          kicker: '第六类综合观察 · 非正式记忆',
                          title: dim.title,
                          badges: [{ label: `引用 ${dim.citedMemoryIds.length} 条`, tone: 'synth' }],
                          summary: dim.summary,
                          hint: isPinned ? '点击解除锁定' : '点击锁定高亮该维度全部依据链',
                        });
                      }}
                      onMouseLeave={() => {
                        setHoveredNode(null);
                        setPopover(null);
                      }}
                      onClick={() =>
                        setPinnedNode((prev) =>
                          prev?.kind === 'synthesis' && prev.id === dim.key
                            ? null
                            : { kind: 'synthesis', id: dim.key },
                        )
                      }
                    >
                      <span className="viz-trace-synth-title">{dim.title}</span>
                      <span className="viz-trace-slim-meta">{dim.citedMemoryIds.length} 条</span>
                    </button>
                  );
                })
              ) : (
                <div className="viz-trace-synth-empty">
                  <b>综合观察尚未按需生成</b>
                  <p>按需派生的汇总分析，不自动写入正式记忆库。</p>
                  {onGenerateSynthesis && (
                    <button
                      type="button"
                      className="outline-button"
                      disabled={synthesisPending}
                      onClick={onGenerateSynthesis}
                    >
                      {synthesisPending ? '生成中…' : '按需生成综合观察'}
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <VizHoverPopover data={popover} />
    </div>
  );
}
