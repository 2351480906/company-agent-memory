import { useMemo } from 'react';
import type { CompanyProfileView } from '../../services/memory-client.js';
import {
  buildAsOfTimelineBarModel,
  getVisibleAsOfSelectOptions,
} from '../../services/viz-metrics.js';

/**
 * Horizontal milestone time-machine stepper for Level 2 historical as_of replay.
 * Strictly enforces historical isolation: when asOf !== null, both the horizontal track
 * and the synchronized <select> hide every preset after asOf (and neutralize the return-to-latest
 * option label so zero future dates, titles, or descriptions can leak into a historical cutoff).
 */
export function AsOfTimelineBar({
  profile,
  asOf,
  onChangeAsOf,
}: {
  profile: CompanyProfileView;
  asOf: string | null;
  onChangeAsOf: (next: string | null) => void;
}) {
  const nodes = useMemo(() => buildAsOfTimelineBarModel(profile, asOf), [profile, asOf]);
  const selectOptions = useMemo(
    () => getVisibleAsOfSelectOptions(profile.company.as_of_presets, asOf),
    [profile.company.as_of_presets, asOf],
  );
  const useHorizontalBar =
    nodes.length <= 6 && (asOf !== null ? nodes.length >= 1 : nodes.length >= 2);
  const activeIndex = Math.max(
    0,
    nodes.findIndex((n) => n.isActive),
  );
  const progressPct =
    nodes.length > 1 ? (activeIndex / (nodes.length - 1)) * 100 : 100;

  return (
    <div className={`asof-bar-shell ${asOf ? 'is-historical' : ''}`} aria-label="历史时点演进刻度">
      {useHorizontalBar ? (
        <>
          <div className="asof-bar-header">
            <span className="asof-bar-kicker">
              {asOf ? `历史快照回放中（截至 ${asOf.slice(0, 10)}）` : '时间节点回放'}
            </span>
            {asOf ? (
              <button
                type="button"
                className="link-button asof-bar-reset"
                onClick={() => onChangeAsOf(null)}
              >
                返回最新
              </button>
            ) : (
              <span className="asof-bar-hint">点击任意历史节点，整张简报同步回放至当时认知</span>
            )}
          </div>

          <div className="asof-track-wrap" role="group" aria-label="选择历史时间节点">
            <div className="asof-track-line" aria-hidden="true">
              <span className="asof-track-fill" style={{ width: `${progressPct}%` }} />
            </div>
            <div
              className="asof-track-nodes"
              style={{ gridTemplateColumns: `repeat(${nodes.length}, minmax(0, 1fr))` }}
            >
              {nodes.map((node, idx) => {
                const isPast = idx < activeIndex;
                const isFuture = idx > activeIndex;
                return (
                  <button
                    type="button"
                    key={node.value ?? 'latest'}
                    className={`asof-node-btn ${node.isActive ? 'is-active' : ''} ${isPast ? 'is-past' : ''} ${isFuture ? 'is-future' : ''} ${node.isLatest ? 'is-latest' : ''}`}
                    aria-pressed={node.isActive}
                    title={node.description || node.fullLabel}
                    onClick={() => onChangeAsOf(node.value)}
                  >
                    <span className="asof-node-dot" aria-hidden="true" />
                    <span className="asof-node-date">{node.dateLabel}</span>
                    <span className="asof-node-title">{node.shortTitle}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Synchronized native select using the exact same as_of-filtered option list */}
          <select
            className="asof-sr-select"
            aria-label="记忆库历史时间点"
            tabIndex={-1}
            value={asOf ?? ''}
            onChange={(e) => onChangeAsOf(e.target.value || null)}
          >
            {selectOptions.map((preset) => (
              <option key={preset.value ?? 'latest'} value={preset.value ?? ''}>
                {preset.label}
              </option>
            ))}
          </select>
        </>
      ) : (
        <div className="asof-fallback-row">
          <span className="asof-bar-kicker">
            {asOf ? `历史快照回放中（截至 ${asOf.slice(0, 10)}）` : '历史回放时点'}
          </span>
          <select
            className={`compact-asof-select ${asOf ? 'is-historical' : ''}`}
            aria-label="记忆库历史时间点"
            value={asOf ?? ''}
            onChange={(e) => onChangeAsOf(e.target.value || null)}
          >
            {selectOptions.map((preset) => (
              <option key={preset.value ?? 'latest'} value={preset.value ?? ''}>
                {preset.label}
              </option>
            ))}
          </select>
          {asOf && (
            <button type="button" className="link-button" onClick={() => onChangeAsOf(null)}>
              返回最新
            </button>
          )}
        </div>
      )}
    </div>
  );
}
