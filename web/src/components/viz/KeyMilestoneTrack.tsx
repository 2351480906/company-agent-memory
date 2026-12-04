import { useEffect, useId, useRef, useState } from 'react';
import type {
  KeyMilestoneStage,
  KeyMilestoneTrack,
  MilestoneStatusBadge,
} from '../../services/viz-metrics.js';
import { VizHoverPopover, type VizPopoverBadge, type VizPopoverData } from './VizHoverPopover.js';

function toPopoverBadgeTone(
  tone: MilestoneStatusBadge['tone'],
): NonNullable<VizPopoverBadge['tone']> {
  switch (tone) {
    case 'verified':
      return 'verified';
    case 'disputed':
      return 'disputed';
    case 'risk':
      return 'risk';
    case 'invalidated':
      return 'invalidated';
    case 'pending':
      return 'pending';
    case 'unverified':
      return 'unverified';
    default:
      return 'navy';
  }
}

function badgeClassOf(tone: MilestoneStatusBadge['tone']): string {
  switch (tone) {
    case 'verified':
      return 'tone-verified';
    case 'disputed':
      return 'tone-disputed';
    case 'risk':
      return 'tone-risk';
    case 'invalidated':
      return 'tone-invalidated';
    case 'pending':
      return 'tone-pending';
    case 'unverified':
      return 'tone-unverified';
    default:
      return 'tone-tracking';
  }
}

function stageGlyphSymbol(tone: KeyMilestoneStage['tone']): string {
  if (tone === 'completed') return '✓';
  if (tone === 'terminated' || tone === 'invalidated') return '×';
  if (tone === 'disputed' || tone === 'risk') return '!';
  if (tone === 'unverified') return '?';
  return '';
}

/**
 * Horizontal multi-version lifecycle stage rail preserving all 4 orthogonal status dimensions
 * (lifecycle, verification, risk, tracking) with full WAI-ARIA tablist keyboard navigation.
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
  const baseId = useId();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    setSelectedIdx(0);
    setPopover(null);
    setDescribedKey(null);
  }, [tracks]);

  if (tracks.length === 0) return null;

  const safeSelectedIdx = selectedIdx < tracks.length ? selectedIdx : 0;
  const activeTrack = tracks[safeSelectedIdx]!;
  const panelId = `${baseId}-panel`;
  const activeTabId = `${baseId}-tab-${safeSelectedIdx}`;

  const clearPopover = () => {
    setPopover(null);
    setDescribedKey(null);
  };

  const selectTab = (nextIdx: number, focusTab = false) => {
    clearPopover();
    setSelectedIdx(nextIdx);
    if (focusTab) {
      tabRefs.current[nextIdx]?.focus();
    }
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    if (tracks.length <= 1) return;
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') {
      nextIdx = (idx + 1) % tracks.length;
    } else if (e.key === 'ArrowLeft') {
      nextIdx = (idx - 1 + tracks.length) % tracks.length;
    } else if (e.key === 'Home') {
      nextIdx = 0;
    } else if (e.key === 'End') {
      nextIdx = tracks.length - 1;
    }
    if (nextIdx !== null) {
      e.preventDefault();
      selectTab(nextIdx, true);
    }
  };

  const openStagePopover = (el: Element, stage: KeyMilestoneStage) => {
    const key = `${activeTrack.memoryId}@v${stage.version}`;
    setDescribedKey(key);
    setPopover({
      anchorRect: el.getBoundingClientRect(),
      kicker: `${stage.fullDate} · v${stage.version}`,
      title: stage.stageLabel,
      badges: [
        { label: `v${stage.version}`, tone: 'navy' },
        ...stage.statusBadges.map((b) => ({
          label: b.label,
          tone: toPopoverBadgeTone(b.tone),
        })),
      ],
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
          <span className="badge-row" aria-label="当前四维状态">
            {activeTrack.currentStatusBadges.map((badge, bIdx) => (
              <span
                key={`${activeTrack.memoryId}-badge-${bIdx}-${badge.label}`}
                className={`status-badge ${badgeClassOf(badge.tone)}`}
              >
                {badge.label}
              </span>
            ))}
          </span>
        </div>

        {tracks.length > 1 && (
          <div className="milestone-track-tabs" role="tablist" aria-label="切换关键演进事项">
            {tracks.map((trk, idx) => {
              const isSelected = idx === safeSelectedIdx;
              return (
                <button
                  ref={(el) => {
                    tabRefs.current[idx] = el;
                  }}
                  type="button"
                  role="tab"
                  id={`${baseId}-tab-${idx}`}
                  key={trk.memoryId}
                  aria-selected={isSelected}
                  aria-controls={panelId}
                  tabIndex={isSelected ? 0 : -1}
                  className={`milestone-track-tab ${isSelected ? 'is-active' : ''}`}
                  onClick={() => selectTab(idx, false)}
                  onKeyDown={(e) => handleTabKeyDown(e, idx)}
                >
                  {trk.topicLabel}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div
        id={panelId}
        role={tracks.length > 1 ? 'tabpanel' : undefined}
        aria-labelledby={tracks.length > 1 ? activeTabId : undefined}
        className="milestone-steps-scroll"
      >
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
            const statusSummary = stage.statusBadges.map((b) => b.label).join('、');
            return (
              <li
                key={key}
                className={`milestone-step-item tone-${stage.tone} ${isFinal ? 'is-current' : ''}`}
              >
                {idx > 0 && <span className="milestone-step-connector" aria-hidden="true" />}
                <button
                  type="button"
                  className="milestone-step-btn"
                  aria-label={`${stage.fullDate} v${stage.version} ${stage.stageLabel}（${statusSummary}）`}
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
