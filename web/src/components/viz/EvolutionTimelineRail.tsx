import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { MemoryEventView } from '../../services/memory-client.js';
import {
  EVENT_ACTION_LABELS,
  EVENT_SUBTYPE_LABELS,
  TOPIC_MAP,
  type EventAction,
} from '../../services/taxonomy.js';
import {
  buildEvolutionDateMilestoneLayout,
  getPreferredScrollBehavior,
  type TimelineDateMilestone,
} from '../../services/viz-metrics.js';
import { isTimestampAtOrBefore } from '../../services/validation.js';
import { VizHoverPopover, type VizPopoverBadge, type VizPopoverData } from './VizHoverPopover.js';

const RAIL_Y = 67;
const SVG_HEIGHT = 142;

const ACTION_ORDER: readonly EventAction[] = [
  'FLAG_DISPUTE',
  'INVALIDATE',
  'UPDATE',
  'ADD',
];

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

function actionDotClass(action: EventAction): string {
  switch (action) {
    case 'ADD':
      return 'tone-verified';
    case 'UPDATE':
      return 'tone-navy';
    case 'FLAG_DISPUTE':
      return 'tone-disputed';
    case 'INVALIDATE':
      return 'tone-invalidated is-hollow';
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

function truncateTheme(label: string, maxChars = 9): string {
  if (label.length <= maxChars) return label;
  return `${label.slice(0, maxChars - 1)}…`;
}

/**
 * Interactive SVG date-milestone evolution rail for Level 2 "演进" and Right Panel "演进".
 * Aggregates events into ONE semantic milestone node per calendar date (YYYY-MM-DD), labeled with
 * a deterministic business theme keyword; clicking a date milestone opens the compact day-change
 * pill strip and syncs the event list & before/after diff below.
 */
export function EvolutionTimelineRail({
  events,
  activeEventId,
  selectedDate = null,
  asOf,
  showActorBar = false,
  onSelectEvent,
  onSelectDate,
}: {
  events: readonly MemoryEventView[];
  activeEventId: string | null;
  selectedDate?: string | null | undefined;
  asOf: string | null;
  showActorBar?: boolean;
  onSelectEvent: (eventId: string) => void;
  onSelectDate?: ((date: string | null) => void) | undefined;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [popover, setPopover] = useState<VizPopoverData | null>(null);
  const [describedKey, setDescribedKey] = useState<string | null>(null);
  const tooltipId = useId();

  const clearPopover = () => {
    setPopover(null);
    setDescribedKey(null);
  };

  const milestoneModel = useMemo(
    () => buildEvolutionDateMilestoneLayout(events, asOf),
    [events, asOf],
  );

  const actorCounts = useMemo(() => {
    const counts = { human: 0, agent: 0, system: 0, total: 0 };
    for (const evt of events) {
      if (!isTimestampAtOrBefore(evt.changed_at, asOf)) continue;
      if (evt.actor.type === 'human') counts.human += 1;
      else if (evt.actor.type === 'agent') counts.agent += 1;
      else counts.system += 1;
      counts.total += 1;
    }
    return counts;
  }, [events, asOf]);

  const activeMilestone: TimelineDateMilestone | null = useMemo(() => {
    if (milestoneModel.milestones.length === 0) return null;
    if (selectedDate) {
      const byDate = milestoneModel.milestones.find((m) => m.fullDate === selectedDate);
      if (byDate) return byDate;
    }
    if (activeEventId) {
      const byEvent = milestoneModel.milestones.find((m) =>
        m.events.some((e) => e.event_id === activeEventId),
      );
      if (byEvent) return byEvent;
    }
    return milestoneModel.milestones[milestoneModel.milestones.length - 1] ?? null;
  }, [milestoneModel.milestones, selectedDate, activeEventId]);

  useEffect(() => {
    if (!scrollRef.current || !activeMilestone) return;
    const nodeEl = scrollRef.current.querySelector<HTMLElement>(
      `[data-timeline-date="${activeMilestone.fullDate}"]`,
    );
    if (nodeEl && typeof nodeEl.scrollIntoView === 'function') {
      nodeEl.scrollIntoView({ behavior: getPreferredScrollBehavior(), block: 'nearest', inline: 'center' });
    }
  }, [activeMilestone]);

  if (milestoneModel.milestones.length === 0) return null;

  const railStartX = milestoneModel.milestones[0]!.x;
  const railEndX =
    milestoneModel.cutoffX ??
    milestoneModel.milestones[milestoneModel.milestones.length - 1]!.x;

  const showMilestonePopover = (el: Element, milestone: TimelineDateMilestone) => {
    const key = `date:${milestone.fullDate}`;
    setDescribedKey(key);
    if (milestone.events.length === 1) {
      const event = milestone.primaryEvent;
      const topicLabel = TOPIC_MAP[event.topic_key]?.label ?? event.topic_key;
      const versionLabel = event.from_version
        ? `v${event.from_version}→v${event.to_version}`
        : `v${event.to_version}`;
      setPopover({
        anchorRect: el.getBoundingClientRect(),
        kicker: `${milestone.fullDate} · ${event.actor.label || actorTypeLabel(event.actor.type)}`,
        title: `${milestone.themeLabel} · ${topicLabel}（${versionLabel}）`,
        badges: [
          { label: EVENT_ACTION_LABELS[event.action], tone: actionPopoverTone(event.action) },
          { label: EVENT_SUBTYPE_LABELS[event.subtype], tone: 'navy' },
        ],
        summary: event.diff_summary,
        hint: '点击定位并联动下方版本对照',
      });
      return;
    }

    const badges: VizPopoverBadge[] = [];
    for (const act of ACTION_ORDER) {
      const cnt = milestone.actionCounts[act];
      if (cnt > 0) {
        badges.push({
          label: `${EVENT_ACTION_LABELS[act].replace(/记忆|演进|标记/, '')} ${cnt}`,
          tone: actionPopoverTone(act),
        });
      }
    }
    const topicPreview =
      milestone.topicLabels.length <= 5
        ? milestone.topicLabels.join('、')
        : `${milestone.topicLabels.slice(0, 5).join('、')} 等 ${milestone.topicLabels.length} 个主题`;

    setPopover({
      anchorRect: el.getBoundingClientRect(),
      kicker: `${milestone.fullDate} · 共 ${milestone.events.length} 次变更`,
      title: milestone.themeLabel,
      badges,
      summary: `涉及主题：${topicPreview}`,
      hint: '点击聚焦该节点并展开当日全部变更胶囊',
    });
  };

  const actorDenom = Math.max(1, actorCounts.total);
  const actorPct = (n: number) => `${((n / actorDenom) * 100).toFixed(1)}%`;

  const renderSingleGlyph = (action: EventAction, cx: number, cy: number, isSelected: boolean) => {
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

  const renderMultiMilestoneGlyph = (
    milestone: TimelineDateMilestone,
    cx: number,
    cy: number,
    isSelected: boolean,
  ) => {
    const r = isSelected ? 12.5 : 11.5;
    const circumference = 2 * Math.PI * r;
    const activeActions = ACTION_ORDER.filter((a) => milestone.actionCounts[a] > 0);
    const total = milestone.events.length;
    const gapPx = activeActions.length > 1 ? 1.8 : 0;

    let cumFraction = 0;
    const arcs = activeActions.map((act) => {
      const fraction = milestone.actionCounts[act] / total;
      const dashLen = Math.max(2, fraction * circumference - gapPx);
      const dashOffset = -(cumFraction * circumference);
      cumFraction += fraction;
      return { act, dashLen, dashOffset, color: actionColorVar(act) };
    });

    return (
      <>
        <circle
          cx={cx}
          cy={cy}
          r={r}
          fill={isSelected ? 'var(--accent-slate-soft)' : 'var(--bg-surface)'}
        />
        <g transform={`rotate(-90 ${cx} ${cy})`}>
          {arcs.map((arc) => (
            <circle
              key={arc.act}
              cx={cx}
              cy={cy}
              r={r}
              fill="none"
              stroke={arc.color}
              strokeWidth={isSelected ? 2.8 : 2.3}
              strokeDasharray={`${arc.dashLen} ${circumference}`}
              strokeDashoffset={arc.dashOffset}
              strokeLinecap="butt"
            />
          ))}
        </g>
        <text
          x={cx}
          y={cy + 0.5}
          textAnchor="middle"
          dominantBaseline="central"
          fontSize={total >= 10 ? '9.5' : '10.5'}
          fontWeight="700"
          fill={isSelected ? 'var(--accent-ink)' : 'var(--text-primary)'}
          className="viz-svg-num"
        >
          {total}
        </text>
      </>
    );
  };

  const handleMilestoneClick = (milestone: TimelineDateMilestone) => {
    if (onSelectDate) {
      onSelectDate(milestone.fullDate);
    }
    const alreadyInDay = milestone.events.some((e) => e.event_id === activeEventId);
    if (!alreadyInDay) {
      onSelectEvent(milestone.primaryEvent.event_id);
    } else if (activeEventId) {
      onSelectEvent(activeEventId);
    }
  };

  const showDayStrip =
    activeMilestone !== null && (activeMilestone.events.length > 1 || selectedDate !== null);

  return (
    <section
      className="panel-card viz-timeline-card"
      aria-label="版本演进交互时间轴"
      onMouseLeave={clearPopover}
    >
      <div className="viz-timeline-head">
        <div className="viz-col-head">
          <span className="viz-col-title">演进时间节点</span>
          <span className="viz-col-sub">
            {milestoneModel.milestones.length} 个关键节点 · 共 {milestoneModel.totalEvents} 次变更（点击节点聚焦当日明细）
          </span>
        </div>

        <div className="viz-timeline-controls">
          <div className="viz-timeline-legend" aria-label="演进动作图例">
            <span className="viz-legend-pair">
              <i className="viz-dot tone-verified" aria-hidden="true" />
              新增 {milestoneModel.actionCounts.ADD}
            </span>
            <span className="viz-legend-pair">
              <i className="viz-dot tone-navy" aria-hidden="true" />
              更新 {milestoneModel.actionCounts.UPDATE}
            </span>
            <span className="viz-legend-pair">
              <i className="viz-dot tone-disputed" aria-hidden="true" />
              争议 {milestoneModel.actionCounts.FLAG_DISPUTE}
            </span>
            <span className="viz-legend-pair">
              <i className="viz-dot tone-invalidated is-hollow" aria-hidden="true" />
              失效 {milestoneModel.actionCounts.INVALIDATE}
            </span>
          </div>
        </div>
      </div>

      {/* Slim inline Human / Agent / System Actor Composition Strip (Level 2 full library) */}
      {showActorBar && actorCounts.total > 0 && (
        <div className="viz-actor-strip is-slim" aria-label="人机操作主体构成">
          <span className="viz-actor-title">协作主体</span>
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
        <svg
          className="viz-timeline-svg"
          width={milestoneModel.totalWidth}
          height={SVG_HEIGHT}
          viewBox={`0 0 ${milestoneModel.totalWidth} ${SVG_HEIGHT}`}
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
          {milestoneModel.milestones.map((item, idx) =>
            item.showMonthTick && idx > 0 ? (
              <line
                key={`month-${item.fullDate}`}
                x1={Math.round((item.x + milestoneModel.milestones[idx - 1]!.x) / 2)}
                y1={RAIL_Y - 8}
                x2={Math.round((item.x + milestoneModel.milestones[idx - 1]!.x) / 2)}
                y2={RAIL_Y + 8}
                stroke="var(--border-hairline)"
                strokeWidth="1"
              />
            ) : null,
          )}

          {/* Historical playback cutoff rule (strictly <= as_of) */}
          {milestoneModel.cutoffX !== null && milestoneModel.cutoffLabel && (
            <g
              className="viz-timeline-cutoff"
              aria-label={`历史回放截止 ${milestoneModel.cutoffLabel}`}
            >
              <line
                x1={milestoneModel.cutoffX}
                y1={22}
                x2={milestoneModel.cutoffX}
                y2={SVG_HEIGHT - 10}
                stroke="var(--st-pending-fg)"
                strokeWidth="1.5"
                strokeDasharray="4 3"
              />
              <rect
                x={milestoneModel.cutoffX - 49}
                y={4}
                width={98}
                height={18}
                rx={9}
                fill="var(--st-pending-bg)"
                stroke="var(--st-pending-bd)"
                strokeWidth="1"
              />
              <text
                x={milestoneModel.cutoffX}
                y={16.5}
                textAnchor="middle"
                fontSize="10"
                fontWeight="600"
                fill="var(--st-pending-fg)"
              >
                截止 {milestoneModel.cutoffLabel}
              </text>
            </g>
          )}

          {/* One interactive milestone node per calendar date */}
          {milestoneModel.milestones.map((milestone) => {
            const isSelected = activeMilestone?.fullDate === milestone.fullDate;
            const isSingle = milestone.events.length === 1;
            const color = actionColorVar(milestone.dominantAction);
            const singleVer = isSingle
              ? milestone.primaryEvent.from_version
                ? `v${milestone.primaryEvent.from_version}→v${milestone.primaryEvent.to_version}`
                : `v${milestone.primaryEvent.to_version}`
              : `${milestone.events.length} 项`;
            const ariaLabel = isSingle
              ? `${milestone.fullDate} ${milestone.themeLabel} · ${EVENT_ACTION_LABELS[milestone.primaryEvent.action]}（${EVENT_SUBTYPE_LABELS[milestone.primaryEvent.subtype]}） ${singleVer}`
              : `${milestone.fullDate} ${milestone.themeLabel} · 共 ${milestone.events.length} 项变更（${milestone.summaryLabel}）`;
            const descKey = `date:${milestone.fullDate}`;

            return (
              <g
                key={milestone.fullDate}
                data-timeline-date={milestone.fullDate}
                className={`viz-timeline-node ${isSelected ? 'is-selected' : ''} ${!isSingle ? 'is-multi' : ''}`}
                role="button"
                tabIndex={0}
                aria-label={ariaLabel}
                aria-pressed={isSelected}
                aria-describedby={describedKey === descKey ? tooltipId : undefined}
                onClick={() => handleMilestoneClick(milestone)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleMilestoneClick(milestone);
                  }
                }}
                onMouseEnter={(e) => showMilestonePopover(e.currentTarget, milestone)}
                onFocus={(e) => showMilestonePopover(e.currentTarget, milestone)}
                onMouseLeave={clearPopover}
                onBlur={clearPopover}
              >
                {/* Generous click hit-box */}
                <rect x={milestone.x - 65} y={8} width={130} height={120} fill="transparent" />

                {/* Calendar date above node */}
                <text
                  x={milestone.x}
                  y={29}
                  textAnchor="middle"
                  fontSize="12"
                  fontWeight={isSelected ? '700' : '500'}
                  fill={isSelected ? 'var(--accent-ink)' : 'var(--text-secondary)'}
                  className="viz-svg-num"
                >
                  {milestone.dateLabel}
                </text>
                {isSingle && (
                  <text
                    x={milestone.x}
                    y={45}
                    textAnchor="middle"
                    fontSize="9.5"
                    fill={isSelected ? color : 'var(--text-faint)'}
                    className="viz-svg-num"
                  >
                    {singleVer}
                  </text>
                )}

                {/* Selection outer halo */}
                {isSelected && (
                  <circle
                    cx={milestone.x}
                    cy={RAIL_Y}
                    r={isSingle ? 12 : 17}
                    fill="var(--accent-slate-soft)"
                    stroke={color}
                    strokeWidth="1.4"
                    opacity={isSingle ? 1 : 0.72}
                  />
                )}

                {isSingle
                  ? renderSingleGlyph(
                      milestone.primaryEvent.action,
                      milestone.x,
                      RAIL_Y,
                      isSelected,
                    )
                  : renderMultiMilestoneGlyph(milestone, milestone.x, RAIL_Y, isSelected)}

                {/* Semantic business theme keyword below node */}
                <text
                  x={milestone.x}
                  y={105}
                  textAnchor="middle"
                  fontSize="12"
                  fontWeight={isSelected || milestone.hasAttention ? '600' : '500'}
                  fill={
                    milestone.hasAttention
                      ? 'var(--st-disputed-fg)'
                      : isSelected
                        ? 'var(--accent-ink)'
                        : 'var(--text-primary)'
                  }
                >
                  {truncateTheme(milestone.themeLabel, 9)}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {/* Day-Change Event Capsule Strip directly beneath the date milestone rail */}
      {showDayStrip && activeMilestone && (
        <div
          className="viz-timeline-day-strip"
          role="region"
          aria-label={`${activeMilestone.fullDate} 当日变更明细`}
        >
          <div className="viz-timeline-day-head">
            <span className="viz-timeline-day-title">
              <b>{activeMilestone.fullDate}</b> · {activeMilestone.themeLabel}（{activeMilestone.events.length} 项变更）
            </span>
            {selectedDate && onSelectDate && (
              <button
                type="button"
                className="link-button viz-day-reset-btn"
                onClick={() => onSelectDate(null)}
              >
                显示全部日期
              </button>
            )}
          </div>
          <div className="viz-timeline-day-pills">
            {activeMilestone.events.map((evt) => {
              const topicLabel = TOPIC_MAP[evt.topic_key]?.label ?? evt.topic_key;
              const verLabel = evt.from_version
                ? `v${evt.from_version}→v${evt.to_version}`
                : `v${evt.to_version}`;
              const isSelectedEvt = evt.event_id === activeEventId;
              return (
                <button
                  type="button"
                  key={`day-pill-${evt.event_id}`}
                  className={`viz-day-event-pill ${isSelectedEvt ? 'is-active' : ''}`}
                  aria-pressed={isSelectedEvt}
                  aria-label={`当日变更：${activeMilestone.fullDate} ${topicLabel} ${verLabel}`}
                  onClick={() => onSelectEvent(evt.event_id)}
                >
                  <i className={`viz-dot ${actionDotClass(evt.action)}`} aria-hidden="true" />
                  <span className="viz-day-pill-topic">{topicLabel}</span>
                  <span className="viz-day-pill-ver">{verLabel}</span>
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
