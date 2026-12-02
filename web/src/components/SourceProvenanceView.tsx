import type { SourceDocumentView, SourceSegmentView } from '../services/memory-client.js';
import { formatUtcDateLabel } from '../services/validation.js';

export type SourceKindFilter = 'all' | 'document' | 'context';

export interface SourceFilterResult {
  queryMatched: SourceDocumentView[];
  visibleSources: SourceDocumentView[];
  counts: {
    all: number;
    document: number;
    context: number;
  };
}

export function filterSourcesByQueryAndKind(
  sources: SourceDocumentView[],
  sourceQuery: string,
  sourceKindFilter: SourceKindFilter,
): SourceFilterResult {
  const trimmed = sourceQuery.trim().toLowerCase();
  const queryMatched = trimmed
    ? sources.filter((doc) => {
        const kindWord = doc.source_kind === 'context' ? '对话来源 对话 人工底稿' : '文档资料 文档';
        const segHay = doc.segments
          .map((seg) => `${seg.anchor} ${seg.title} ${seg.speaker_label ?? ''} ${seg.section ?? ''}`)
          .join(' ');
        const hay = `${doc.id} ${doc.title} ${doc.kind_label} ${kindWord} ${segHay}`.toLowerCase();
        return hay.includes(trimmed);
      })
    : sources;

  let docCount = 0;
  let ctxCount = 0;
  for (const doc of queryMatched) {
    if (doc.source_kind === 'context') ctxCount += 1;
    else docCount += 1;
  }

  const visibleSources =
    sourceKindFilter === 'all'
      ? queryMatched
      : queryMatched.filter((doc) => doc.source_kind === sourceKindFilter);

  return {
    queryMatched,
    visibleSources,
    counts: {
      all: queryMatched.length,
      document: docCount,
      context: ctxCount,
    },
  };
}

export function SourceKindTag({
  kind,
  compact = false,
}: {
  kind: SourceDocumentView['source_kind'];
  compact?: boolean;
}) {
  const isContext = kind === 'context';
  return (
    <span className={`source-kind-badge ${isContext ? 'is-context' : 'is-document'}`}>
      {isContext ? (compact ? '对话' : '对话来源') : compact ? '文档' : '文档资料'}
    </span>
  );
}

export function SourceKindFilterBar({
  counts,
  activeKind,
  onChange,
}: {
  counts: { all: number; document: number; context: number };
  activeKind: SourceKindFilter;
  onChange: (next: SourceKindFilter) => void;
}) {
  const options: readonly { key: SourceKindFilter; label: string; count: number }[] = [
    { key: 'all', label: '全部', count: counts.all },
    { key: 'document', label: '文档资料', count: counts.document },
    { key: 'context', label: '对话来源', count: counts.context },
  ];

  return (
    <div className="pill-filter-row" role="group" aria-label="来源类型筛选">
      {options.map((opt) => (
        <button
          type="button"
          key={opt.key}
          className={`pill-btn ${activeKind === opt.key ? 'active' : ''}`}
          aria-pressed={activeKind === opt.key}
          onClick={() => onChange(opt.key)}
        >
          {opt.label} ({opt.count})
        </button>
      ))}
    </div>
  );
}

export function SourceEmptyState({
  sourceKindFilter,
  hasQuery,
  onResetFilter,
}: {
  sourceKindFilter: SourceKindFilter;
  hasQuery: boolean;
  onResetFilter: () => void;
}) {
  const title = hasQuery
    ? '未找到匹配的出处来源'
    : sourceKindFilter === 'context'
      ? '暂无对话来源记录'
      : sourceKindFilter === 'document'
        ? '暂无文档资料来源'
        : '当前时点下暂无已归档出处';

  const description = hasQuery
    ? '请调整搜索关键词或切换来源类型筛选。'
    : sourceKindFilter === 'context'
      ? '当前企业在所选时点下尚无对话或人工底稿来源；可在对话中输入调研信息以自动沉淀，或切换查看文档资料。'
      : sourceKindFilter === 'document'
        ? '当前企业在所选时点下尚无已归档文档资料，可上传 PDF 预览或切换查看对话来源。'
        : '当前企业在所选历史时点下尚无可用来源记录。';

  return (
    <section className="panel-card empty-state" role="status">
      <b>{title}</b>
      <p className="muted-copy">{description}</p>
      {(hasQuery || sourceKindFilter !== 'all') && (
        <button type="button" className="link-button" onClick={onResetFilter}>
          {hasQuery ? '重置筛选' : '查看全部出处'}
        </button>
      )}
    </section>
  );
}

