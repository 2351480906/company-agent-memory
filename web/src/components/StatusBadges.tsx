import type { MemoryRecordView, MemorySnapshotView } from '../services/memory-client.js';
import {
  CATEGORY_MAP,
  EVENT_ACTION_LABELS,
  EVENT_SUBTYPE_LABELS,
  isActiveRisk,
  LIFECYCLE_LABELS,
  RISK_LABELS,
  TOPIC_MAP,
  TRACKING_LABELS,
  VERIFICATION_LABELS,
  type EventAction,
  type EventSubtype,
} from '../services/taxonomy.js';
import { ChevronRightIcon } from './Icons.js';

/** Full 4-dimensional badges (used inside detail drawer & evolution diff where full auditability is needed). */
export function FourDimStatusBadges({
  snapshot,
  showCategory = false,
  showTopic = true,
}: {
  snapshot: MemorySnapshotView;
  showCategory?: boolean;
  showTopic?: boolean;
}) {
  const topicLabel = TOPIC_MAP[snapshot.topic_key]?.label ?? snapshot.topic_key;
  const catLabel = CATEGORY_MAP[snapshot.memory_category]?.shortLabel ?? snapshot.memory_category;

  return (
    <div className="badge-row">
      {showCategory && <span className="status-badge tone-category">{catLabel}</span>}
      {showTopic && <span className="status-badge tone-topic">{topicLabel}</span>}
      <span className={`status-badge tone-${snapshot.verification_status}`}>
        {VERIFICATION_LABELS[snapshot.verification_status]}
      </span>
      {snapshot.lifecycle_status === 'invalidated' && (
        <span className="status-badge tone-invalidated">{LIFECYCLE_LABELS.invalidated}</span>
      )}
      {snapshot.tracking_status && (
        <span className="status-badge tone-tracking">{TRACKING_LABELS[snapshot.tracking_status]}</span>
      )}
      {snapshot.risk_status && (
        <span
          className={`status-badge ${
            isActiveRisk(snapshot.memory_type, snapshot.risk_status) ? 'tone-risk' : 'tone-unverified'
          }`}
        >
          {RISK_LABELS[snapshot.risk_status]}
        </span>
      )}
    </div>
  );
}

/** High-signal exception-only badges for scannable list surfaces (verified normal rows show zero clutter). */
export function ExceptionBadges({ snapshot }: { snapshot: MemorySnapshotView }) {
  const activeRisk = isActiveRisk(snapshot.memory_type, snapshot.risk_status);
  return (
    <span className="badge-row" style={{ flexShrink: 0 }}>
      {snapshot.lifecycle_status === 'invalidated' && (
        <span className="status-badge tone-invalidated">已失效</span>
      )}
      {snapshot.verification_status === 'disputed' && (
        <span className="status-badge tone-disputed">争议</span>
      )}
      {activeRisk && <span className="status-badge tone-risk">风险</span>}
      {snapshot.verification_status === 'pending' && (
        <span className="status-badge tone-pending">待复核</span>
      )}
      {snapshot.verification_status === 'unverified' && (
        <span className="status-badge tone-unverified">未核实</span>
      )}
      {snapshot.tracking_status &&
        snapshot.tracking_status !== 'completed' &&
        snapshot.tracking_status !== 'terminated' && (
          <span className="status-badge tone-tracking">{TRACKING_LABELS[snapshot.tracking_status]}</span>
        )}
    </span>
  );
}

export function EventActionBadge({ action, subtype }: { action: EventAction; subtype: EventSubtype }) {
  const tone =
    action === 'ADD'
      ? 'tone-event-add'
      : action === 'FLAG_DISPUTE'
        ? 'tone-event-dispute'
        : action === 'INVALIDATE'
          ? 'tone-event-invalidate'
          : 'tone-event-update';
  return (
    <span className={`status-badge ${tone}`}>
      {EVENT_ACTION_LABELS[action]} · {EVENT_SUBTYPE_LABELS[subtype]}
    </span>
  );
}

/**
 * Minimalist, high-signal Memory Impression item:
 * - variant="tile": refined elevated card tile for the full-width Enterprise Memory Library (2-col grid)
 * - variant="row": clean 2-line stacked row for the narrow Right Memory Panel (prevents narrow text squashing)
 */
export function MemoryCard({
  record,
  onOpen,
  highlighted = false,
  variant = 'row',
}: {
  record: MemoryRecordView;
  onOpen: () => void;
  showCategory?: boolean;
  highlighted?: boolean;
  variant?: 'tile' | 'row';
}) {
  const snap = record.current;
  const topicLabel = TOPIC_MAP[snap.topic_key]?.label ?? snap.topic_key;
  const impression = snap.impression ?? snap.title;
  const activeRisk = isActiveRisk(snap.memory_type, snap.risk_status);

  const stateClasses = [
    highlighted ? 'is-highlighted' : '',
    snap.verification_status === 'disputed' ? 'is-disputed' : '',
    activeRisk ? 'is-risk' : '',
    snap.lifecycle_status === 'invalidated' ? 'is-invalidated' : '',
  ]
    .filter(Boolean)
    .join(' ');

  if (variant === 'tile') {
    return (
      <button type="button" className={`impression-tile ${stateClasses}`} onClick={onOpen}>
        <div className="impression-tile-top">
          <span className="impression-topic-tag">{topicLabel}</span>
          <div className="impression-tile-right">
            <ExceptionBadges snapshot={snap} />
            <span className="impression-tile-chev" aria-hidden="true">
              <ChevronRightIcon size={14} />
            </span>
          </div>
        </div>
        <p className="impression-tile-text">{impression}</p>
      </button>
    );
  }

  return (
    <button type="button" className={`memory-row-btn ${stateClasses}`} onClick={onOpen}>
      <div className="memory-row-head">
        <span className="memory-row-topic">{topicLabel}</span>
        <div className="memory-row-right">
          <ExceptionBadges snapshot={snap} />
          <span className="memory-row-chev" aria-hidden="true">
            <ChevronRightIcon size={14} />
          </span>
        </div>
      </div>
      <p className="memory-row-impression">{impression}</p>
    </button>
  );
}
