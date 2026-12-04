import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { MemoryEventView } from '../../services/memory-client.js';
import {
  EVENT_ACTION_LABELS,
  EVENT_SUBTYPE_LABELS,
  type EventAction,
} from '../../services/taxonomy.js';
import {
  buildEvolutionSwimlaneModel,
  buildEvolutionTimelineLayout,
} from '../../services/viz-metrics.js';
import { VizHoverPopover, type VizPopoverBadge, type VizPopoverData } from './VizHoverPopover.js';

const RAIL_Y = 54;
const SVG_HEIGHT = 110;

function actionColorVar(action: EventAction): string {
  switch (action) {
    case 'ADD':
      return 'var(--st-verified-fg)';
    case 'UPDATE':
      return 'var(--accent-ink)';
    case 'FLAG_DISPUTE':
      return 'var(--st-disputed-fg)';
    case 'INVALIDATE':
      return 'var(--st-invalid-fg)';
  }
}

function actionPopoverTone(action: EventAction): NonNullable<VizPopoverBadge['tone']> {
  switch (action) {
    case 'ADD':
      return 'verified';
    case 'UPDATE':
      return 'navy';
    case 'FLAG_DISPUTE':
      return 'disputed';
    case 'INVALIDATE':
      return 'invalidated';
  }
}

function actorTypeLabel(type: 'human' | 'agent' | 'system'): string {
  switch (type) {
    case 'human':
      return '人工操作';
    case 'agent':
      return 'Agent 提取';
    case 'system':
      return '系统归档';
  }
}

function truncateTopic(label: string, maxChars = 7): string {
  if (label.length <= maxChars) return label;
  return `${label.slice(0, maxChars - 1)}…`;
}

/**
 * Interactive SVG evolution visualization for Level 2 "演进" and Right Panel "演进".
 * - Default mode: chronological single-rail timeline ("总时间轨") with as_of cutoff marker.
 * - Full-library mode (allowSwimlane): adds W3C ARIA tablist toggle to "记忆泳道" (per-memory
 *   multi-version lanes v1—v2—v3), Human/Agent/System actor composition bar, and shared VizHoverPopover.
 */