function resolveRoleLabel(seg: SourceSegmentView): string | null {
  if (seg.speaker_label) return seg.speaker_label;
  if (seg.role === 'user') return '用户调研输入';
  if (seg.role === 'assistant') return 'AI 辅助整理（非独立事实证据）';
  if (seg.role === 'tool') return '工具返回记录';
  if (seg.role === 'system') return '系统记录';
  return null;
}

export function SourceDetailCard({
  source,
  highlightedAnchor,
}: {
  source: SourceDocumentView;
  highlightedAnchor: string | null;
}) {
  const isContext = source.source_kind === 'context';
  const hasAssistantSegment = isContext && source.segments.some((seg) => seg.role === 'assistant');
  const dateLabel = isContext
    ? `记录时间：${formatUtcDateLabel(source.published_at ?? source.available_at, '时间未注明')}`
    : `发布日期：${formatUtcDateLabel(source.published_at)}`;

  return (
    <section className="panel-card detail-stack" aria-label="来源详情">
      <div className="source-detail-head">
        <div className="badge-row">
          <SourceKindTag kind={source.source_kind} />
          <span className="status-badge tone-unverified">{source.kind_label}</span>
          {source.report_period && (
            <span className="status-badge tone-unverified">报告期 {source.report_period}</span>
          )}
        </div>
        <h2 className="source-doc-title">
          {source.synthetic_note ? '【虚构材料】' : ''}
          {source.title}
        </h2>
        <div className="source-meta-row">
          <small className="muted-copy" title={source.published_at ?? source.available_at}>
            {dateLabel}
          </small>
          <small className="muted-copy">共 {source.segments.length} 条片段</small>
        </div>
        {source.synthetic_note && <small className="muted-copy">{source.synthetic_note}</small>}
        {isContext && (
          <p className="source-context-banner" role="note">
            {hasAssistantSegment
              ? '对话来源按发言角色区分：用户与人工底稿可作为记忆出处，AI 辅助回复仅作上下文参考，不单独构成事实依据。'
              : '对话与人工底稿来源：按发言角色与采集时间留痕，可与文档资料交叉印证。'}
          </p>
        )}
      </div>

      {source.segments.map((seg) => {
        const isAssistant = seg.role === 'assistant';
        const isContextUser = isContext && !isAssistant;
        const roleLabel = isContext ? resolveRoleLabel(seg) : seg.speaker_label ?? null;
        const segDate = formatUtcDateLabel(seg.available_at, '');
        const showAuxHint =
          isAssistant &&
          !(roleLabel && (roleLabel.includes('非事实证据') || roleLabel.includes('非独立')));

        const showSection = Boolean(seg.section && seg.section !== roleLabel);
        return (
          <article
            key={seg.anchor}
            className={`evidence-section ${highlightedAnchor === seg.anchor ? 'highlighted' : ''} ${
              isAssistant ? 'is-assistant' : isContextUser ? 'is-context-user' : ''
            }`}
          >
            <div className="badge-row">
              <span className="citation-code">{seg.anchor}</span>
              <b className="segment-title">{seg.title}</b>
              {roleLabel && (
                <span className={`status-badge ${isAssistant ? 'tone-unverified' : 'tone-verified'}`}>
                  {roleLabel}
                </span>
              )}
              {showAuxHint && <span className="status-badge tone-pending">仅作辅助上下文</span>}
            </div>
            {(seg.page !== null || showSection || segDate) && (
              <div className="segment-meta-row">
                {seg.page !== null && <small className="muted-copy">第 {seg.page} 页</small>}
                {showSection && <small className="muted-copy">{seg.section}</small>}
                {segDate && (
                  <small className="muted-copy" title={seg.available_at}>
                    {isContext ? `记录于 ${segDate}` : `生效于 ${segDate}`}
                  </small>
                )}
              </div>
            )}
            <blockquote>{seg.text}</blockquote>
          </article>
        );
      })}
    </section>
  );
}
