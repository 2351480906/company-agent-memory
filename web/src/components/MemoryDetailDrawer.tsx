import { Fragment, useEffect, useRef, useState } from 'react';
import type { MemoryRecordView, ResolvedAnchor } from '../services/memory-client.js';
import type { ManualEditIntent, ManualMemoryEditInput } from '../services/chat-types.js';
import {
  CATEGORY_MAP,
  isActiveRisk,
  LIFECYCLE_LABELS,
  MEMORY_TYPE_LABELS,
  RISK_LABELS,
  TOPIC_MAP,
  TRACKING_LABELS,
  VERIFICATION_LABELS,
  type RiskStatus,
  type TrackingStatus,
  type VerificationStatus,
} from '../services/taxonomy.js';
import { resolveRelatedMemoryRecords } from '../services/viz-metrics.js';
import { isFictionalSourceNote } from '../services/simulation-loader.js';
import { formatMemoryBusinessTime, validateMemoryEditContent } from '../services/validation.js';
import { ChevronRightIcon, CloseIcon, EditIcon, ExternalLinkIcon } from './Icons.js';
import { FourDimStatusBadges } from './StatusBadges.js';
import { MemoryMicroTraceChain } from './viz/MemoryMicroTraceChain.js';

export function MemoryDetailDrawer({
  companyId,
  record,
  relatedRecords = [],
  readWarning = null,
  versionIndex,
  asOf,
  resolveAnchor,
  onSelectVersion,
  onClose,
  onOpenAnchor,
  onOpenRelatedMemory,
  onCompareEvents,
  onSaveEdit,
  readOnly = false,
}: {
  companyId: string;
  record: MemoryRecordView;
  relatedRecords?: readonly MemoryRecordView[];
  readWarning?: string | null;
  versionIndex: number;
  asOf: string | null;
  resolveAnchor: (anchor: string) => ResolvedAnchor | undefined;
  onSelectVersion: (idx: number) => void;
  onClose: () => void;
  onOpenAnchor: (sourceId: string, anchor: string) => void;
  onOpenRelatedMemory?: ((memoryId: string) => void) | undefined;
  onCompareEvents: (memoryId: string) => void;
  onSaveEdit: (input: ManualMemoryEditInput) => Promise<string | null> | void;
  readOnly?: boolean;
}) {
  const dialogRef = useRef<HTMLElement>(null);
  const lastFocusRef = useRef<HTMLElement | null>(null);
  const viewed = record.versions[versionIndex] ?? record.current;

  const [editing, setEditing] = useState(false);
  const [editIntent, setEditIntent] = useState<ManualEditIntent>('refine');
  const [editTitle, setEditTitle] = useState(viewed.title);
  const [editImpression, setEditImpression] = useState(viewed.impression ?? viewed.title);
  const [editBody, setEditBody] = useState(viewed.body);
  const [editStatus, setEditStatus] = useState<VerificationStatus>(viewed.verification_status);
  const [editTrackingStatus, setEditTrackingStatus] = useState<TrackingStatus | null>(viewed.tracking_status);
  const [editRiskStatus, setEditRiskStatus] = useState<RiskStatus | null>(viewed.risk_status);
  const [editReason, setEditReason] = useState('');
  const [editWarning, setEditWarning] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setEditing(false);
    setEditIntent('refine');
    setEditTitle(viewed.title);
    setEditImpression(viewed.impression ?? viewed.title);
    setEditBody(viewed.body);
    setEditStatus(viewed.verification_status);
    setEditTrackingStatus(viewed.tracking_status);
    setEditRiskStatus(viewed.risk_status);
    setEditReason('');
    setEditWarning('');
    setSaving(false);
  }, [record.memory_id, viewed.version]);

  useEffect(() => {
    lastFocusRef.current = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialogRef.current?.focus();
    return () => {
      document.body.style.overflow = prevOverflow;
      lastFocusRef.current?.focus();
    };
  }, [record.memory_id]);

  // Invalidated memories are immutable archives and cannot be modified via ordinary edit entry
  const canEdit = !readOnly && versionIndex === 0 && asOf === null && viewed.lifecycle_status !== 'invalidated';
  const businessTime = formatMemoryBusinessTime(viewed);
  const visibleRelated = resolveRelatedMemoryRecords(viewed, relatedRecords, asOf);

  const renderBodyWithClickableSources = (body: string) => {
    const tokens = body.split(/(\[S\d+\])/g);
    return tokens.map((tok, idx) => {
      const m = tok.match(/^\[S(\d+)\]$/);
      if (!m) return <Fragment key={idx}>{tok}</Fragment>;
      const refIdx = Number(m[1]) - 1;
      const binding = viewed.source_refs[refIdx];
      const resolved = binding ? resolveAnchor(binding.anchor) : undefined;
      if (!binding || !resolved) {
        return (
          <span key={idx} className="inline-source-sup is-static" title="当前截止时点下该来源不可用">
            {tok}
          </span>
        );
      }
      const syntheticPrefix = isFictionalSourceNote(resolved.source.synthetic_note) ? '【虚构材料】' : '';
      return (
        <button
          type="button"
          key={idx}
          className="inline-source-sup"
          title={`跳转原文：${syntheticPrefix}${resolved.source.title} · ${binding.anchor}`}
          onClick={() => onOpenAnchor(resolved.source.id, binding.anchor)}
        >
          {tok}
        </button>
      );
    });
  };

  return (
    <div
      className="backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <aside
        className="drawer"
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="memory-drawer-title"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onClose();
          if (event.key === 'Tab') {
            const controls = Array.from(
              dialogRef.current?.querySelectorAll<HTMLElement>(
                'button, a[href], select, input, textarea, [tabindex="0"]',
              ) ?? [],
            );
            const first = controls[0];
            const last = controls[controls.length - 1];
            if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) {
              event.preventDefault();
              last?.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first?.focus();
            }
          }
        }}
      >
        <header className="drawer-header">
          <div>
            <small>
              {viewed.memory_id} · {CATEGORY_MAP[viewed.memory_category].label} ·{' '}
              {TOPIC_MAP[viewed.topic_key]?.label ?? viewed.topic_key}
            </small>
            <h3 id="memory-drawer-title">{viewed.title}</h3>
          </div>
          <button type="button" className="drawer-close" aria-label="关闭记忆详情" onClick={onClose}>
            <CloseIcon size={15} />
          </button>
        </header>

        <div className="drawer-content">
          {readWarning && <div className="edit-warning" role="status">{readWarning}</div>}
          <div className="drawer-section-head">
            <FourDimStatusBadges snapshot={viewed} showCategory={false} showTopic={false} />
            {canEdit && !editing && (
              <button type="button" className="outline-button" onClick={() => setEditing(true)}>
                <EditIcon size={13} />
                <span>修订 / 核验</span>
              </button>
            )}
          </div>

          {viewed.lifecycle_status === 'invalidated' && (
            <div className="historical-banner" role="note">
              <span>该记忆已标记失效，仅保留历史版本供审计回溯，不可直接修订。</span>
            </div>
          )}

          {editing ? (
            <form
              className="edit-form"
              onSubmit={async (event) => {
                event.preventDefault();
                const validation = validateMemoryEditContent(editBody, viewed.source_refs.length);
                if (!validation.ok) {
                  setEditWarning(validation.error ?? '记忆正文校验未通过。');
                  return;
                }
                const elevatingToVerified =
                  editStatus === 'verified' && viewed.verification_status !== 'verified';
                const trimmedReason = editReason.trim();
                if (elevatingToVerified && trimmedReason.length < 4) {
                  setEditWarning('将核验状态提升为「已核实」必须填写至少 4 字的人工核验依据说明。');
                  return;
                }
                if (editIntent === 'correct' && trimmedReason.length < 4) {
                  setEditWarning('执行「口径纠错」必须填写至少 4 字的可靠更正依据说明。');
                  return;
                }
                const submittedTrackingStatus =
                  viewed.memory_category === 'tracking_issue' && editIntent === 'status_change'
                    ? editTrackingStatus
                    : viewed.tracking_status;
                const submittedRiskStatus =
                  viewed.memory_type === 'risk' && editIntent === 'status_change'
                    ? editRiskStatus
                    : viewed.risk_status;
                if (
                  editIntent === 'status_change' &&
                  submittedTrackingStatus === viewed.tracking_status &&
                  submittedRiskStatus === viewed.risk_status
                ) {
                  setEditWarning('选择「跟踪或风险状态推进」时，跟踪状态或风险状态须至少有一项发生实际变更。');
                  return;
                }
                setEditWarning('');
                setSaving(true);
                try {
                  const errMsg = await onSaveEdit({
                    company_id: companyId,
                    memory_id: record.memory_id,
                    expected_version: viewed.version,
                    edit_intent: editIntent,
                    title: editTitle,
                    impression: editImpression,
                    body: editBody,
                    verification_status: editStatus,
                    tracking_status: submittedTrackingStatus,
                    risk_status: submittedRiskStatus,
                    change_reason: trimmedReason || '人工审阅补充与完善并生成不可变新版本',
                  });
                  if (errMsg) {
                    setEditWarning(errMsg);
                  } else {
                    setEditing(false);
                  }
                } catch (err) {
                  setEditWarning(
                    err instanceof Error ? `保存修订异常：${err.message}` : '保存修订异常，请稍后重试。',
                  );
                } finally {
                  setSaving(false);
                }
              }}
            >
              <div className="section-kicker">
                人工修订 · 保存为新版本 v{viewed.version + 1}（保留旧快照）
              </div>
              <label>
                修订类型（审计口径）
                <select
                  aria-label="编辑修订类型"
                  value={editIntent}
                  onChange={(e) => {
                    const nextIntent = e.target.value as ManualEditIntent;
                    setEditIntent(nextIntent);
                    if (nextIntent !== 'status_change') {
                      setEditTrackingStatus(viewed.tracking_status);
                      setEditRiskStatus(viewed.risk_status);
                    }
                    setEditWarning('');
                  }}
                >
                  <option value="refine">补充与完善（默认）</option>
                  <option value="correct">依据新材料纠错（须填写更正依据）</option>
                  {viewed.memory_category === 'tracking_issue' && (
                    <option value="status_change">跟踪或风险状态推进</option>
                  )}
                </select>
              </label>
              <label>
                记忆标题
                <input
                  aria-label="编辑记忆标题"
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                />
              </label>
              <label>
                一句话印象（列表摘要）
                <input
                  aria-label="编辑一句话印象"
                  value={editImpression}
                  onChange={(e) => setEditImpression(e.target.value)}
                />
              </label>
              <label>
                记忆正文（有效规范标记：[S1]–[S{viewed.source_refs.length}]，不可以 --- 开头）
                <textarea
                  aria-label="编辑记忆正文"
                  rows={4}
                  value={editBody}
                  onChange={(e) => {
                    setEditBody(e.target.value);
                    setEditWarning('');
                  }}
                />
              </label>
              {editWarning && (
                <div className="edit-warning" role="alert">
                  {editWarning}
                </div>
              )}
              {viewed.memory_category === 'tracking_issue' && editIntent === 'status_change' && (
                <>
                  <label>
                    跟踪状态
                    <select
                      aria-label="编辑跟踪状态"
                      value={editTrackingStatus ?? ''}
                      onChange={(e) =>
                        setEditTrackingStatus((e.target.value || null) as TrackingStatus | null)
                      }
                    >
                      {Object.entries(TRACKING_LABELS).map(([k, label]) => (
                        <option key={k} value={k}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  {viewed.memory_type === 'risk' && (
                    <label>
                      风险状态
                      <select
                        aria-label="编辑风险状态"
                        value={editRiskStatus ?? ''}
                        onChange={(e) =>
                          setEditRiskStatus((e.target.value || null) as RiskStatus | null)
                        }
                      >
                        <option value="">待补充</option>
                        {Object.entries(RISK_LABELS).map(([k, label]) => (
                          <option key={k} value={k}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </>
              )}
              <label>
                核验状态
                <select
                  aria-label="编辑核验状态"
                  value={editStatus}
                  onChange={(e) => {
                    setEditStatus(e.target.value as VerificationStatus);
                    setEditWarning('');
                  }}
                >
                  {Object.entries(VERIFICATION_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                变更与核验依据说明
                <input
                  aria-label="编辑变更说明"
                  placeholder={
                    editStatus === 'verified' && viewed.verification_status !== 'verified'
                      ? '必填：说明核验所依据的原始材料或复核结论（至少 4 字）'
                      : '说明修订或核验理由'
                  }
                  value={editReason}
                  onChange={(e) => {
                    setEditReason(e.target.value);
                    setEditWarning('');
                  }}
                />
              </label>
              <div className="badge-row" style={{ justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="outline-button"
                  disabled={saving}
                  onClick={() => setEditing(false)}
                >
                  取消
                </button>
                <button type="submit" className="primary-button" disabled={saving}>
                  {saving ? '保存中…' : `保存为 v${viewed.version + 1}`}
                </button>
              </div>
            </form>
          ) : (
            <>
              <MemoryMicroTraceChain
                record={record}
                viewed={viewed}
                versionIndex={versionIndex}
                visibleRelated={visibleRelated}
                resolveAnchor={resolveAnchor}
                onSelectVersion={onSelectVersion}
                onOpenAnchor={onOpenAnchor}
                onOpenRelatedMemory={onOpenRelatedMemory}
              />
              <p className="memory-card-body">{renderBodyWithClickableSources(viewed.body)}</p>
            </>
          )}

          <div className="meta-grid">
            <div className="meta-cell">
              <small>查看版本</small>
              <b>
                v{viewed.version}
                {versionIndex === 0 ? ' · 当前最新' : ' · 历史快照'}
              </b>
            </div>
            <div className="meta-cell">
              <small>版本发布时间</small>
              <b title={viewed.changed_at}>{viewed.changed_at.slice(0, 10)}</b>
            </div>
            <div className="meta-cell">
              <small>记忆类型</small>
              <b>{MEMORY_TYPE_LABELS[viewed.memory_type]}</b>
            </div>
            <div className="meta-cell">
              <small>生命周期 / 核验</small>
              <b>
                {LIFECYCLE_LABELS[viewed.lifecycle_status]} / {VERIFICATION_LABELS[viewed.verification_status]}
              </b>
            </div>
            <div className="meta-cell">
              <small>跟踪 / 风险</small>
              <b>
                {viewed.tracking_status ? TRACKING_LABELS[viewed.tracking_status] : '不适用'}
                {viewed.risk_status ? ` · ${RISK_LABELS[viewed.risk_status]}` : ''}
              </b>
            </div>
            <div className="meta-cell">
              <small>{businessTime.label}</small>
              <b>{businessTime.value}</b>
            </div>
          </div>

          {viewed.competing_hypotheses && viewed.competing_hypotheses.length > 0 && (
            <div className="hypothesis-panel">
              <div className="drawer-section-head">
                <b className="hypothesis-title">待验证风险假设（保留提出主体）</b>
              </div>
              {viewed.competing_hypotheses.map((hyp) => (
                <div key={hyp.id} className="hypothesis-card">
                  <div className="badge-row">
                    <span className="status-badge tone-unverified">{hyp.proponent}</span>
                    <span className="status-badge tone-pending">{hyp.status}</span>
                  </div>
                  <p className="hypothesis-copy">{hyp.summary}</p>
                </div>
              ))}
            </div>
          )}

          <div className="drawer-section">
            <div className="drawer-section-head">
              <b className="drawer-section-title">来源依据</b>
              <small className="muted-copy">{viewed.source_refs.length} 处引用</small>
            </div>
            {viewed.source_refs.map((binding) => {
              const resolved = resolveAnchor(binding.anchor);
              if (!resolved) {
                return (
                  <div key={`${binding.marker}-${binding.anchor}`} className="evidence-row is-unavailable">
                    <span className="citation-code">{binding.marker}</span>
                    <div className="evidence-row-copy">
                      <b>来源锚点 {binding.anchor}（当前历史时点下不可见）</b>
                      <small>受历史截止时点保护，不回溯晚于截止时点的来源片段。</small>
                    </div>
                  </div>
                );
              }
              return (
                <button
                  type="button"
                  key={`${binding.marker}-${binding.anchor}`}
                  className="evidence-row"
                  title={resolved.source.synthetic_note || undefined}
                  onClick={() => onOpenAnchor(resolved.source.id, binding.anchor)}
                >
                  <span className="citation-code">{binding.marker}</span>
                  <div className="evidence-row-copy">
                    <b>
                      {isFictionalSourceNote(resolved.source.synthetic_note) ? '【虚构材料】' : ''}
                      {resolved.source.title}（{resolved.source.kind_label}）
                    </b>
                    <small>
                      {binding.anchor} · {resolved.segment.title}
                    </small>
                  </div>
                  <span className="evidence-row-icon" aria-hidden="true">
                    <ExternalLinkIcon size={13} />
                  </span>
                </button>
              );
            })}
          </div>

          {visibleRelated.length > 0 && (
            <div className="drawer-section" aria-label="关联记忆">
              <div className="drawer-section-head">
                <b className="drawer-section-title">关联记忆</b>
                <small className="muted-copy">{visibleRelated.length} 条关联</small>
              </div>
              <div className="drawer-related-list">
                {visibleRelated.map((rel) => {
                  const snap = rel.current;
                  const relTopic = TOPIC_MAP[snap.topic_key]?.label ?? snap.topic_key;
                  const relActiveRisk = isActiveRisk(snap.memory_type, snap.risk_status);
                  return (
                    <button
                      type="button"
                      key={rel.memory_id}
                      className="drawer-related-chip"
                      disabled={!onOpenRelatedMemory}
                      onClick={() => onOpenRelatedMemory?.(rel.memory_id)}
                    >
                      <div className="drawer-related-main">
                        <div className="drawer-related-top">
                          <span className="drawer-related-topic">{relTopic}</span>
                          <span className="viz-trace-ver">v{snap.version}</span>
                          {snap.lifecycle_status === 'invalidated' && (
                            <span className="status-badge tone-invalidated">已失效</span>
                          )}
                          {snap.verification_status === 'disputed' && (
                            <span className="status-badge tone-disputed">争议</span>
                          )}
                          {relActiveRisk && <span className="status-badge tone-risk">风险</span>}
                          {snap.verification_status === 'pending' && (
                            <span className="status-badge tone-pending">待复核</span>
                          )}
                        </div>
                        <span className="drawer-related-copy">{snap.impression ?? snap.title}</span>
                      </div>
                      <ChevronRightIcon size={13} />
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="drawer-section">
            <div className="drawer-section-head">
              <b className="drawer-section-title">版本历史</b>
              <small className="muted-copy">{record.versions.length} 个快照</small>
            </div>
            {record.versions.map((snap, idx) => (
              <button
                type="button"
                key={snap.version}
                className={`history-button ${idx === versionIndex ? 'is-selected' : ''}`}
                onClick={() => onSelectVersion(idx)}
              >
                <div className="drawer-section-head">
                  <b>
                    v{snap.version}
                    {idx === 0 ? ' · 当前' : ' · 历史'}
                  </b>
                  <small>
                    {snap.changed_at.slice(0, 10)} · {VERIFICATION_LABELS[snap.verification_status]}
                  </small>
                </div>
                <p>{snap.change_reason}</p>
              </button>
            ))}
          </div>
        </div>

        <footer className="drawer-footer">
          <span>{readOnly ? '只读查看正式记忆及其历史版本' : '修订仅追加不可变新版本，历史快照完整保留'}</span>
          {record.versions.length > 1 && (
            <button type="button" className="primary-button" onClick={() => onCompareEvents(record.memory_id)}>
              <span>在版本演进中对比</span>
              <ChevronRightIcon size={13} />
            </button>
          )}
        </footer>
      </aside>
    </div>
  );
}