export function EvolutionTimelineRail({
  events,
  activeEventId,
  asOf,
  allowSwimlane = false,
  viewMode: controlledViewMode,
  onChangeViewMode,
  onSelectEvent,
}: {
  events: readonly MemoryEventView[];
  activeEventId: string | null;
  asOf: string | null;
  allowSwimlane?: boolean;
  viewMode?: 'rail' | 'swimlane' | undefined;
  onChangeViewMode?: ((mode: 'rail' | 'swimlane') => void) | undefined;
  onSelectEvent: (eventId: string) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [uncontrolledViewMode, setUncontrolledViewMode] = useState<'rail' | 'swimlane'>('rail');
  const [popover, setPopover] = useState<VizPopoverData | null>(null);
  const [describedEventId, setDescribedEventId] = useState<string | null>(null);
  const tooltipId = useId();

  const clearPopover = () => {
    setPopover(null);
    setDescribedEventId(null);
  };

  const layout = useMemo(() => buildEvolutionTimelineLayout(events, asOf), [events, asOf]);
  const swimlane = useMemo(() => buildEvolutionSwimlaneModel(events, asOf), [events, asOf]);

  const currentViewMode = controlledViewMode ?? uncontrolledViewMode;
  const setViewMode = (mode: 'rail' | 'swimlane') => {
    if (onChangeViewMode) onChangeViewMode(mode);
    else setUncontrolledViewMode(mode);
  };
  const effectiveMode = allowSwimlane ? currentViewMode : 'rail';

  useEffect(() => {
    if (!activeEventId || !scrollRef.current) return;
    const nodeEl = scrollRef.current.querySelector<HTMLElement>(
      `[data-timeline-event="${activeEventId}"]`,
    );
    if (nodeEl && typeof nodeEl.scrollIntoView === 'function') {
      nodeEl.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    }
  }, [activeEventId, effectiveMode]);

  if (layout.nodes.length === 0) return null;

  const railStartX = layout.nodes[0]!.x;
  const railEndX = layout.cutoffX ?? layout.nodes[layout.nodes.length - 1]!.x;

  const showEventPopover = (
    el: Element,
    event: MemoryEventView,
    fullDate: string,
    topicLabel: string,
    versionLabel: string,
  ) => {
    const actionLabel = EVENT_ACTION_LABELS[event.action];
    const subtypeLabel = EVENT_SUBTYPE_LABELS[event.subtype];
    setDescribedEventId(event.event_id);
    setPopover({
      anchorRect: el.getBoundingClientRect(),
      kicker: `${fullDate} · ${event.actor.label || actorTypeLabel(event.actor.type)}`,
      title: `${topicLabel}（${versionLabel}）`,
      badges: [
        { label: actionLabel, tone: actionPopoverTone(event.action) },
        { label: subtypeLabel, tone: 'navy' },
      ],
      summary: event.diff_summary,
      hint: '点击联动下方版本对照',
    });
  };

  const { actorCounts } = swimlane;
  const actorDenom = Math.max(1, actorCounts.total);
  const actorPct = (n: number) => `${((n / actorDenom) * 100).toFixed(1)}%`;

  const renderGlyph = (action: EventAction, cx: number, cy: number, isSelected: boolean) => {
    const color = actionColorVar(action);
    if (action === 'INVALIDATE') {
      return (
        <>
          <circle
            cx={cx}
            cy={cy}
            r={6.5}
            fill="var(--bg-surface)"
            stroke={color}
            strokeWidth="2"
          />
          <line
            x1={cx - 3.5}
            y1={cy + 3.5}
            x2={cx + 3.5}
            y2={cy - 3.5}
            stroke={color}
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </>
      );
    }
    if (action === 'FLAG_DISPUTE') {
      return (
        <>
          <circle
            cx={cx}
            cy={cy}
            r={7}
            fill="var(--st-disputed-bg)"
            stroke={color}
            strokeWidth="2"
          />
          <circle cx={cx} cy={cy} r={2.8} fill={color} />
        </>
      );
    }
    return (
      <circle
        cx={cx}
        cy={cy}
        r={isSelected ? 6.5 : 5.5}
        fill={color}
        stroke="var(--bg-surface)"
        strokeWidth="2"
      />
    );
  };

  return (
    <section
      className="panel-card viz-timeline-card"
      aria-label="版本演进交互时间轴"
      onMouseLeave={clearPopover}
    >
      <div className="viz-timeline-head">
        <div className="viz-col-head">
          <span className="viz-col-title">
            {effectiveMode === 'swimlane' ? '按记忆分轨演进泳道' : '版本演进时间轨'}
          </span>
          <span className="viz-col-sub">
            共 {layout.nodes.length} 次变更
            {effectiveMode === 'swimlane'
              ? ` · ${swimlane.lanes.length} 条记忆轨道（悬浮看摘要，点击看对照）`
              : '（按时间从早到晚，悬浮看摘要，点击联动下方对照）'}
          </span>
        </div>

        <div className="viz-timeline-controls">
          <div className="viz-timeline-legend" aria-label="演进动作图例">
            <span className="viz-legend-pair">
              <i className="viz-dot tone-verified" aria-hidden="true" />
              新增 {layout.actionCounts.ADD}
            </span>
            <span className="viz-legend-pair">
              <i className="viz-dot tone-navy" aria-hidden="true" />
              更新 {layout.actionCounts.UPDATE}
            </span>
            <span className="viz-legend-pair">
              <i className="viz-dot tone-disputed" aria-hidden="true" />
              争议 {layout.actionCounts.FLAG_DISPUTE}
            </span>
            <span className="viz-legend-pair">
              <i className="viz-dot tone-invalidated is-hollow" aria-hidden="true" />
              失效 {layout.actionCounts.INVALIDATE}
            </span>
          </div>

          {allowSwimlane && (
            <div className="viz-mode-tabs" role="tablist" aria-label="演进视图切换">
              <button
                type="button"
                role="tab"
                aria-selected={effectiveMode === 'rail'}
                className={`viz-mode-tab ${effectiveMode === 'rail' ? 'is-active' : ''}`}
                onClick={() => {
                  setPopover(null);
                  setViewMode('rail');
                }}
              >
                总时间轨
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={effectiveMode === 'swimlane'}
                className={`viz-mode-tab ${effectiveMode === 'swimlane' ? 'is-active' : ''}`}
                onClick={() => {
                  setPopover(null);
                  setViewMode('swimlane');
                }}
              >
                记忆泳道
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Slim Human / Agent / System Actor Composition Strip (Level 2 full library) */}
      {allowSwimlane && actorCounts.total > 0 && (
        <div className="viz-actor-strip" aria-label="人机操作主体构成">
          <span className="viz-actor-title">人机协作主体</span>
          <div
            className="viz-stacked-bar is-thin viz-actor-bar"
            role="img"
            aria-label={`操作主体构成：人工把关 ${actorCounts.human} 次，Agent 提取 ${actorCounts.agent} 次，系统归档 ${actorCounts.system} 次`}
          >
            {actorCounts.human > 0 && (
              <span
                className="viz-stack-seg seg-actor-human"
                style={{ width: actorPct(actorCounts.human) }}
                title={`人工把关与修订：${actorCounts.human} 次`}
              />
            )}
            {actorCounts.agent > 0 && (
              <span
                className="viz-stack-seg seg-actor-agent"
                style={{ width: actorPct(actorCounts.agent) }}
                title={`Agent 主题提取与更新：${actorCounts.agent} 次`}
              />
            )}
            {actorCounts.system > 0 && (
              <span
                className="viz-stack-seg seg-actor-system"
                style={{ width: actorPct(actorCounts.system) }}
                title={`系统初始化归档：${actorCounts.system} 次`}
              />
            )}
          </div>
          <div className="viz-actor-counts">
            <span className="viz-legend-pair">
              <i className="viz-dot tone-verified" aria-hidden="true" />
              人工 {actorCounts.human}
            </span>
            <span className="viz-legend-pair">
              <i className="viz-dot tone-navy" aria-hidden="true" />
              Agent {actorCounts.agent}
            </span>
            {actorCounts.system > 0 && (
              <span className="viz-legend-pair">
                <i className="viz-dot tone-unverified" aria-hidden="true" />
                系统 {actorCounts.system}
              </span>
            )}
          </div>
        </div>
      )}

      <div className="viz-timeline-scroll" ref={scrollRef}>
        {effectiveMode === 'rail' ? (
          <svg
            className="viz-timeline-svg"
            width={layout.totalWidth}
            height={SVG_HEIGHT}
            viewBox={`0 0 ${layout.totalWidth} ${SVG_HEIGHT}`}
            role="group"
            aria-label="演进事件节点时间轨"
          >
            {/* Baseline rail */}
            <line
              x1={Math.min(railStartX, 36)}
              y1={RAIL_Y}
              x2={Math.max(railEndX, railStartX + 40)}
              y2={RAIL_Y}
              stroke="var(--border-strong)"
              strokeWidth="1.5"
              strokeLinecap="round"
            />

            {/* Subtle month transition tick marks */}
            {layout.nodes.map((item, idx) =>
              item.showMonthTick && idx > 0 ? (
                <line
                  key={`month-${item.event.event_id}`}
                  x1={Math.round((item.x + layout.nodes[idx - 1]!.x) / 2)}
                  y1={RAIL_Y - 8}
                  x2={Math.round((item.x + layout.nodes[idx - 1]!.x) / 2)}
                  y2={RAIL_Y + 8}
                  stroke="var(--border-hairline)"
                  strokeWidth="1"
                />
              ) : null,
            )}

            {/* Historical playback cutoff rule (only when asOf is active; never leaks future events) */}
            {layout.cutoffX !== null && layout.cutoffLabel && (
              <g className="viz-timeline-cutoff" aria-label={`历史回放截止 ${layout.cutoffLabel}`}>
                <line
                  x1={layout.cutoffX}
                  y1={24}
                  x2={layout.cutoffX}
                  y2={SVG_HEIGHT - 12}
                  stroke="var(--st-pending-fg)"
                  strokeWidth="1.5"
                  strokeDasharray="4 3"
                />
                <rect
                  x={layout.cutoffX - 49}
                  y={5}
                  width={98}
                  height={18}
                  rx={9}
                  fill="var(--st-pending-bg)"
                  stroke="var(--st-pending-bd)"
                  strokeWidth="1"
                />
                <text
                  x={layout.cutoffX}
                  y={17.5}
                  textAnchor="middle"
                  fontSize="10"
                  fontWeight="600"
                  fill="var(--st-pending-fg)"
                >
                  截止 {layout.cutoffLabel}
                </text>
              </g>
            )}

            {/* Interactive event nodes */}
            {layout.nodes.map((item) => {
              const { event } = item;
              const isSelected = event.event_id === activeEventId;
              const color = actionColorVar(event.action);
              const actionLabel = EVENT_ACTION_LABELS[event.action];
              const subtypeLabel = EVENT_SUBTYPE_LABELS[event.subtype];
              const ariaLabel = `${item.fullDate} ${actionLabel}（${subtypeLabel}）· ${item.topicLabel} ${item.versionLabel}`;

              return (
                <g
                  key={event.event_id}
                  data-timeline-event={event.event_id}
                  className={`viz-timeline-node ${isSelected ? 'is-selected' : ''}`}
                  role="button"
                  tabIndex={0}
                  aria-label={ariaLabel}
                  aria-pressed={isSelected}
                  aria-describedby={describedEventId === event.event_id ? tooltipId : undefined}
                  onClick={() => onSelectEvent(event.event_id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectEvent(event.event_id);
                    }
                  }}
                  onMouseEnter={(e) =>
                    showEventPopover(
                      e.currentTarget,
                      event,
                      item.fullDate,
                      item.topicLabel,
                      item.versionLabel,
                    )
                  }
                  onFocus={(e) =>
                    showEventPopover(
                      e.currentTarget,
                      event,
                      item.fullDate,
                      item.topicLabel,
                      item.versionLabel,
                    )
                  }
                  onMouseLeave={clearPopover}
                  onBlur={clearPopover}
                >
                  {/* Invisible comfortable click target */}
                  <rect x={item.x - 46} y={10} width={92} height={90} fill="transparent" />

                  {/* Date & version label above */}
                  <text
                    x={item.x}
                    y={25}
                    textAnchor="middle"
                    fontSize="10.5"
                    fontWeight={isSelected ? '600' : '500'}
                    fill={isSelected ? 'var(--accent-ink)' : 'var(--text-muted)'}
                    className="viz-svg-num"
                  >
                    {item.dateLabel}
                  </text>
                  <text
                    x={item.x}
                    y={38}
                    textAnchor="middle"
                    fontSize="9.5"
                    fill={isSelected ? color : 'var(--text-faint)'}
                    className="viz-svg-num"
                  >
                    {item.versionLabel}
                  </text>

                  {/* Selection halo */}
                  {isSelected && (
                    <circle
                      cx={item.x}
                      cy={RAIL_Y}
                      r={12}
                      fill="var(--accent-slate-soft)"
                      stroke={color}
                      strokeWidth="1.5"
                    />
                  )}

                  {renderGlyph(event.action, item.x, RAIL_Y, isSelected)}

                  {/* Concise topic label below */}
                  <text
                    x={item.x}
                    y={84}
                    textAnchor="middle"
                    fontSize="11"
                    fontWeight={isSelected ? '600' : '500'}
                    fill={isSelected ? 'var(--text-primary)' : 'var(--text-secondary)'}
                  >
                    {truncateTopic(item.topicLabel)}
                  </text>
                </g>
              );
            })}
          </svg>
        ) : (
          <svg
            className="viz-timeline-svg viz-swimlane-svg"
            width={swimlane.totalWidth}
            height={swimlane.totalHeight}
            viewBox={`0 0 ${swimlane.totalWidth} ${swimlane.totalHeight}`}
            role="group"
            aria-label="按记忆分轨演进泳道图"
          >
            {/* Top chronological date ticks + subtle vertical grid hairlines */}
            {swimlane.dateTicks.map((tick) => (
              <g key={`tick-${tick.label}`}>
                <line
                  x1={tick.x}
                  y1={24}
                  x2={tick.x}
                  y2={swimlane.totalHeight - 8}
                  stroke="var(--border-hairline)"
                  strokeWidth="1"
                  strokeDasharray="2 3"
                />
                <text
                  x={tick.x}
                  y={16}
                  textAnchor="middle"
                  fontSize="10"
                  fontWeight="500"
                  fill="var(--text-muted)"
                  className="viz-svg-num"
                >
                  {tick.label}
                </text>
              </g>
            ))}

            {/* Left label column separator */}
            <line
              x1={swimlane.labelColWidth + 4}
              y1={22}
              x2={swimlane.labelColWidth + 4}
              y2={swimlane.totalHeight - 8}
              stroke="var(--border-light)"
              strokeWidth="1"
            />

            {/* Full-height historical playback cutoff rule */}
            {swimlane.cutoffX !== null && swimlane.cutoffLabel && (
              <g className="viz-timeline-cutoff" aria-label={`历史回放截止 ${swimlane.cutoffLabel}`}>
                <line
                  x1={swimlane.cutoffX}
                  y1={24}
                  x2={swimlane.cutoffX}
                  y2={swimlane.totalHeight - 8}
                  stroke="var(--st-pending-fg)"
                  strokeWidth="1.5"
                  strokeDasharray="4 3"
                />
                <rect
                  x={swimlane.cutoffX - 49}
                  y={4}
                  width={98}
                  height={18}
                  rx={9}
                  fill="var(--st-pending-bg)"
                  stroke="var(--st-pending-bd)"
                  strokeWidth="1"
                />
                <text
                  x={swimlane.cutoffX}
                  y={16.5}
                  textAnchor="middle"
                  fontSize="10"
                  fontWeight="600"
                  fill="var(--st-pending-fg)"
                >
                  截止 {swimlane.cutoffLabel}
                </text>
              </g>
            )}

            {/* Per-memory horizontal swimlanes */}
            {swimlane.lanes.map((lane, laneIdx) => {
              const isActiveLane = lane.nodes.some((n) => n.event.event_id === activeEventId);
              const firstNode = lane.nodes[0]!;
              const lastNode = lane.nodes[lane.nodes.length - 1]!;
              const laneLineEnd =
                swimlane.cutoffX !== null ? swimlane.cutoffX - 8 : swimlane.totalWidth - 20;

              return (
                <g key={lane.memoryId} className="viz-swimlane-row">
                  {/* Subtle alternating band background */}
                  {(laneIdx % 2 === 1 || isActiveLane) && (
                    <rect
                      x={4}
                      y={lane.y - 17}
                      width={swimlane.totalWidth - 8}
                      height={34}
                      rx={6}
                      fill={isActiveLane ? 'var(--accent-slate-soft)' : 'var(--bg-canvas)'}
                      opacity={isActiveLane ? 0.55 : 0.7}
                    />
                  )}

                  {/* Left topic label */}
                  <text
                    x={12}
                    y={lane.y + 4}
                    fontSize="11.5"
                    fontWeight={isActiveLane || lane.hasMultiVersion ? '600' : '500'}
                    fill={isActiveLane ? 'var(--accent-ink)' : 'var(--text-primary)'}
                  >
                    {truncateTopic(lane.topicLabel, 8)}
                  </text>

                  {/* Faint horizontal guide line across track */}
                  <line
                    x1={swimlane.labelColWidth + 14}
                    y1={lane.y}
                    x2={laneLineEnd}
                    y2={lane.y}
                    stroke="var(--border-hairline)"
                    strokeWidth="1"
                  />

                  {/* Solid version chain segment connecting multi-version evolution of the same memory */}
                  {lane.nodes.length > 1 && (
                    <line
                      x1={firstNode.x}
                      y1={lane.y}
                      x2={lastNode.x}
                      y2={lane.y}
                      stroke="var(--accent-ink)"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      opacity="0.72"
                    />
                  )}

                  {/* Event nodes on this memory lane */}
                  {lane.nodes.map((node) => {
                    const { event } = node;
                    const isSelected = event.event_id === activeEventId;
                    const color = actionColorVar(event.action);
                    const actionLabel = EVENT_ACTION_LABELS[event.action];
                    const subtypeLabel = EVENT_SUBTYPE_LABELS[event.subtype];
                    const ariaLabel = `泳道节点：${lane.topicLabel} ${node.fullDate} ${actionLabel}（${subtypeLabel}） ${node.versionLabel}`;

                    return (
                      <g
                        key={event.event_id}
                        data-timeline-event={event.event_id}
                        className={`viz-timeline-node ${isSelected ? 'is-selected' : ''}`}
                        role="button"
                        tabIndex={0}
                        aria-label={ariaLabel}
                        aria-pressed={isSelected}
                        aria-describedby={describedEventId === event.event_id ? tooltipId : undefined}
                        onClick={() => onSelectEvent(event.event_id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onSelectEvent(event.event_id);
                          }
                        }}
                        onMouseEnter={(e) =>
                          showEventPopover(
                            e.currentTarget,
                            event,
                            node.fullDate,
                            lane.topicLabel,
                            node.versionLabel,
                          )
                        }
                        onFocus={(e) =>
                          showEventPopover(
                            e.currentTarget,
                            event,
                            node.fullDate,
                            lane.topicLabel,
                            node.versionLabel,
                          )
                        }
                        onMouseLeave={clearPopover}
                        onBlur={clearPopover}
                      >
                        <rect x={node.x - 18} y={lane.y - 17} width={36} height={34} fill="transparent" />

                        {isSelected && (
                          <circle
                            cx={node.x}
                            cy={lane.y}
                            r={10.5}
                            fill="var(--bg-surface)"
                            stroke={color}
                            strokeWidth="1.5"
                          />
                        )}

                        {renderGlyph(event.action, node.x, lane.y, isSelected)}

                        <text
                          x={node.x}
                          y={lane.y - 9.5}
                          textAnchor="middle"
                          fontSize="8.8"
                          fontWeight={isSelected ? '600' : '500'}
                          fill={isSelected ? color : 'var(--text-muted)'}
                          className="viz-svg-num"
                        >
                          v{event.to_version}
                        </text>
                      </g>
                    );
                  })}
                </g>
              );
            })}
          </svg>
        )}
      </div>

      <VizHoverPopover id={tooltipId} data={popover} />
    </section>
  );
}
