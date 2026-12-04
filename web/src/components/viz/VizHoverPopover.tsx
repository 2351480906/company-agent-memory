import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

/**
 * Shared Swiss-minimalist Rice-Paper hover & focus tooltip card for all workbench visualizations.
 * Enables 1-line minimalist chart nodes while revealing full impressions, diffs, and source
 * context on hover or keyboard focus, with measured 2D viewport clamping and max-height scrolling.
 */

export interface VizPopoverBadge {
  label: string;
  tone?: 'navy' | 'verified' | 'pending' | 'unverified' | 'disputed' | 'risk' | 'tracking' | 'invalidated' | 'synth';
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
  preferBelow?: boolean | undefined;
}

const POP_WIDTH = 292;
const VIEWPORT_MARGIN = 12;
const ANCHOR_GAP = 8;
const DEFAULT_FALLBACK_HEIGHT = 160;
const MAX_POPOVER_HEIGHT = 360;

export function computeClampedPopoverPosition(
  anchorRect: VizPopoverData['anchorRect'],
  viewport: { width: number; height: number },
  measuredHeight: number,
  preferBelow = false,
): {
  left: number;
  top: number;
  width: number;
  maxHeight: number;
  placement: 'above' | 'below';
} {
  const vw = viewport.width > 0 ? viewport.width : 1280;
  const vh = viewport.height > 0 ? viewport.height : 800;
  const margin = Math.min(VIEWPORT_MARGIN, Math.max(4, Math.floor(Math.min(vw, vh) * 0.04)));
  const gap = Math.min(ANCHOR_GAP, Math.max(4, Math.floor(vh * 0.03)));
  const width = Math.max(1, Math.min(POP_WIDTH, vw - margin * 2));

  const centerX = anchorRect.left + anchorRect.width / 2;
  const maxLeft = Math.max(margin, vw - width - margin);
  const left = Math.max(margin, Math.min(maxLeft, Math.round(centerX - width / 2)));

  const spaceAbove = Math.max(0, anchorRect.top - margin);
  const spaceBelow = Math.max(0, vh - anchorRect.bottom - margin);
  const naturalHeight = Math.max(48, measuredHeight || DEFAULT_FALLBACK_HEIGHT);

  let placement: 'above' | 'below';
  if (preferBelow && spaceBelow >= naturalHeight + gap) {
    placement = 'below';
  } else if (spaceAbove >= naturalHeight + gap) {
    placement = 'above';
  } else if (spaceBelow >= naturalHeight + gap) {
    placement = 'below';
  } else {
    placement = spaceBelow >= spaceAbove ? 'below' : 'above';
  }

  const availableOnSide = placement === 'below' ? spaceBelow : spaceAbove;
  const maxAllowedInViewport = Math.max(1, vh - margin * 2);
  const sideBudget = Math.max(
    Math.min(120, maxAllowedInViewport),
    Math.floor(availableOnSide - gap),
  );
  const maxHeight = Math.min(MAX_POPOVER_HEIGHT, maxAllowedInViewport, sideBudget);
  const effectiveHeight = Math.min(naturalHeight, maxHeight);

  const rawTop =
    placement === 'below'
      ? Math.round(anchorRect.bottom + gap)
      : Math.round(anchorRect.top - effectiveHeight - gap);

  const maxTop = Math.max(margin, vh - effectiveHeight - margin);
  const top = Math.max(margin, Math.min(maxTop, rawTop));

  return { left, top, width, maxHeight, placement };
}

export function VizHoverPopover({
  id,
  data,
}: {
  id?: string | undefined;
  data: VizPopoverData | null;
}) {
  const popRef = useRef<HTMLDivElement>(null);
  const [measuredHeight, setMeasuredHeight] = useState(DEFAULT_FALLBACK_HEIGHT);
  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 800,
  }));

  const measureSelf = useCallback(() => {
    const el = popRef.current;
    if (!el) return;
    const h = el.scrollHeight || el.offsetHeight || el.getBoundingClientRect().height;
    if (h > 0) {
      setMeasuredHeight((prev) => (Math.abs(prev - h) > 1 ? Math.ceil(h) : prev));
    }
  }, []);

  useLayoutEffect(() => {
    if (!data) return;
    measureSelf();
  }, [data, measureSelf]);

  useEffect(() => {
    if (!data || typeof window === 'undefined') return;
    const onResize = () => {
      setViewport({ width: window.innerWidth, height: window.innerHeight });
      measureSelf();
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [data, measureSelf]);

  if (!data) return null;

  const pos = computeClampedPopoverPosition(
    data.anchorRect,
    viewport,
    measuredHeight,
    Boolean(data.preferBelow),
  );

  return (
    <div
      ref={popRef}
      id={id}
      className={`viz-popover is-${pos.placement}`}
      data-placement={pos.placement}
      role="tooltip"
      style={{
        left: `${pos.left}px`,
        top: `${pos.top}px`,
        width: `${pos.width}px`,
        maxHeight: `${pos.maxHeight}px`,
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
