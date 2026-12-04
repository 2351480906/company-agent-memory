import type {
  MemoryRecordView,
  MemorySnapshotView,
  ResolvedAnchor,
} from '../../services/memory-client.js';
import {
  isActiveRisk,
  LIFECYCLE_LABELS,
  TOPIC_MAP,
  VERIFICATION_LABELS,
} from '../../services/taxonomy.js';

function snapshotDotTone(snap: MemorySnapshotView): string {
  if (snap.lifecycle_status === 'invalidated') return 'tone-invalidated is-hollow';
  if (snap.verification_status === 'disputed') return 'tone-disputed';
  if (isActiveRisk(snap.memory_type, snap.risk_status)) return 'tone-risk';
  if (snap.verification_status === 'pending') return 'tone-pending';
  if (snap.verification_status === 'unverified') return 'tone-unverified';
  return 'tone-verified';
}

/**
 * Compact single-memory local provenance & version status micro-chain rendered in MemoryDetailDrawer.
 * Lets analysts inspect in 2 seconds:
 *   1) Version evolution chain (v1 -> v2 -> v3 with verification/lifecycle states)
 *   2) Local 3-stage provenance flow: Sources [S1][S2] -> Viewed Snapshot -> Related Memories (<= as_of)
 */
export function MemoryMicroTraceChain({
  record,
  viewed,
  versionIndex,
  visibleRelated,
  resolveAnchor,
  onSelectVersion,
  onOpenAnchor,
  onOpenRelatedMemory,
}: {
  record: MemoryRecordView;
  viewed: MemorySnapshotView;
  versionIndex: number;
  visibleRelated: readonly MemoryRecordView[];
  resolveAnchor: (anchor: string) => ResolvedAnchor | undefined;
  onSelectVersion: (idx: number) => void;
  onOpenAnchor: (sourceId: string, anchor: string) => void;
  onOpenRelatedMemory?: ((memoryId: string) => void) | undefined;
}) {
  // Display chronological oldest -> newest while mapping clicks back to newest-first record.versions index
  const chronologicalVersions = record.versions
    .map((snap, originalIdx) => ({ snap, originalIdx }))
    .reverse();

  return (
    <section className="viz-drawer-chain" aria-label="单条记忆版本演进与局部溯源微链">
      {/* Row 1: Version State Evolution Chain */}
      <div className="viz-chain-ver-row">
        <span className="viz-chain-label">版本演化</span>
        <div className="viz-chain-ver-track" role="group" aria-label="版本状态微链">
          {chronologicalVersions.map(({ snap, originalIdx }, pos) => {
            const isSelected = originalIdx === versionIndex;
            const statusText =
              snap.lifecycle_status === 'invalidated'
                ? LIFECYCLE_LABELS.invalidated
                : VERIFICATION_LABELS[snap.verification_status];
            return (
              <span key={snap.version} className="viz-chain-ver-item">
                {pos > 0 && <span className="viz-chain-arrow" aria-hidden="true">→</span>}
                <button
                  type="button"
                  className={`viz-chain-ver-pill ${isSelected ? 'is-selected' : ''}`}
                  aria-label={`查看版本 v${snap.version}（${statusText}）`}
                  aria-pressed={isSelected}
                  title={`${snap.changed_at.slice(0, 10)} · ${statusText}\n${snap.change_reason}`}
                  onClick={() => onSelectVersion(originalIdx)}
                >
                  <i className={`viz-dot ${snapshotDotTone(snap)}`} aria-hidden="true" />
                  <span>v{snap.version}</span>
                  <small>{statusText}</small>
                </button>
              </span>
            );
          })}
        </div>
      </div>

      {/* Row 2: 3-Stage Local Provenance Flow */}
      <div className="viz-chain-flow">
        <div className="viz-chain-stage">
          <span className="viz-chain-stage-title">来源依据 ({viewed.source_refs.length})</span>
          <div className="viz-chain-chips">
            {viewed.source_refs.length > 0 ? (
              viewed.source_refs.map((binding) => {
                const resolved = resolveAnchor(binding.anchor);
                if (!resolved) {
                  return (
                    <span
                      key={`${binding.marker}-${binding.anchor}`}
                      className="viz-chain-chip is-muted"
                      title="当前历史时点下不可见"
                    >
                      {binding.marker}
                    </span>
                  );
                }
                return (
                  <button
                    type="button"
                    key={`${binding.marker}-${binding.anchor}`}
                    className="viz-chain-chip is-source"
                    title={`${resolved.source.title} · ${binding.anchor}`}
                    onClick={() => onOpenAnchor(resolved.source.id, binding.anchor)}
                  >
                    {binding.marker} {resolved.source.kind_label}
                  </button>
                );
              })
            ) : (
              <span className="viz-chain-empty">暂无来源</span>
            )}
          </div>
        </div>

        <span className="viz-chain-connector" aria-hidden="true">
          <svg width="20" height="14" viewBox="0 0 20 14">
            <path d="M1 7 H15 M11 3 L16 7 L11 11" fill="none" stroke="var(--accent-slate)" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>

        <div className="viz-chain-stage is-center">
          <span className="viz-chain-stage-title">当前查看</span>
          <div className="viz-chain-center-pill">
            <i className={`viz-dot ${snapshotDotTone(viewed)}`} aria-hidden="true" />
            <span>
              {TOPIC_MAP[viewed.topic_key]?.label ?? viewed.topic_key} · v{viewed.version}
            </span>
          </div>
        </div>

        <span className="viz-chain-connector" aria-hidden="true">
          <svg width="20" height="14" viewBox="0 0 20 14">
            <path d="M1 7 H15 M11 3 L16 7 L11 11" fill="none" stroke="var(--accent-slate)" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>

        <div className="viz-chain-stage">
          <span className="viz-chain-stage-title">关联记忆 ({visibleRelated.length})</span>
          <div className="viz-chain-chips">
            {visibleRelated.length > 0 ? (
              visibleRelated.slice(0, 4).map((rel) => {
                const relTopic = TOPIC_MAP[rel.current.topic_key]?.label ?? rel.current.topic_key;
                return (
                  <button
                    type="button"
                    key={rel.memory_id}
                    className="viz-chain-chip is-related"
                    disabled={!onOpenRelatedMemory}
                    title={`${relTopic} v${rel.current.version}：${rel.current.impression ?? rel.current.title}`}
                    onClick={() => onOpenRelatedMemory?.(rel.memory_id)}
                  >
                    <i className={`viz-dot ${snapshotDotTone(rel.current)}`} aria-hidden="true" />
                    <span>{relTopic}</span>
                  </button>
                );
              })
            ) : (
              <span className="viz-chain-empty">暂无关联</span>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
