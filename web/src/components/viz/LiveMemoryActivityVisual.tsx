import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AutoMemoryCaptureView, LiveRecalledItemView, TurnPipelineStage } from '../../services/chat-types.js';
import type {
  CompanyProfileView,
  MemoryRecordView,
  SourceDocumentView,
} from '../../services/memory-client.js';
import {
  CATEGORY_MAP,
  EVENT_ACTION_LABELS,
  EVENT_SUBTYPE_LABELS,
  TOPIC_MAP,
  type EventAction,
  type MemoryCategory,
} from '../../services/taxonomy.js';
import {
  buildLiveMemoryMapModel,
  resolveRelatedMemoryRecords,
  type LiveFlowEdge,
} from '../../services/viz-metrics.js';
import { VizHoverPopover, type VizPopoverData } from './VizHoverPopover.js';

interface BoxCoord {
  left: number;
  right: number;
  centerY: number;
}

type RouterBranchKey = EventAction | 'SKIP';

const ROUTER_BRANCHES: readonly {
  key: RouterBranchKey;
  label: string;
  y: number;
}[] = [
  { key: 'ADD', label: '新增', y: 12 },
  { key: 'UPDATE', label: '更新', y: 40 },
  { key: 'FLAG_DISPUTE', label: '标争议', y: 68 },
  { key: 'INVALIDATE', label: '标失效', y: 96 },
  { key: 'SKIP', label: '跳过', y: 124 },
];

function edgeStroke(tone: LiveFlowEdge['tone']): string {
  switch (tone) {
    case 'updated':
      return 'var(--capture-fg)';
    case 'risk':
      return 'var(--st-risk-fg)';
    case 'disputed':
      return 'var(--st-disputed-fg)';
    case 'recalled':
      return 'var(--accent-ink)';
    default:
      return 'var(--accent-slate)';
  }
}

function actionColor(action: RouterBranchKey): {
  stroke: string;
  fill: string;
  text: string;
} {
  switch (action) {
    case 'ADD':
    case 'UPDATE':
      return {
        stroke: 'var(--capture-fg)',
        fill: 'var(--capture-bg)',
        text: 'var(--capture-fg)',
      };
    case 'FLAG_DISPUTE':
      return {
        stroke: 'var(--st-disputed-fg)',
        fill: 'var(--st-disputed-bg)',
        text: 'var(--st-disputed-fg)',
      };
    case 'INVALIDATE':
      return {
        stroke: 'var(--st-invalid-fg)',
        fill: 'var(--st-invalid-bg)',
        text: 'var(--st-invalid-fg)',
      };
    case 'SKIP':
      return {
        stroke: 'var(--accent-slate)',
        fill: 'var(--accent-slate-soft)',
        text: 'var(--accent-ink)',
      };
  }
}

