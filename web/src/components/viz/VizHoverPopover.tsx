/**
 * Shared Swiss-minimalist Rice-Paper hover popover card for all workbench visualizations.
 * Enables 1-line minimalist chart nodes while revealing full impressions, diffs, and source
 * context immediately on hover/focus without obstructing pointer interactions.
 */

export interface VizPopoverBadge {
  label: string;
  tone?: 'navy' | 'verified' | 'disputed' | 'risk' | 'tracking' | 'invalidated' | 'synth';
}

export interface VizPopoverData {
  anchorRect: {
    left: number;
    right: number;
    top: number;
    bottom: number;
    width: number;
    height: number;
  };
  kicker?: string | undefined;
  title: string;
  badges?: VizPopoverBadge[] | undefined;
  summary?: string | undefined;
  diff?: { before?: string | null; after: string } | undefined;
  hint?: string | undefined;
}

export function VizHoverPopover({ data }: { data: VizPopoverData | null }) {
  if (!data) return null;

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const popWidth = 292;
  const centerX = data.anchorRect.left + data.anchorRect.width / 2;
  const clampedLeft = Math.max(12, Math.min(vw - popWidth - 12, Math.round(centerX - popWidth / 2)));
  const placeBelow = data.anchorRect.top < 176;
  const top = placeBelow ? Math.round(data.anchorRect.bottom + 8) : Math.round(data.anchorRect.top - 8);

  return (
    <div
      className={`viz-popover ${placeBelow ? 'is-below' : 'is-above'}`}
      role="tooltip"
      style={{
        left: `${clampedLeft}px`,
        top: `${top}px`,
        width: `${popWidth}px`,
      }}
    >
      {(data.kicker || (data.badges && data.badges.length > 0)) && (
        <div className="viz-popover-top">
          {data.kicker && <span className="viz-popover-kicker">{data.kicker}</span>}
          {data.badges && data.badges.length > 0 && (
            <span className="viz-popover-badges">
              {data.badges.map((b) => (
                <span key={b.label} className={`viz-pop-badge tone-${b.tone ?? 'navy'}`}>
                  {b.label}
                </span>
              ))}
            </span>
          )}
        </div>
      )}

      <div className="viz-popover-title">{data.title}</div>

      {data.summary && <p className="viz-popover-summary">{data.summary}</p>}

      {data.diff && (
        <div className="viz-popover-diff">
          {data.diff.before && (
            <div className="viz-popover-diff-line is-before">
              <span>原</span>
              <p>{data.diff.before}</p>
            </div>
          )}
          <div className="viz-popover-diff-line is-after">
            <span>新</span>
            <p>{data.diff.after}</p>
          </div>
        </div>
      )}

      {data.hint && <div className="viz-popover-hint">{data.hint}</div>}
    </div>
  );
}
