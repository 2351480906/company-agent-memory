import { useEffect, useId, useState } from 'react';
import type { KeyMilestoneStage, KeyMilestoneTrack } from '../../services/viz-metrics.js';
import { VizHoverPopover, type VizPopoverBadge, type VizPopoverData } from './VizHoverPopover.js';

function stageBadgeTone(
  tone: KeyMilestoneStage['tone'],
): NonNullable<VizPopoverBadge['tone']> {
  switch (tone) {
    case 'completed':
      return 'verified';
    case 'disputed':
      return 'disputed';
    case 'terminated':
      return 'risk';
    case 'invalidated':
      return 'invalidated';
    default:
      return 'navy';
  }
}

function statusPillToneClass(tone: KeyMilestoneStage['tone']): string {
  switch (tone) {
    case 'completed':
      return 'tone-verified';
    case 'disputed':
      return 'tone-disputed';
    case 'terminated':
      return 'tone-risk';
    case 'invalidated':
      return 'tone-invalidated';
    case 'waiting':
      return 'tone-pending';
    default:
      return 'tone-tracking';
  }
}

function stageGlyphSymbol(tone: KeyMilestoneStage['tone']): string {
  if (tone === 'completed') return '✓';
  if (tone === 'terminated' || tone === 'invalidated') return '×';
  if (tone === 'disputed') return '!';
  return '';
}

/**
 * Horizontal multi-version lifecycle stage rail (e.g., IPO inquiry -> approval, 6-stage capacity
 * expansion -> 100% completed, 2-phase M&A -> terminated, fraud dispute -> invalidated).
 * Clicking any stage opens MemoryDetailDrawer directly on that exact historical version.
 */
export function KeyMilestoneTrackView({
  tracks,
  onOpenMemoryVersion,
}: {
  tracks: readonly KeyMilestoneTrack[];
  onOpenMemoryVersion: (memoryId: string, version: number) => void;
}) {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [popover, setPopover] = useState<VizPopoverData | null>(null);
  const [describedKey, setDescribedKey] = useState<string | null>(null);
  const tooltipId = useId();

  useEffect(() => {
    setSelectedIdx(0);
    setPopover(null);
    setDescribedKey(null);
  }, [tracks]);

  if (tracks.length === 0) return null;

  const activeTrack = tracks[selectedIdx] ?? tracks[0]!;

  const clearPopover = () => {
    setPopover(null);
    setDescribedKey(null);
  };

  const openStagePopover = (el: Element, stage: KeyMilestoneStage) => {
    const key = `${activeTrack.memoryId}@v${stage.version}`;
    setDescribedKey(key);
    setPopover({
      anchorRect: el.getBoundingClientRect(),
      kicker: `${stage.fullDate} · v${stage.version}`,
      title: stage.stageLabel,
      badges: [{ label: `v${stage.version}`, tone: stageBadgeTone(stage.tone) }],
      summary: stage.detailText,
      hint: '点击打开该版本快照与原文依据',
    });
  };

  return (
    <div
      className="milestone-track-box"
      aria-label="核心事项阶段演进轨"
      onMouseLeave={clearPopover}
    >
      <div className="milestone-track-head">
        <div className="milestone-track-title-row">
          <span className="milestone-track-kicker">演进脉络</span>
          <strong className="milestone-track-name">{activeTrack.title}</strong>
          <span className={`status-badge ${statusPillToneClass(activeTrack.currentTone)}`}>
            {activeTrack.currentStatusLabel}
          </span>
        </div>

        {tracks.length > 1 && (
          <div className="milestone-track-tabs" role="tablist" aria-label="切换关键演进事项">
            {tracks.map((trk, idx) => (
              <button
                type="button"
                role="tab"
                key={trk.memoryId}
                aria-selected={idx === selectedIdx}
                className={`milestone-track-tab ${idx === selectedIdx ? 'is-active' : ''}`}
                onClick={() => {
                  clearPopover();
                  setSelectedIdx(idx);
                }}
              >
                {trk.topicLabel}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="milestone-steps-scroll">
        <ol
          className="milestone-steps-list"
          style={{
            gridTemplateColumns: `repeat(${activeTrack.stages.length}, minmax(96px, 1fr))`,
          }}
        >
          {activeTrack.stages.map((stage, idx) => {
            const key = `${activeTrack.memoryId}@v${stage.version}`;
            const sym = stageGlyphSymbol(stage.tone);
            const isFinal = idx === activeTrack.stages.length - 1;
            return (
              <li
                key={key}
                className={`milestone-step-item tone-${stage.tone} ${isFinal ? 'is-current' : ''}`}
              >
                {idx > 0 && <span className="milestone-step-connector" aria-hidden="true" />}
                <button
                  type="button"
                  className="milestone-step-btn"
                  aria-label={`${stage.fullDate} v${stage.version} ${stage.stageLabel}`}
                  aria-describedby={describedKey === key ? tooltipId : undefined}
                  onMouseEnter={(e) => openStagePopover(e.currentTarget, stage)}
                  onFocus={(e) => openStagePopover(e.currentTarget, stage)}
                  onMouseLeave={clearPopover}
                  onBlur={clearPopover}
                  onClick={() => {
                    clearPopover();
                    onOpenMemoryVersion(activeTrack.memoryId, stage.version);
                  }}
                >
                  <span className="milestone-step-date">{stage.dateLabel}</span>
                  <span className="milestone-step-dot" aria-hidden="true">
                    {sym || `v${stage.version}`}
                  </span>
                  <span className="milestone-step-label">{stage.stageLabel}</span>
                </button>
              </li>
            );
          })}
        </ol>
      </div>

      <VizHoverPopover id={tooltipId} data={popover} />
    </div>
  );
}