function clampShort(text: string, maxChars: number): string {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 1)}…`;
}

function shortSourceKindBadge(sourceKind: 'document' | 'context', kindLabel: string): string {
  if (sourceKind === 'context') return '底稿';
  const clean = kindLabel.replace(/[（(][^）)]*[）)]/g, '').trim();
  if (/半年报/.test(clean)) return '半年报';
  if (/年报/.test(clean)) return '年报';
  if (/招股/.test(clean)) return '招股书';
  if (/审计/.test(clean)) return '审计';
  if (/处罚/.test(clean)) return '处罚';
  if (/摘牌|退市/.test(clean)) return '摘牌';
  if (/问询/.test(clean)) return '问询';
  if (/重组|并购/.test(clean)) return '重组';
  if (/核查|保荐/.test(clean)) return '核查';
  if (/公告/.test(clean)) return '公告';
  return clampShort(clean || '文档', 4);
}

function buildVersionNodes(fromVer: number | null, toVer: number): number[] {
  if (toVer <= 1) return [1];
  if (toVer === 2) return [1, 2];
  if (fromVer && toVer >= 3) {
    const start = Math.max(1, toVer - 2);
    const out: number[] = [];
    for (let v = start; v <= toVer; v += 1) out.push(v);
    return out;
  }
  return [toVer - 1, toVer];
}

/**
 * Dual-Track Minimalist Live Memory Visual for Right Memory Panel "动态" tab:
 *   Track 1 [读] 记忆召回: 1-line minimalist nodes (依据出处 -> 召回记忆 -> 牵连关联) + hover popover
 *   Track 2 [写] 提取与更新: Converging SVG mechanism diagram:
 *     (提取候选 + 既有版本) -> 5-Action Router (新增/更新/标争议/标失效/跳过) -> Immutable Version Growth
 *
 * Strictly hides approval/pending noise on the main canvas (extract -> persist cleanly).
 */
const EMPTY_RECALLED_ITEMS: readonly LiveRecalledItemView[] = [];

export function LiveMemoryActivityVisual({
  profile,
  sources,
  recalledMemoryIds,
  updatedMemoryIds,
  recalledItems = EMPTY_RECALLED_ITEMS,
  hasActiveTurn = false,
  captures = [],
  turnStage,
  asOf,
  onOpenMemory,
  onOpenCompanyMemory,
  onOpenEvent,
  onOpenAnchor,
  onSelectCategory,
}: {
  profile: CompanyProfileView;
  sources: readonly SourceDocumentView[];
  recalledMemoryIds: readonly string[];
  updatedMemoryIds: readonly string[];
  recalledItems?: readonly LiveRecalledItemView[];
  hasActiveTurn?: boolean;
  captures?: readonly AutoMemoryCaptureView[];
  turnStage?: TurnPipelineStage | undefined;
  asOf: string | null;
  onOpenMemory: (record: MemoryRecordView, versionIndex?: number) => void;
  onOpenCompanyMemory?: (companyId: string, memoryId: string) => void;
  onOpenEvent?: (eventId: string) => void;
  onOpenAnchor?: (sourceId: string, anchor: string) => void;
  onSelectCategory?: (category: MemoryCategory) => void;
}) {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [popover, setPopover] = useState<VizPopoverData | null>(null);
  const [describedKey, setDescribedKey] = useState<string | null>(null);
  const tooltipId = useId();
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const [boxes, setBoxes] = useState<Record<string, BoxCoord>>({});

  const model = useMemo(
    () =>
      buildLiveMemoryMapModel({
        profile,
        sources,
        recalledMemoryIds,
        updatedMemoryIds,
        hasActiveTurn,
        recalledVersions: Object.fromEntries(recalledItems.map(item => [item.memory_id, item.version])),
        asOf,
      }),
    [profile, sources, recalledMemoryIds, updatedMemoryIds, recalledItems, hasActiveTurn, asOf],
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
    const next: Record<string, BoxCoord> = {};
    stage.querySelectorAll<HTMLElement>('[data-live-node]').forEach((el) => {
      const key = el.dataset.liveNode;
      if (!key) return;
      const rect = el.getBoundingClientRect();
      next[key] = {
        left: rect.left - stageRect.left,
        right: rect.right - stageRect.left,
        centerY: rect.top - stageRect.top + rect.height / 2,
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
    if (!hoveredKey) return null;
    const nodes = new Set<string>([hoveredKey]);
    const edges = new Set<string>();
    const allEdges = [...model.sourceEdges, ...model.relationEdges];

    for (const edge of allEdges) {
      if (edge.fromKey === hoveredKey || edge.toKey === hoveredKey) {
        edges.add(edge.id);
        nodes.add(edge.fromKey);
        nodes.add(edge.toKey);
      }
    }
    if (hoveredKey.startsWith('src:')) {
      for (const edge of model.relationEdges) {
        if (nodes.has(edge.fromKey)) {
          edges.add(edge.id);
          nodes.add(edge.toKey);
        }
      }
    } else if (hoveredKey.startsWith('rel:')) {
      for (const edge of model.sourceEdges) {
        if (nodes.has(edge.toKey)) {
          edges.add(edge.id);
          nodes.add(edge.fromKey);
        }
      }
    }
    return { nodes, edges };
  }, [hoveredKey, model.sourceEdges, model.relationEdges]);

  const memoryLookup = useMemo(() => {
    const map = new Map<string, MemoryRecordView>();
    for (const rec of profile.library_memories) map.set(rec.memory_id, rec);
    for (const rec of profile.memories) map.set(rec.memory_id, rec);
    return map;
  }, [profile.library_memories, profile.memories]);

  const clearPopover = () => {
    setHoveredKey(null);
    setPopover(null);
    setDescribedKey(null);
  };

  const openPopover = (
    el: Element,
    payload: Omit<VizPopoverData, 'anchorRect'>,
    targetKey?: string,
  ) => {
    const rect = el.getBoundingClientRect();
    setDescribedKey(targetKey ?? null);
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

  const hasWriteTrack = captures.length > 0 || turnStage === 'updating';

  if (model.totalActiveCount === 0 && !hasWriteTrack) {
    return (
      <section className="panel-card viz-live-map-card" aria-label="实时企业记忆脉络图">
        <div className="viz-col-head">
          <span className="viz-col-title">本轮读写脉络</span>
          <span className="viz-col-sub">暂无有效记忆</span>
        </div>
      </section>
    );
  }

  const allEdges = [...model.sourceEdges, ...model.relationEdges];

  return (
    <section
      className="panel-card viz-live-map-card"
      aria-label="实时企业记忆脉络图"
      onMouseLeave={clearPopover}
    >
      <div className="viz-col-head">
        <span className="viz-col-title">
          {hasWriteTrack ? '本轮读写脉络' : '本轮局部溯源'}
        </span>
        <span className="viz-col-sub">
          {!hasActiveTurn ? '企业重点记忆速览（悬浮看详情）' : model.recalledCount === 0 && captures.length === 0 ? '本轮无召回 · 无写入' : captures.length > 0
            ? `召回 ${model.recalledCount} · 写入 ${captures.length}（悬浮看详情）`
            : `召回 ${model.recalledCount} · 关联 ${model.relatedMemories.length}（悬浮看详情）`}
        </span>
      </div>

      {/* 5-Category Compact Strip */}
      <div className="viz-live-cat-strip" role="group" aria-label="五类记忆本轮命中热区">
        {model.categoryHits.map((cat) => {
          const isUpdated = cat.updatedCount > 0;
          const isRecalled = cat.recalledCount > 0;
          const fillPct = cat.coveredTopics > 0 ? Math.max(12, cat.coveragePct) : 0;
          const catKey = `cat:${cat.category}`;
          const showCatDetail = (el: HTMLElement) =>
            openPopover(
              el,
              {
                kicker: 'V1.3 记忆分类',
                title: cat.shortLabel,
                summary: `已覆盖 ${cat.coveredTopics}/${cat.totalTopics} 主题（当前有效 ${cat.activeCount} 条）。`,
                hint: '点击切换至「印象」筛选该分类',
              },
              catKey,
            );
          return (
            <button
              type="button"
              key={cat.category}
              aria-describedby={describedKey === catKey ? tooltipId : undefined}
              className={`viz-live-cat-cell ${isUpdated ? 'is-updated' : isRecalled ? 'is-recalled' : ''}`}
              onMouseEnter={(e) => showCatDetail(e.currentTarget)}
              onFocus={(e) => showCatDetail(e.currentTarget)}
              onMouseLeave={clearPopover}
              onBlur={clearPopover}
              onClick={() => onSelectCategory?.(cat.category)}
            >
              <div className="viz-live-cat-top">
                <span className="viz-live-cat-name">{cat.tinyLabel}</span>
                <span className="viz-live-cat-count">
                  {isUpdated
                    ? `改${cat.updatedCount}`
                    : isRecalled
                      ? `中${cat.recalledCount}`
                      : `${cat.coveredTopics}/${cat.totalTopics}`}
                </span>
              </div>
              <span className="viz-live-cat-track" aria-hidden="true">
                {fillPct > 0 && (
                  <span className="viz-live-cat-fill" style={{ width: `${fillPct}%` }} />
                )}
              </span>
            </button>
          );
        })}
      </div>

      {/* TRACK 1: READ — Ultra-Clean 1-Line Nodes + Hover Popover */}
      {model.focalMemories.length > 0 && (
        <div className="viz-live-flow-box" aria-label="读轨道：记忆召回与溯源">
          <div className="viz-track-banner is-read">
            <span className="viz-track-badge is-read">{hasActiveTurn ? '读' : '览'}</span>
            <b>{hasActiveTurn ? '记忆召回' : '企业核心关注'}</b>
            <small>{hasActiveTurn ? '出处 → 召回 → 关联' : '出处 → 关注 → 关联'}</small>
          </div>

          <div className="viz-live-flow-stage" ref={stageRef}>
            {stageSize.width > 0 && stageSize.height > 0 && (
              <svg
                className="viz-live-flow-svg"
                width={stageSize.width}
                height={stageSize.height}
                viewBox={`0 0 ${stageSize.width} ${stageSize.height}`}
                aria-hidden="true"
              >
                {allEdges.map((edge) => {
                  const from = boxes[edge.fromKey];
                  const to = boxes[edge.toKey];
                  if (!from || !to) return null;
                  const x1 = from.right;
                  const y1 = from.centerY;
                  const x2 = to.left;
                  const y2 = to.centerY;
                  const dx = Math.max(14, (x2 - x1) * 0.48);
                  const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
                  const isLit = highlight ? highlight.edges.has(edge.id) : false;
                  const isDim = highlight !== null && !isLit;
                  const stroke = edgeStroke(edge.tone);
                  return (
                    <g key={edge.id} opacity={isDim ? 0.14 : isLit ? 1 : 0.65}>
                      <path
                        d={d}
                        fill="none"
                        stroke={stroke}
                        strokeWidth={isLit ? 2 : 1.4}
                        strokeDasharray={edge.fromKey.startsWith('foc:') ? '3 2' : undefined}
                      />
                      <circle cx={x2} cy={y2} r={2.2} fill={stroke} />
                    </g>
                  );
                })}
              </svg>
            )}

            {/* Col 1: 1-Line Source Pills */}
            <div className="viz-live-flow-col" aria-label="本轮支撑出处">
              <div className="viz-live-col-title">① 出处</div>
              <div className="viz-live-col-items">
                {model.sources.length > 0 ? (
                  model.sources.map((src) => {
                    const key = `src:${src.sourceId}`;
                    const isDim = highlight !== null && !highlight.nodes.has(key);
                    const showSrcDetail = (el: HTMLElement) => {
                      setHoveredKey(key);
                      openPopover(
                        el,
                        {
                          kicker:
                            src.sourceKind === 'context'
                              ? '对话 / 人工底稿'
                              : `权威文档 · ${src.kindLabel}`,
                          title: src.title,
                          summary: `本轮引用 ${src.anchorCount} 处原文锚点。`,
                          hint: '点击跳转原始出处定位',
                        },
                        key,
                      );
                    };
                    return (
                      <button
                        type="button"
                        key={src.sourceId}
                        data-live-node={key}
                        aria-describedby={describedKey === key ? tooltipId : undefined}
                        className={`viz-flow-pill is-source is-oneline ${isDim ? 'is-dimmed' : ''}`}
                        onMouseEnter={(e) => showSrcDetail(e.currentTarget)}
                        onFocus={(e) => showSrcDetail(e.currentTarget)}
                        onMouseLeave={clearPopover}
                        onBlur={clearPopover}
                        onClick={() => {
                          if (src.firstAnchor) onOpenAnchor?.(src.sourceId, src.firstAnchor);
                        }}
                      >
                        <span className="viz-oneline-tag">
                          {shortSourceKindBadge(src.sourceKind, src.kindLabel)}
                        </span>
                        <span className="viz-oneline-text">{src.title}</span>
                      </button>
                    );
                  })
                ) : (
                  <div className="viz-flow-empty">无出处</div>
                )}
              </div>
            </div>

            {/* Col 2: 1-Line Focal Memory Pills */}
            <div className="viz-live-flow-col" aria-label="本轮命中或更新记忆">
              <div className="viz-live-col-title">
                {model.mode === 'turn_active' ? '② 召回' : '② 关注'}
              </div>
              <div className="viz-live-col-items">
                {model.focalMemories.map((mem) => {
                  const key = `foc:${mem.memoryId}`;
                  const isDim = highlight !== null && !highlight.nodes.has(key);
                  const stateClass = mem.isRecalled ? 'is-recalled' : '';
                  const showFocalDetail = (el: HTMLElement) => {
                    setHoveredKey(key);
                    openPopover(
                      el,
                      {
                        kicker: `${CATEGORY_MAP[mem.category].shortLabel} · v${mem.version}`,
                        title: mem.topicLabel,
                        badges: [
                          ...(mem.isRecalled
                            ? [{ label: '本轮命中', tone: 'navy' as const }]
                            : []),
                          ...(mem.verificationStatus === 'disputed'
                            ? [{ label: '存在争议', tone: 'disputed' as const }]
                            : []),
                          ...(mem.isActiveRisk
                            ? [{ label: '活跃风险', tone: 'risk' as const }]
                            : []),
                        ],
                        summary: mem.impression,
                        hint: '点击打开记忆详情抽屉',
                      },
                      key,
                    );
                  };
                  return (
                    <button
                      type="button"
                      key={mem.memoryId}
                      data-live-node={key}
                      aria-describedby={describedKey === key ? tooltipId : undefined}
                      className={`viz-flow-pill is-focal is-oneline ${stateClass} ${isDim ? 'is-dimmed' : ''}`}
                      aria-label={`记忆节点：${mem.topicLabel} v${mem.version}${mem.isRecalled ? '（本轮召回）' : ''}`}
                      onMouseEnter={(e) => showFocalDetail(e.currentTarget)}
                      onFocus={(e) => showFocalDetail(e.currentTarget)}
                      onMouseLeave={clearPopover}
                      onBlur={clearPopover}
                      onClick={() => onOpenMemory(mem.record, Math.max(0, mem.record.versions.findIndex(snapshot => snapshot.version === mem.version)))}
                    >
                      <span className="viz-oneline-text is-bold">{mem.topicLabel}</span>
                      <span className="viz-oneline-end">
                        {mem.verificationStatus === 'disputed' && (
                          <i className="viz-dot tone-disputed" aria-hidden="true" />
                        )}
                        {mem.isActiveRisk && <i className="viz-dot tone-risk" aria-hidden="true" />}
                        <span className="viz-flow-ver">v{mem.version}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Col 3: 1-Line Related Memory Pills */}
            <div className="viz-live-flow-col" aria-label="直接牵连的关联记忆">
              <div className="viz-live-col-title">③ 关联</div>
              <div className="viz-live-col-items">
                {model.relatedMemories.length > 0 ? (
                  model.relatedMemories.map((mem) => {
                    const key = `rel:${mem.memoryId}`;
                    const isDim = highlight !== null && !highlight.nodes.has(key);
                    const showRelDetail = (el: HTMLElement) => {
                      setHoveredKey(key);
                      openPopover(
                        el,
                        {
                          kicker: `关联记忆 · v${mem.version}`,
                          title: mem.topicLabel,
                          badges: [
                            ...(mem.isActiveRisk
                              ? [{ label: '活跃风险', tone: 'risk' as const }]
                              : []),
                            ...(mem.verificationStatus === 'disputed'
                              ? [{ label: '存在争议', tone: 'disputed' as const }]
                              : []),
                          ],
                          summary: mem.impression,
                          hint: '点击打开关联记忆详情',
                        },
                        key,
                      );
                    };
                    return (
                      <button
                        type="button"
                        key={mem.memoryId}
                        data-live-node={key}
                        aria-describedby={describedKey === key ? tooltipId : undefined}
                        className={`viz-flow-pill is-related is-oneline ${mem.isActiveRisk ? 'has-risk' : mem.verificationStatus === 'disputed' ? 'has-dispute' : ''} ${isDim ? 'is-dimmed' : ''}`}
                        aria-label={`关联节点：${mem.topicLabel} v${mem.version}`}
                        onMouseEnter={(e) => showRelDetail(e.currentTarget)}
                        onFocus={(e) => showRelDetail(e.currentTarget)}
                        onMouseLeave={clearPopover}
                        onBlur={clearPopover}
                        onClick={() => onOpenMemory(mem.record, 0)}
                      >
                        <span className="viz-oneline-text">{mem.topicLabel}</span>
                        <span className="viz-oneline-end">
                          {mem.isActiveRisk && <i className="viz-dot tone-risk" aria-hidden="true" />}
                          {mem.verificationStatus === 'disputed' && (
                            <i className="viz-dot tone-disputed" aria-hidden="true" />
                          )}
                          <span className="viz-flow-ver">v{mem.version}</span>
                        </span>
                      </button>
                    );
                  })
                ) : (
                  <div className="viz-flow-empty">无关联</div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {hasActiveTurn && model.focalMemories.length === 0 && turnStage === 'done' && (
        <div className="trace-skip-row">当前企业记忆库未命中相关记录，本轮未触发记忆召回{captures.length === 0 ? '与更新' : ''}。</div>
      )}

      {/* TRACK 2: WRITE — Converging Inputs -> 5-Action Decision Router -> Version Chain Growth */}
      {hasWriteTrack ? (
        <div className="viz-live-flow-box is-write-track" aria-label="写轨道：记忆提取与更新判定">
          <div className="viz-track-banner is-write">
            <span className="viz-track-badge is-write">写</span>
            <b>提取与更新路由</b>
            <small>
              {turnStage === 'updating'
                ? '正在提取并分流判定…'
                : '双线比对 → 5 动作分流 → 版本生长'}
            </small>
          </div>

          {captures.length > 0 ? (
            <div className="viz-write-rows">
              {captures.map((cap) => {
                const topicMeta = TOPIC_MAP[cap.topic_key];
                const topicLabel = topicMeta?.label ?? cap.topic_key;
                const catShort = topicMeta
                  ? (CATEGORY_MAP[topicMeta.category]?.shortLabel ?? '')
                  : '';
                const activeBranch =
                  ROUTER_BRANCHES.find((b) => b.key === cap.action) ?? ROUTER_BRANCHES[1]!;
                const activeStyle = actionColor(cap.action);
                const versions = buildVersionNodes(cap.from_version, cap.to_version);
                const targetRecord = memoryLookup.get(cap.memory_id);
                const impactedRelated = targetRecord
                  ? resolveRelatedMemoryRecords(targetRecord.current, profile.memories, asOf).slice(
                      0,
                      2,
                    )
                  : [];
                const activeCenterY = activeBranch.y + 11;

                return (
                  <div key={cap.event_id} className="viz-router-wrap">
                    <svg
                      className="viz-router-svg"
                      viewBox="0 0 460 156"
                      width="100%"
                      role="group"
                      aria-label={`记忆提取与更新分流图：${topicLabel} ${EVENT_ACTION_LABELS[cap.action]}`}
                    >
                      {/* Converging curves: Left inputs -> Compare Hub (156, 78) */}
                      <path
                        d="M 122 44 C 142 44, 142 78, 156 78"
                        fill="none"
                        stroke="var(--capture-fg)"
                        strokeWidth="1.6"
                      />
                      <path
                        d="M 122 112 C 142 112, 142 78, 156 78"
                        fill="none"
                        stroke={cap.from_version ? 'var(--accent-slate)' : 'var(--border-strong)'}
                        strokeWidth={cap.from_version ? '1.4' : '1.1'}
                        strokeDasharray={cap.from_version ? undefined : '3 2'}
                      />

                      {/* Fan-out curves: Compare Hub (156, 78) -> 5 Action Pills (x=194) */}
                      {ROUTER_BRANCHES.map((branch) => {
                        const isWinner = branch.key === cap.action;
                        const by = branch.y + 11;
                        return (
                          <path
                            key={`fan-${branch.key}`}
                            d={`M 156 78 C 176 78, 174 ${by}, 194 ${by}`}
                            fill="none"
                            stroke={isWinner ? activeStyle.stroke : 'var(--border-strong)'}
                            strokeWidth={isWinner ? '2' : '1'}
                            strokeDasharray={isWinner ? undefined : '2.5 2.5'}
                            opacity={isWinner ? 1 : 0.36}
                          />
                        );
                      })}

                      {/* Compare Hub Marker */}
                      <circle
                        cx="156"
                        cy="78"
                        r="5"
                        fill="var(--bg-surface)"
                        stroke="var(--accent-ink)"
                        strokeWidth="1.8"
                      />
                      <circle cx="156" cy="78" r="2" fill="var(--accent-ink)" />

                      {/* Output curve: Winning Action Pill (x=294) -> Version Chain Growth (x=326, y=54) */}
                      <path
                        d={`M 294 ${activeCenterY} C 312 ${activeCenterY}, 310 54, 326 54`}
                        fill="none"
                        stroke={activeStyle.stroke}
                        strokeWidth="2"
                      />
                      <polygon
                        points="326,54 320,50.5 320,57.5"
                        fill={activeStyle.stroke}
                      />

                      {/* Left Top Node: Extracted Candidate */}
                      <g
                        className="viz-svg-interactive"
                        role="button"
                        tabIndex={0}
                        aria-label={`提取候选：${topicLabel}`}
                        aria-describedby={describedKey === `ext:${cap.event_id}` ? tooltipId : undefined}
                        onMouseEnter={(e) =>
                          openPopover(
                            e.currentTarget,
                            {
                              kicker: `① 记忆提取 · ${catShort}`,
                              title: topicLabel,
                              badges: [{ label: '提取增量', tone: 'verified' }],
                              summary: cap.extracted_delta,
                              hint: '点击查看完整记忆详情',
                            },
                            `ext:${cap.event_id}`,
                          )
                        }
                        onFocus={(e) =>
                          openPopover(
                            e.currentTarget,
                            {
                              kicker: `① 记忆提取 · ${catShort}`,
                              title: topicLabel,
                              badges: [{ label: '提取增量', tone: 'verified' }],
                              summary: cap.extracted_delta,
                              hint: '点击查看完整记忆详情',
                            },
                            `ext:${cap.event_id}`,
                          )
                        }
                        onMouseLeave={clearPopover}
                        onBlur={clearPopover}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            if (targetRecord) onOpenMemory(targetRecord, 0);
                            else onOpenCompanyMemory?.(cap.company_id, cap.memory_id);
                          }
                        }}
                        onClick={() => {
                          if (targetRecord) onOpenMemory(targetRecord, 0);
                          else onOpenCompanyMemory?.(cap.company_id, cap.memory_id);
                        }}
                      >
                        <rect
                          x="4"
                          y="23"
                          width="118"
                          height="42"
                          rx="7"
                          fill="var(--bg-surface)"
                          stroke="var(--capture-bd)"
                          strokeWidth="1.3"
                        />
                        <rect x="4" y="23" width="3.5" height="42" rx="1.5" fill="var(--capture-fg)" />
                        <text x="14" y="38" fontSize="8.5" fontWeight="600" fill="var(--capture-fg)">
                          ① 提取候选
                        </text>
                        <text x="115" y="38" textAnchor="end" fontSize="8" fill="var(--text-muted)">
                          {catShort}
                        </text>
                        <text x="14" y="55" fontSize="11" fontWeight="600" fill="var(--text-primary)">
                          {clampShort(topicLabel, 8)}
                        </text>
                      </g>

                      {/* Left Bottom Node: Recalled Prior Snapshot */}
                      <g
                        className="viz-svg-interactive"
                        tabIndex={0}
                        aria-label={cap.from_version ? `比对旧版：${topicLabel} v${cap.from_version}` : '新建主题：尚无既有记忆'}
                        aria-describedby={describedKey === `prev:${cap.event_id}` ? tooltipId : undefined}
                        onMouseEnter={(e) =>
                          openPopover(
                            e.currentTarget,
                            {
                              kicker: cap.from_version ? `比对旧版 · v${cap.from_version}` : '新建主题',
                              title: cap.from_version ? `${topicLabel} v${cap.from_version}` : '尚无既有记忆',
                              summary: cap.before_impression ?? '当前企业在该主题下无历史快照，将直接新建 v1。',
                            },
                            `prev:${cap.event_id}`,
                          )
                        }
                        onFocus={(e) =>
                          openPopover(
                            e.currentTarget,
                            {
                              kicker: cap.from_version ? `比对旧版 · v${cap.from_version}` : '新建主题',
                              title: cap.from_version ? `${topicLabel} v${cap.from_version}` : '尚无既有记忆',
                              summary: cap.before_impression ?? '当前企业在该主题下无历史快照，将直接新建 v1。',
                            },
                            `prev:${cap.event_id}`,
                          )
                        }
                        onMouseLeave={clearPopover}
                        onBlur={clearPopover}
                      >
                        <rect
                          x="4"
                          y="91"
                          width="118"
                          height="42"
                          rx="7"
                          fill="var(--bg-surface)"
                          stroke={cap.from_version ? 'var(--border-strong)' : 'var(--border-light)'}
                          strokeDasharray={cap.from_version ? undefined : '3 2'}
                          strokeWidth="1.1"
                        />
                        <text x="13" y="106" fontSize="8.5" fontWeight="600" fill="var(--text-muted)">
                          比对旧版
                        </text>
                        <text x="13" y="123" fontSize="10.5" fontWeight="600" fill="var(--text-secondary)">
                          {cap.from_version ? `${clampShort(topicLabel, 6)} v${cap.from_version}` : '主题空白'}
                        </text>
                      </g>

                      {/* Center Column: 5-Action V1.3 Decision Router Pills */}
                      {ROUTER_BRANCHES.map((branch) => {
                        const isWinner = branch.key === cap.action;
                        const label = isWinner
                          ? `${branch.label} · ${clampShort(EVENT_SUBTYPE_LABELS[cap.subtype], 4)}`
                          : branch.label;
                        return (
                          <g
                            key={branch.key}
                            className={isWinner ? 'viz-svg-interactive' : undefined}
                            opacity={isWinner ? 1 : 0.34}
                            role={isWinner ? 'button' : undefined}
                            tabIndex={isWinner ? 0 : undefined}
                            aria-label={
                              isWinner
                                ? `命中更新动作：${EVENT_ACTION_LABELS[cap.action]} · ${EVENT_SUBTYPE_LABELS[cap.subtype]}`
                                : undefined
                            }
                            aria-describedby={
                              isWinner && describedKey === `act:${cap.event_id}` ? tooltipId : undefined
                            }
                            onMouseEnter={
                              isWinner
                                ? (e) =>
                                    openPopover(
                                      e.currentTarget,
                                      {
                                        kicker: '② 五动作分流判定',
                                        title: `${EVENT_ACTION_LABELS[cap.action]} · ${EVENT_SUBTYPE_LABELS[cap.subtype]}`,
                                        diff: {
                                          before: cap.before_impression,
                                          after: cap.extracted_delta,
                                        },
                                        hint: '点击跳转版本演进完整对比',
                                      },
                                      `act:${cap.event_id}`,
                                    )
                                : undefined
                            }
                            onFocus={
                              isWinner
                                ? (e) =>
                                    openPopover(
                                      e.currentTarget,
                                      {
                                        kicker: '② 五动作分流判定',
                                        title: `${EVENT_ACTION_LABELS[cap.action]} · ${EVENT_SUBTYPE_LABELS[cap.subtype]}`,
                                        diff: {
                                          before: cap.before_impression,
                                          after: cap.extracted_delta,
                                        },
                                        hint: '点击跳转版本演进完整对比',
                                      },
                                      `act:${cap.event_id}`,
                                    )
                                : undefined
                            }
                            onMouseLeave={isWinner ? clearPopover : undefined}
                            onBlur={isWinner ? clearPopover : undefined}
                            onKeyDown={
                              isWinner
                                ? (e) => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                      e.preventDefault();
                                      onOpenEvent?.(cap.event_id);
                                    }
                                  }
                                : undefined
                            }
                            onClick={isWinner ? () => onOpenEvent?.(cap.event_id) : undefined}
                          >
                            <rect
                              x="194"
                              y={branch.y}
                              width="100"
                              height="22"
                              rx="11"
                              fill={isWinner ? activeStyle.fill : 'var(--bg-surface)'}
                              stroke={isWinner ? activeStyle.stroke : 'var(--border-light)'}
                              strokeWidth={isWinner ? '1.5' : '1'}
                            />
                            <text
                              x="244"
                              y={branch.y + 14.5}
                              textAnchor="middle"
                              fontSize={isWinner ? '9.5' : '9'}
                              fontWeight={isWinner ? '700' : '500'}
                              fill={isWinner ? activeStyle.text : 'var(--text-muted)'}
                            >
                              {label}
                            </text>
                          </g>
                        );
                      })}

                      {/* Right Top Card: Immutable Version Chain Growth */}
                      <g
                        className="viz-svg-interactive"
                        role="button"
                        tabIndex={0}
                        aria-label={`版本链生长：${cap.from_version ? `v${cap.from_version}→v${cap.to_version}` : `v${cap.to_version}`}`}
                        aria-describedby={describedKey === `ver:${cap.event_id}` ? tooltipId : undefined}
                        onMouseEnter={(e) =>
                          openPopover(
                            e.currentTarget,
                            {
                              kicker: '③ 不可变版本追加落库',
                              title: `${topicLabel} · ${cap.from_version ? `v${cap.from_version} → v${cap.to_version}` : `新建 v${cap.to_version}`}`,
                              badges: [
                                {
                                  label:
                                    cap.action === 'FLAG_DISPUTE'
                                      ? '存在争议'
                                      : cap.action === 'INVALIDATE'
                                        ? '已失效归档'
                                        : '已自动沉淀',
                                  tone:
                                    cap.action === 'FLAG_DISPUTE'
                                      ? 'disputed'
                                      : cap.action === 'INVALIDATE'
                                        ? 'invalidated'
                                        : 'verified',
                                },
                              ],
                              summary: cap.after_impression,
                              hint: '点击打开记忆详情与完整历史快照',
                            },
                            `ver:${cap.event_id}`,
                          )
                        }
                        onFocus={(e) =>
                          openPopover(
                            e.currentTarget,
                            {
                              kicker: '③ 不可变版本追加落库',
                              title: `${topicLabel} · ${cap.from_version ? `v${cap.from_version} → v${cap.to_version}` : `新建 v${cap.to_version}`}`,
                              badges: [
                                {
                                  label:
                                    cap.action === 'FLAG_DISPUTE'
                                      ? '存在争议'
                                      : cap.action === 'INVALIDATE'
                                        ? '已失效归档'
                                        : '已自动沉淀',
                                  tone:
                                    cap.action === 'FLAG_DISPUTE'
                                      ? 'disputed'
                                      : cap.action === 'INVALIDATE'
                                        ? 'invalidated'
                                        : 'verified',
                                },
                              ],
                              summary: cap.after_impression,
                              hint: '点击打开记忆详情与完整历史快照',
                            },
                            `ver:${cap.event_id}`,
                          )
                        }
                        onMouseLeave={clearPopover}
                        onBlur={clearPopover}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            if (targetRecord) onOpenMemory(targetRecord, 0);
                            else onOpenCompanyMemory?.(cap.company_id, cap.memory_id);
                          }
                        }}
                        onClick={() => {
                          if (targetRecord) onOpenMemory(targetRecord, 0);
                          else onOpenCompanyMemory?.(cap.company_id, cap.memory_id);
                        }}
                      >
                        <rect
                          x="326"
                          y="18"
                          width="130"
                          height="74"
                          rx="8"
                          fill="var(--bg-surface)"
                          stroke={activeStyle.stroke}
                          strokeWidth="1.4"
                        />
                        <text x="336" y="34" fontSize="8.5" fontWeight="600" fill="var(--text-muted)">
                          ③ 版本链生长
                        </text>
                        <text
                          x="446"
                          y="34"
                          textAnchor="end"
                          fontSize="8.5"
                          fontWeight="600"
                          fill={activeStyle.text}
                          className="viz-svg-num"
                        >
                          {cap.from_version ? `v${cap.from_version}→v${cap.to_version}` : `v${cap.to_version}`}
                        </text>

                        {/* Version Chain Line & Nodes */}
                        {versions.length > 1 && (
                          <line
                            x1="346"
                            y1="61"
                            x2={346 + (versions.length - 1) * 40}
                            y2="61"
                            stroke="var(--border-strong)"
                            strokeWidth="1.5"
                          />
                        )}
                        {versions.map((ver, idx) => {
                          const cx =
                            versions.length === 1
                              ? 391
                              : versions.length === 2
                                ? 364 + idx * 54
                                : 346 + idx * 40;
                          const isNewest = ver === cap.to_version;
                          return (
                            <g key={ver}>
                              {isNewest && (
                                <circle
                                  cx={cx}
                                  cy="61"
                                  r="13"
                                  fill={activeStyle.fill}
                                  stroke={activeStyle.stroke}
                                  strokeWidth="1.4"
                                />
                              )}
                              <circle
                                cx={cx}
                                cy="61"
                                r={isNewest ? 8.5 : 7}
                                fill={isNewest ? activeStyle.stroke : 'var(--bg-canvas)'}
                                stroke={isNewest ? activeStyle.stroke : 'var(--accent-slate-border)'}
                                strokeWidth="1.3"
                              />
                              <text
                                x={cx}
                                y="64.5"
                                textAnchor="middle"
                                fontSize="8.5"
                                fontWeight="700"
                                fill={isNewest ? '#ffffff' : 'var(--text-secondary)'}
                                className="viz-svg-num"
                              >
                                v{ver}
                              </text>
                            </g>
                          );
                        })}
                        <text
                          x="391"
                          y="84"
                          textAnchor="middle"
                          fontSize="8"
                          fill="var(--text-muted)"
                        >
                          旧快照完整保留
                        </text>
                      </g>

                      {/* Right Bottom Compact Related Chips */}
                      <g>
                        <text x="328" y="110" fontSize="8.5" fontWeight="600" fill="var(--text-muted)">
                          关联影响
                        </text>
                        {impactedRelated.length > 0 ? (
                          impactedRelated.map((rel, rIdx) => {
                            const relLabel = TOPIC_MAP[rel.current.topic_key]?.label ?? rel.current.topic_key;
                            const ry = 117 + rIdx * 19;
                            return (
                              <g
                                key={rel.memory_id}
                                className="viz-svg-interactive"
                                role="button"
                                tabIndex={0}
                                aria-label={`受影响关联记忆：${relLabel}`}
                                aria-describedby={
                                  describedKey === `imp:${cap.event_id}:${rel.memory_id}`
                                    ? tooltipId
                                    : undefined
                                }
                                onMouseEnter={(e) =>
                                  openPopover(
                                    e.currentTarget,
                                    {
                                      kicker: `关联记忆 · v${rel.current.version}`,
                                      title: relLabel,
                                      summary: rel.current.impression ?? rel.current.title,
                                      hint: '点击打开关联记忆详情',
                                    },
                                    `imp:${cap.event_id}:${rel.memory_id}`,
                                  )
                                }
                                onFocus={(e) =>
                                  openPopover(
                                    e.currentTarget,
                                    {
                                      kicker: `关联记忆 · v${rel.current.version}`,
                                      title: relLabel,
                                      summary: rel.current.impression ?? rel.current.title,
                                      hint: '点击打开关联记忆详情',
                                    },
                                    `imp:${cap.event_id}:${rel.memory_id}`,
                                  )
                                }
                                onMouseLeave={clearPopover}
                                onBlur={clearPopover}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault();
                                    onOpenMemory(rel, 0);
                                  }
                                }}
                                onClick={() => onOpenMemory(rel, 0)}
                              >
                                <rect
                                  x="326"
                                  y={ry}
                                  width="130"
                                  height="16"
                                  rx="4"
                                  fill="var(--bg-surface)"
                                  stroke="var(--border-hairline)"
                                />
                                <text x="333" y={ry + 11} fontSize="8.5" fill="var(--text-secondary)">
                                  → {clampShort(relLabel, 9)}
                                </text>
                              </g>
                            );
                          })
                        ) : (
                          <text x="328" y="128" fontSize="8.5" fill="var(--text-faint)">
                            无直接关联扩散
                          </text>
                        )}
                      </g>
                    </svg>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="viz-write-pending">
              <span className="pipeline-pulse-dot" aria-hidden="true" />
              <span>提取主题候选并进入五动作判定路由…</span>
            </div>
          )}
        </div>
      ) : (
        turnStage === 'done' && (
          <div className="viz-router-skip-strip" role="status" aria-label="轮末五动作判定：跳过">
            <span className="viz-track-badge is-skip">写</span>
            <div className="viz-skip-pills">
              {ROUTER_BRANCHES.map((branch) => {
                const isSkip = branch.key === 'SKIP';
                return (
                  <span
                    key={branch.key}
                    className={`viz-skip-pill ${isSkip ? 'is-active' : ''}`}
                  >
                    {isSkip ? '跳过 · 无变更' : branch.label}
                  </span>
                );
              })}
            </div>
          </div>
        )
      )}

      <VizHoverPopover id={tooltipId} data={popover} />
    </section>
  );
}
