import type { SourceDocumentView, SourceSegmentView } from '../services/memory-client.js';
import { isFictionalSourceNote } from '../services/simulation-loader.js';
import { formatUtcDateLabel, isTimestampAtOrBefore } from '../services/validation.js';

export type SourceKindFilter = 'all' | 'document' | 'context';

export interface SourceFilterResult {
  queryMatched: SourceDocumentView[];
  visibleSources: SourceDocumentView[];
  invalidSourceCount: number;
  counts: {
    all: number;
    document: number;
    context: number;
  };
}

export function isKnownSourceKind(kind: unknown): kind is 'document' | 'context' {
  return kind === 'document' || kind === 'context';
}

export function filterSourcesByQueryAndKind(
  sources: SourceDocumentView[],
  sourceQuery: string,
  sourceKindFilter: SourceKindFilter,
): SourceFilterResult {
  let invalidSourceCount = 0;
  const validSources: SourceDocumentView[] = [];
  for (const doc of sources) {
    if (isKnownSourceKind(doc.source_kind)) {
      validSources.push(doc);
    } else {
      invalidSourceCount += 1;
    }
  }

  const trimmed = sourceQuery.trim().toLowerCase();
  const queryMatched = trimmed
    ? validSources.filter((doc) => {
        const kindWord = doc.source_kind === 'context' ? '对话来源 对话 人工底稿' : '文档资料 文档';
        const segHay = doc.segments
          .map((seg) => `${seg.anchor} ${seg.title} ${seg.speaker_label ?? ''} ${seg.section ?? ''}`)
          .join(' ');
        const hay = `${doc.id} ${doc.title} ${doc.kind_label} ${kindWord} ${segHay}`.toLowerCase();
        return hay.includes(trimmed);
      })
    : validSources;

  let docCount = 0;
  let ctxCount = 0;
  for (const doc of queryMatched) {
    if (doc.source_kind === 'context') ctxCount += 1;
    else if (doc.source_kind === 'document') docCount += 1;
  }

  const visibleSources =
    sourceKindFilter === 'all'
      ? queryMatched
      : queryMatched.filter((doc) => doc.source_kind === sourceKindFilter);

  return {
    queryMatched,
    visibleSources,
    invalidSourceCount,
    counts: {
      all: docCount + ctxCount,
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
  if (kind === 'context') {
    return (
      <span className="source-kind-badge is-context">
        {compact ? '对话' : '对话来源'}
      </span>
    );
  }
  if (kind === 'document') {
    return (
      <span className="source-kind-badge is-document">
        {compact ? '文档' : '文档资料'}
      </span>
    );
  }
  return <span className="source-kind-badge is-unknown">异常来源</span>;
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

export function InvalidSourceKindNotice({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <div className="edit-warning" role="alert">
      检测到 {count} 条未识别类型的来源记录，已拒绝归类展示，请核查上游数据源映射。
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

interface StructuredRoleMeta {
  kind: 'user' | 'assistant' | 'system' | 'tool' | 'unknown';
  roleBadgeText: string;
  roleBadgeClass: string;
  cardClass: string;
}

/**
 * Classifies context segment trust strictly by structural `role` (never overridden by free-text `speaker_label`).
 */
function classifyContextRole(role: SourceSegmentView['role']): StructuredRoleMeta {
  switch (role) {
    case 'user':
      return {
        kind: 'user',
        roleBadgeText: '用户 / 人工记录',
        roleBadgeClass: 'source-role-badge is-role-user',
        cardClass: 'is-context-user',
      };
    case 'assistant':
      return {
        kind: 'assistant',
        roleBadgeText: 'AI 辅助整理（非独立事实证据）',
        roleBadgeClass: 'source-role-badge is-role-assistant',
        cardClass: 'is-assistant',
      };
    case 'system':
      return {
        kind: 'system',
        roleBadgeText: '系统记录（非人工证据）',
        roleBadgeClass: 'source-role-badge is-role-neutral',
        cardClass: 'is-context-neutral',
      };
    case 'tool':
      return {
        kind: 'tool',
        roleBadgeText: '工具返回（非人工证据）',
        roleBadgeClass: 'source-role-badge is-role-neutral',
        cardClass: 'is-context-neutral',
      };
    default:
      return {
        kind: 'unknown',
        roleBadgeText: '未识别角色来源（未授予人工信任）',
        roleBadgeClass: 'source-role-badge is-role-unknown',
        cardClass: 'is-context-neutral',
      };
  }
}

function buildContextTrustBanner(segments: SourceSegmentView[]): string {
  const kinds = new Set(segments.map((seg) => classifyContextRole(seg.role).kind));
  const hasUser = kinds.has('user');
  const hasAssistant = kinds.has('assistant');
  const hasSystemOrTool = kinds.has('system') || kinds.has('tool');
  const hasUnknown = kinds.has('unknown');

  if (hasAssistant) {
    if (hasSystemOrTool || hasUnknown) {
      return '对话来源严格按结构化角色区分：仅用户与人工记录按原始来源留痕，AI 辅助回复仅作上下文参考，不单独构成事实依据；系统、工具及未识别角色记录不授予人工可信标签。';
    }
    return '对话来源按发言角色区分：用户与人工底稿可作为记忆出处，AI 辅助回复仅作上下文参考，不单独构成事实依据。';
  }
  if (hasUser && !hasSystemOrTool && !hasUnknown) {
    return '用户与人工底稿来源：按结构化角色与系统收录时间留痕，可与文档资料交叉印证。';
  }
  if (!hasUser && hasSystemOrTool && !hasUnknown) {
    return '系统 / 工具上下文记录：仅作过程留痕与技术参考，不冒充人工核验底稿或独立事实证据。';
  }
  if (!hasUser && !hasSystemOrTool && hasUnknown) {
    return '未标注结构化角色的上下文来源：未授予人工可信标签，引用前请核对原始发言主体。';
  }
  return '混合上下文来源：仅结构化标注为用户的记录按人工来源留痕，系统、工具或未识别角色记录不授予人工可信标签。';
}

export function formatSourceListDate(doc: SourceDocumentView, asOf: string | null): string {
  const availableLabel = formatUtcDateLabel(doc.available_at, '时间未注明');
  if (doc.source_kind === 'context') {
    return `收录 ${availableLabel}`;
  }
  if (doc.published_at && isTimestampAtOrBefore(doc.published_at, asOf)) {
    return `发布 ${formatUtcDateLabel(doc.published_at)}`;
  }
  if (doc.published_at === null) {
    return `发布时间未注明 · 收录 ${availableLabel}`;
  }
  return `收录 ${availableLabel}`;
}

export function SourceDetailCard({
  source,
  highlightedAnchor,
  asOf = null,
}: {
  source: SourceDocumentView;
  highlightedAnchor: string | null;
  asOf?: string | null;
}) {
  const isContext = source.source_kind === 'context';
  const availableDate = formatUtcDateLabel(source.available_at, '时间未注明');
  const showPublishedAt =
    source.published_at !== null && isTimestampAtOrBefore(source.published_at, asOf);
  const publishedDateLabel = showPublishedAt
    ? `发布时间：${formatUtcDateLabel(source.published_at)}`
    : source.published_at === null
      ? '发布时间未注明'
      : null;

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
          {isFictionalSourceNote(source.synthetic_note) ? '【虚构材料】' : ''}
          {source.title}
        </h2>
        <div className="source-meta-row">
          {isContext ? (
            <>
              <small className="muted-copy" title={source.available_at}>
                收录时间：{availableDate}
              </small>
              {showPublishedAt && publishedDateLabel && (
                <small className="muted-copy" title={source.published_at ?? undefined}>
                  {publishedDateLabel}
                </small>
              )}
            </>
          ) : (
            <>
              {publishedDateLabel && (
                <small className="muted-copy" title={source.published_at ?? undefined}>
                  {publishedDateLabel}
                </small>
              )}
              <small className="muted-copy" title={source.available_at}>
                收录时间：{availableDate}
              </small>
            </>
          )}
          <small className="muted-copy">共 {source.segments.length} 条片段</small>
        </div>
        {source.synthetic_note && <small className="muted-copy">{source.synthetic_note}</small>}
        {isContext && (
          <p className="source-context-banner" role="note">
            {buildContextTrustBanner(source.segments)}
          </p>
        )}
      </div>

      {source.segments.map((seg) => {
        const roleMeta = isContext ? classifyContextRole(seg.role) : null;
        const speakerLabel = seg.speaker_label?.trim() || null;
        const showSpeakerLabel = Boolean(
          speakerLabel && (!roleMeta || speakerLabel !== roleMeta.roleBadgeText),
        );
        const segDate = formatUtcDateLabel(seg.available_at, '');
        const showSection = Boolean(
          seg.section &&
            seg.section !== speakerLabel &&
            (!roleMeta || seg.section !== roleMeta.roleBadgeText),
        );

        return (
          <article
            key={seg.anchor}
            className={`evidence-section ${highlightedAnchor === seg.anchor ? 'highlighted' : ''} ${
              roleMeta ? roleMeta.cardClass : ''
            }`}
          >
            <div className="badge-row">
              <span className="citation-code">{seg.anchor}</span>
              <b className="segment-title">{seg.title}</b>
              {roleMeta && <span className={roleMeta.roleBadgeClass}>{roleMeta.roleBadgeText}</span>}
              {showSpeakerLabel && (
                <span className="status-badge tone-unverified">{speakerLabel}</span>
              )}
            </div>
            {(seg.page !== null || showSection || segDate) && (
              <div className="segment-meta-row">
                {seg.page !== null && <small className="muted-copy">第 {seg.page} 页</small>}
                {showSection && <small className="muted-copy">{seg.section}</small>}
                {segDate && (
                  <small className="muted-copy" title={seg.available_at}>
                    {isContext ? `记录收录于 ${segDate}` : `系统收录于 ${segDate}`}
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
