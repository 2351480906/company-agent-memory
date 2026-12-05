import { useEffect, useRef, useState } from 'react';
import type { AutoMemoryCaptureView, LiveMemoryTraceView } from '../services/chat-types.js';
import type {
  CompanyCardSummaryView,
  CompanyOverview,
  CompanyProfileView,
  CompanySynthesisView,
  MemoryEventView,
  MemoryRecordView,
  SourceDocumentView,
} from '../services/memory-client.js';
import {
  getSourceProvenancePrefix,
  resolveAnchorFromSources,
} from '../services/source-provenance.js';
import {
  downloadMarkdownText,
  UPLOAD_COMPANY_OPTIONS,
  type LocalPreviewState,
} from '../services/pdf-upload.js';
import {
  isActiveRisk,
  MEMORY_CATEGORIES,
  TOPIC_MAP,
  TOPIC_ORDER,
  type EventAction,
  type MemoryCategory,
} from '../services/taxonomy.js';
import {
  applyProfileChartFilter,
  buildExecutiveBriefModel,
  getVisibleAsOfSelectOptions,
  type BriefBulletItem,
  type ProfileChartFocus,
} from '../services/viz-metrics.js';
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  CloseIcon,
  DownloadIcon,
  ExpandIcon,
  ExternalLinkIcon,
  UploadIcon,
} from './Icons.js';
import { InlineSynthesisBlock } from './InlineSynthesisBlock.js';
import {
  filterSourcesByQueryAndKind,
  InvalidSourceKindNotice,
  SourceDetailCard,
  SourceEmptyState,
  SourceKindFilterBar,
  SourceKindTag,
  type SourceKindFilter,
} from './SourceProvenanceView.js';
import { EventActionBadge, ExceptionBadges, FourDimStatusBadges, MemoryCard } from './StatusBadges.js';
import { TurnMemoryTraceCard } from './TurnMemoryTraceCard.js';
import { LiveMemoryActivityVisual } from './viz/LiveMemoryActivityVisual.js';
import { EvolutionTimelineRail } from './viz/EvolutionTimelineRail.js';
import { SourceTrustOverviewBar } from './viz/SourceTrustOverviewBar.js';

function formatPanelProseSentence(text: string): string {
  const clean = text.trim().replace(/[。；;]+$/, '');
  return `${clean}。`;
}

function panelBulletStatusClass(tone: BriefBulletItem['statusTone']): string {
  switch (tone) {
    case 'verified':
      return 'tone-verified';
    case 'disputed':
      return 'tone-disputed';
    case 'risk':
      return 'tone-risk';
    case 'tracking':
      return 'tone-tracking';
    case 'pending':
      return 'tone-pending';
    default:
      return 'tone-unverified';
  }
}

export type PanelMode = 'collapsed' | 'regular' | 'wide';
export type PanelTab = 'activity' | 'profile' | 'evolution' | 'sources';

const PANEL_TABS: readonly { key: PanelTab; label: string }[] = [
  { key: 'activity', label: '动态' },
  { key: 'profile', label: '印象' },
  { key: 'evolution', label: '演进' },
  { key: 'sources', label: '出处' },
];

export function RightMemoryPanel({
  mode,
  activeTab,
  companies,
  companyCards,
  companyId,
  sessionCompanyIds,
  asOf,
  loading = false,
  attachmentsSupported = true,
  partialWarning = null,
  profile,
  synthesis,
  synthesisPending = false,
  events,
  sources,
  highlightedMemoryIds,
  pulsedMemoryId = null,
  latestCaptures,
  turnTraces,
  activeEventId,
  selectedSourceId,
  highlightedAnchor,
  sourceQuery,
  sourceKindFilter,
  uploadCompanyId,
  pdfUploading,
  preview,
  onChangeMode,
  onChangeTab,
  onSelectCompany,
  onChangeAsOf,
  onExportProfile,
  onGenerateSynthesis,
  onQuickVerifyCapture,
  onOpenMemory,
  onOpenCompanyMemory,
  onOpenMemoryVersion,
  onSelectEvent,
  onSelectSource,
  onSourceQueryChange,
  onSourceKindFilterChange,
  onUploadCompanyChange,
  onFileUpload,
  onCancelPdfUpload,
  onClosePreview,
  onOpenAnchor,
  onOpenFullLibrary,
}: {
  mode: PanelMode;
  activeTab: PanelTab;
  companies: CompanyOverview[];
  companyCards: CompanyCardSummaryView[];
  companyId: string | null;
  sessionCompanyIds: string[];
  asOf: string | null;
  loading?: boolean;
  attachmentsSupported?: boolean;
  partialWarning?: string | null;
  profile: CompanyProfileView | null;
  synthesis: CompanySynthesisView | null;
  synthesisPending?: boolean;
  events: MemoryEventView[];
  sources: SourceDocumentView[];
  highlightedMemoryIds: string[];
  pulsedMemoryId?: string | null | undefined;
  latestCaptures: AutoMemoryCaptureView[];
  turnTraces: LiveMemoryTraceView[];
  activeEventId: string | null;
  selectedSourceId: string;
  highlightedAnchor: string | null;
  sourceQuery: string;
  sourceKindFilter: SourceKindFilter;
  uploadCompanyId: string;
  pdfUploading: boolean;
  preview: LocalPreviewState | null;
  onChangeMode: (next: PanelMode) => void;
  onChangeTab: (tab: PanelTab) => void;
  onSelectCompany: (companyId: string | null) => void;
  onChangeAsOf: (asOf: string | null) => void;
  onExportProfile: () => void;
  onGenerateSynthesis?: (() => void) | undefined;
  onQuickVerifyCapture: (capture: AutoMemoryCaptureView, reviewNote: string) => Promise<string | null> | void;
  onOpenMemory: (record: MemoryRecordView, versionIndex?: number) => void;
  onOpenCompanyMemory: (companyId: string, memoryId: string) => void;
  onOpenMemoryVersion: (memoryId: string, version: number) => void;
  onSelectEvent: (eventId: string) => void;
  onSelectSource: (sourceId: string) => void;
  onSourceQueryChange: (val: string) => void;
  onSourceKindFilterChange: (kind: SourceKindFilter) => void;
  onUploadCompanyChange: (val: string) => void;
  onFileUpload: (file: File) => Promise<void>;
  onCancelPdfUpload: () => void;
  onClosePreview: () => void;
  onOpenAnchor: (sourceId: string, anchor: string) => void;
  onOpenFullLibrary: (companyId?: string | null) => void;
}) {
  const [companySearch, setCompanySearch] = useState('');
  const [showDirectory, setShowDirectory] = useState(false);
  const [catFilter, setCatFilter] = useState<MemoryCategory | 'all'>('all');
  const [panelMemoryMode, setPanelMemoryMode] = useState<'prose' | 'detail'>('prose');
  const [panelChartFocus, setPanelChartFocus] = useState<ProfileChartFocus>({ kind: 'none' });
  const [memSearch, setMemSearch] = useState('');
  const [showGaps, setShowGaps] = useState(false);
  const [actionFilter, setActionFilter] = useState<EventAction | 'ALL'>('ALL');
  const [selectedEvolutionDate, setSelectedEvolutionDate] = useState<string | null>(null);
  const panelFileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setPanelChartFocus({ kind: 'none' });
    setCatFilter('all');
    setActionFilter('ALL');
    setSelectedEvolutionDate(null);
    setMemSearch('');
  }, [companyId, asOf]);

  if (mode === 'collapsed') {
    return <aside className="right-memory-panel state-collapsed" aria-hidden="true" />;
  }

  const renderPreviewBox = () =>
    preview ? (
      <section className="local-preview">
        <div className="drawer-section-head">
          <b className="preview-title">
            {preview.origin === 'needs_review'
              ? '已解析（待复核）'
              : preview.origin === 'local'
                ? '本地预览'
                : '已解析完成'}{' '}
            · {preview.name}
          </b>
          <div className="badge-row">
            {preview.origin !== 'local' && (
              <button
                type="button"
                className="link-button"
                onClick={() => downloadMarkdownText(preview.name, preview.text)}
              >
                <DownloadIcon size={13} />
                <span>下载 Markdown</span>
              </button>
            )}
            <button type="button" className="link-button" onClick={onClosePreview}>
              <CloseIcon size={13} />
              <span>关闭预览</span>
            </button>
          </div>
        </div>
        <p className="preview-subcopy">
          {preview.origin === 'needs_review'
            ? `解析完成，存在待复核项（仅作预览，未写入正式记忆库）${preview.meta ? ` · ${preview.meta}` : ''}`
            : preview.origin === 'local'
              ? '仅作本地预览，未写入正式记忆库。'
              : `解析完成，仅作预览，未写入正式记忆库${preview.meta ? ` · ${preview.meta}` : ''}`}
        </p>
        <pre>{preview.text || '（文件内容为空）'}</pre>
      </section>
    ) : null;

  // Blocker-01: While loading a newly selected company or as_of cutoff, never render stale data from a prior cutoff
  if (companyId && loading) {
    const targetComp = companies.find((c) => c.company_id === companyId);
    return (
      <aside
        className={`right-memory-panel ${mode === 'wide' ? 'state-wide' : 'state-regular'}`}
        aria-label="企业记忆面板"
        aria-busy="true"
      >
        <div className="panel-header">
          <div className="panel-header-top">
            <strong className="panel-title">{targetComp?.name ?? '企业记忆'}</strong>
            <div className="badge-row">
              <button
                type="button"
                className="panel-icon-btn is-square"
                aria-label="隐藏记忆面板"
                onClick={() => onChangeMode('collapsed')}
              >
                <CloseIcon size={14} />
              </button>
            </div>
          </div>
        </div>
        <div className="panel-scroll">
          <section className="panel-empty-canvas" role="status" aria-live="polite">
            <div className="panel-empty-head">
              <span className="pipeline-pulse-dot" aria-hidden="true" />
              <strong>{asOf ? `正在加载历史时点快照（截至 ${asOf.slice(0, 10)}）…` : '正在加载企业记忆…'}</strong>
            </div>
            <p className="panel-empty-copy">
              正在同步当前视图数据…
            </p>
          </section>
        </div>
      </aside>
    );
  }

  // Empty / Live Waiting Mode (before any company is selected or when profile failed to load)
  if (!companyId || !profile) {
    const matchingCards = companyCards.filter(({ company: comp }) => {
      if (!companySearch.trim()) return true;
      const q = companySearch.trim().toLowerCase();
      return `${comp.name} ${comp.code} ${comp.sector}`.toLowerCase().includes(q);
    });

    return (
      <aside
        className={`right-memory-panel ${mode === 'wide' ? 'state-wide' : 'state-regular'}`}
        aria-label="企业记忆面板"
      >
        <div className="panel-header">
          <div className="panel-header-top">
            <strong className="panel-title">企业记忆</strong>
            <div className="badge-row">
              <button
                type="button"
                className="panel-icon-btn"
                onClick={() => onOpenFullLibrary(null)}
              >
                <span>完整库</span>
                <ExternalLinkIcon size={12} />
              </button>
              <button
                type="button"
                className="panel-icon-btn"
                aria-label={mode === 'wide' ? '恢复常规侧栏宽度' : '宽屏展开记忆面板'}
                onClick={() => onChangeMode(mode === 'wide' ? 'regular' : 'wide')}
              >
                <ExpandIcon size={13} />
                <span>{mode === 'wide' ? '侧栏' : '宽屏'}</span>
              </button>
              <button
                type="button"
                className="panel-icon-btn is-square"
                aria-label="隐藏记忆面板"
                onClick={() => onChangeMode('collapsed')}
              >
                <CloseIcon size={14} />
              </button>
            </div>
          </div>
        </div>

        <div className="panel-scroll">
          {partialWarning && (
            <div className="edit-warning" role="alert">
              {partialWarning}
            </div>
          )}
          {turnTraces.length > 0 ? (
            <div className="trace-feed-stack">
              {turnTraces.map((trace, idx) => (
                <TurnMemoryTraceCard
                  key={trace.turn_id}
                  trace={trace}
                  defaultExpanded={idx === 0}
                  onQuickVerifyCapture={onQuickVerifyCapture}
                  onOpenCompanyMemory={onOpenCompanyMemory}
                  onOpenEvent={(eventId) => {
                    onSelectEvent(eventId);
                    onChangeTab('evolution');
                  }}
                />
              ))}
            </div>
          ) : (
            <section className="panel-empty-canvas" aria-label="记忆动态空态">
              <div className="panel-empty-head">
                <span className="panel-empty-dot" aria-hidden="true" />
                <strong>尚无本轮记忆动态</strong>
              </div>
              <p className="panel-empty-copy">
                在左侧提问或补充调研后，此处实时展示召回与变更。
              </p>
              <div className="panel-empty-steps">
                <div className="panel-empty-step">
                  <span className="panel-empty-step-num">01</span>
                  <div>
                    <b>记忆召回</b>
                    <span>对话中实时展示关联企业的长期记忆</span>
                  </div>
                </div>
                <div className="panel-empty-step">
                  <span className="panel-empty-step-num">02</span>
                  <div>
                    <b>自动演进</b>
                    <span>轮末提取新增事实、争议或失效变更</span>
                  </div>
                </div>
              </div>
            </section>
          )}

          <div className="gaps-disclosure">
            <button
              type="button"
              className="gaps-disclosure-btn"
              aria-expanded={showDirectory}
              onClick={() => setShowDirectory((v) => !v)}
            >
              <span>浏览已归档企业（{companies.length} 家）</span>
              <span className="inline-icon-label">
                <span>{showDirectory ? '收起' : '展开'}</span>
                {showDirectory ? <ChevronUpIcon size={13} /> : <ChevronDownIcon size={13} />}
              </span>
            </button>

            {showDirectory && (
              <div className="panel-directory-drawer">
                <div className="compact-filter-bar">
                  <input
                    aria-label="快速搜索企业"
                    placeholder="搜索企业…"
                    value={companySearch}
                    onChange={(e) => setCompanySearch(e.target.value)}
                  />
                </div>
                <div className="memory-row-list">
                  {matchingCards.map(({ company: comp, profile: p }) => (
                    <button
                      type="button"
                      key={comp.company_id}
                      className="company-dir-row"
                      onClick={() => {
                        onSelectCompany(comp.company_id);
                        onChangeTab('profile');
                      }}
                    >
                      <div className="company-dir-main">
                        <div className="badge-row">
                          <strong>{comp.name}</strong>
                          <small>{comp.sector.replace(/^专精特新\s*·\s*/, '')}</small>
                        </div>
                        <div className="badge-row company-dir-sub">
                          <span className="company-dir-meta">{p.memories.length} 条记忆</span>
                          {p.disputed_count > 0 && (
                            <span className="status-badge tone-disputed">争议 {p.disputed_count}</span>
                          )}
                          {p.risk_count > 0 && (
                            <span className="status-badge tone-risk">风险 {p.risk_count}</span>
                          )}
                          {p.data_incomplete && p.risk_count === 0 && (
                            <span className="status-badge tone-pending">风险信息不完整</span>
                          )}
                        </div>
                      </div>
                      <span className="memory-row-chev" aria-hidden="true">
                        <ChevronRightIcon size={14} />
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {attachmentsSupported && <section className="panel-card compact-filter-bar">
            <select
              aria-label="PDF 归属企业"
              disabled={pdfUploading}
              value={uploadCompanyId}
              onChange={(e) => onUploadCompanyChange(e.target.value)}
            >
              {UPLOAD_COMPANY_OPTIONS.map((opt) => (
                <option key={opt.value || 'unassigned'} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="outline-button"
              disabled={pdfUploading}
              onClick={() => panelFileRef.current?.click()}
            >
              <UploadIcon size={14} />
              <span>{pdfUploading ? '解析中…' : '上传文档'}</span>
            </button>
            {pdfUploading && (
              <button type="button" className="link-button" onClick={onCancelPdfUpload}>
                取消上传
              </button>
            )}
            <input
              ref={panelFileRef}
              className="visually-hidden"
              type="file"
              accept=".pdf,.txt,.md"
              disabled={pdfUploading}
              aria-label="上传 PDF 或本地文本"
              onChange={async (event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (!file) return;
                await onFileUpload(file);
              }}
            />
          </section>}

          {renderPreviewBox()}
        </div>
      </aside>
    );
  }

  const company = profile.company;
  const highlightedSet = new Set(highlightedMemoryIds);
  const touchedMemories = profile.memories.filter((rec) => highlightedSet.has(rec.memory_id));
  const companyCaptures = latestCaptures.filter((c) => c.company_id === companyId);

  const latestTurn = turnTraces[0];
  const liveRecalledIds = Array.from(
    new Set([
      ...highlightedMemoryIds,
      ...(latestTurn?.recalled_items
        .filter((item) => item.company_id === companyId)
        .map((item) => item.memory_id) ?? []),
    ]),
  );
  const liveUpdatedIds = Array.from(
    new Set([
      ...companyCaptures.map((c) => c.memory_id),
      ...(latestTurn?.captures
        .filter((c) => c.company_id === companyId)
        .map((c) => c.memory_id) ?? []),
    ]),
  );

  const profileSourcePool =
    panelChartFocus.kind === 'invalidated' ? profile.library_memories : profile.memories;
  const chartFilteredMemories = applyProfileChartFilter(profileSourcePool, panelChartFocus);

  const filteredProfileMemories = chartFilteredMemories.filter((rec) => {
    const snap = rec.current;
    if (catFilter !== 'all' && snap.memory_category !== catFilter) return false;
    if (memSearch.trim()) {
      const q = memSearch.trim().toLowerCase();
      const hay = `${snap.memory_id} ${snap.title} ${snap.impression ?? ''} ${snap.body} ${snap.keywords.join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const p0Gaps = profile.information_gaps.filter((g) => g.is_core_p0);
  const panelBrief = buildExecutiveBriefModel(profile, synthesis);
  const riskStatusUnknown = profile.data_incomplete || Boolean(partialWarning);
  const visibleEvents =
    actionFilter === 'ALL' ? events : events.filter((evt) => evt.action === actionFilter);
  const dateFilteredEvents = selectedEvolutionDate
    ? visibleEvents.filter((evt) => evt.changed_at.slice(0, 10) === selectedEvolutionDate)
    : visibleEvents;
  const effectiveListEvents = dateFilteredEvents.length > 0 ? dateFilteredEvents : visibleEvents;
  const currentEvent =
    effectiveListEvents.find((evt) => evt.event_id === activeEventId) ??
    visibleEvents.find((evt) => evt.event_id === activeEventId) ??
    effectiveListEvents[0] ??
    null;

  const {
    visibleSources,
    counts: sourceCounts,
    invalidSourceCount,
  } = filterSourcesByQueryAndKind(sources, sourceQuery, sourceKindFilter);
  const activeSource =
    visibleSources.find((s) => s.id === selectedSourceId) ?? visibleSources[0] ?? null;

  return (
    <aside
      className={`right-memory-panel ${mode === 'wide' ? 'state-wide' : 'state-regular'}`}
      aria-label="企业记忆面板"
    >
      <div className="panel-header">
        <div className="panel-header-top">
          <div className="panel-header-left">
            <button
              type="button"
              className="panel-icon-btn is-square"
              aria-label="返回全部企业"
              title="返回全部企业"
              onClick={() => {
                setShowDirectory(true);
                onSelectCompany(null);
              }}
            >
              <ArrowLeftIcon size={14} />
            </button>
            <select
              className="panel-company-select"
              aria-label="记忆面板切换企业"
              value={companyId}
              onChange={(event) => {
                onSelectCompany(event.target.value || null);
                setCatFilter('all');
                setPanelChartFocus({ kind: 'none' });
                setActionFilter('ALL');
                setMemSearch('');
              }}
            >
              {companies.map((c) => (
                <option key={c.company_id} value={c.company_id}>
                  {c.name}
                </option>
              ))}
            </select>
            <select
              className={`panel-asof-select ${asOf ? 'is-historical' : ''}`}
              aria-label="全局历史时间点"
              value={asOf ?? ''}
              onChange={(event) => onChangeAsOf(event.target.value || null)}
            >
              {getVisibleAsOfSelectOptions(company.as_of_presets, asOf).map((preset) => (
                <option key={preset.value ?? 'latest'} value={preset.value ?? ''}>
                  {preset.label}
                </option>
              ))}
            </select>
          </div>

          <div className="panel-header-right">
            <button type="button" className="panel-icon-btn" onClick={() => onOpenFullLibrary(companyId)}>
              <span>完整库</span>
              <ExternalLinkIcon size={12} />
            </button>
            <button
              type="button"
              className="panel-icon-btn is-square"
              aria-label={mode === 'wide' ? '恢复常规侧栏宽度' : '宽屏展开记忆面板'}
              onClick={() => onChangeMode(mode === 'wide' ? 'regular' : 'wide')}
            >
              <ExpandIcon size={13} />
            </button>
            <button
              type="button"
              className="panel-icon-btn is-square"
              aria-label="隐藏记忆面板"
              onClick={() => onChangeMode('collapsed')}
            >
              <CloseIcon size={14} />
            </button>
          </div>
        </div>

        {asOf && (
          <div className="historical-banner" role="note">
            <span>历史快照回放（截至 {asOf.slice(0, 10)}）</span>
            <button type="button" className="link-button" onClick={() => onChangeAsOf(null)}>
              返回最新
            </button>
          </div>
        )}

        {partialWarning && (
          <div className="edit-warning" role="status">
            {partialWarning}
          </div>
        )}
      </div>

      <div className="panel-tabs-bar">
        <nav className="panel-tabs" role="tablist" aria-label="记忆面板视图切换">
          {PANEL_TABS.map((tab) => (
            <button
              type="button"
              role="tab"
              key={tab.key}
              aria-selected={activeTab === tab.key}
              className={`panel-tab ${activeTab === tab.key ? 'active' : ''}`}
              onClick={() => onChangeTab(tab.key)}
            >
              <span>{tab.label}</span>
              {tab.key === 'activity' && touchedMemories.length > 0 && (
                <span className="status-badge tone-topic">{touchedMemories.length}</span>
              )}
            </button>
          ))}
        </nav>

        {sessionCompanyIds.length > 1 && (
          <div
            className="panel-session-switcher"
            role="group"
            aria-label="本会话涉及企业快捷切换"
          >
            {sessionCompanyIds.map((cid) => {
              const c = companies.find((item) => item.company_id === cid);
              if (!c) return null;
              const isSelected = companyId === cid;
              return (
                <button
                  type="button"
                  key={cid}
                  aria-pressed={isSelected}
                  className={`pill-btn ${isSelected ? 'active' : ''}`}
                  onClick={() => onSelectCompany(cid)}
                >
                  {c.name}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="panel-scroll">
        {/* TAB 1: LIVE TURN ACTIVITY (Unified latest trace + dual-track visual + collapsible history) */}
        {activeTab === 'activity' && (
          <>
            {turnTraces.length > 0 ? (
              <div className="live-activity-bundle">
                <TurnMemoryTraceCard
                  key={turnTraces[0]!.turn_id}
                  trace={turnTraces[0]!}
                  defaultExpanded
                  onQuickVerifyCapture={onQuickVerifyCapture}
                  onOpenCompanyMemory={onOpenCompanyMemory}
                  onOpenEvent={(eventId) => {
                    onSelectEvent(eventId);
                    onChangeTab('evolution');
                  }}
                />
                <LiveMemoryActivityVisual
                  profile={profile}
                  sources={sources}
                  recalledMemoryIds={liveRecalledIds}
                  updatedMemoryIds={liveUpdatedIds}
                  captures={
                    latestTurn?.captures.filter((c) => c.company_id === companyId) ?? companyCaptures
                  }
                  turnStage={latestTurn?.stage}
                  asOf={asOf}
                  onOpenMemory={onOpenMemory}
                  onOpenCompanyMemory={onOpenCompanyMemory}
                  onOpenEvent={(eventId) => {
                    onSelectEvent(eventId);
                    onChangeTab('evolution');
                  }}
                  onOpenAnchor={onOpenAnchor}
                  onSelectCategory={(cat) => {
                    setCatFilter(cat);
                    setPanelChartFocus({ kind: 'category', category: cat });
                    onChangeTab('profile');
                  }}
                />
              </div>
            ) : (
              <>
                {companyCaptures.length > 0 && (
                  <section className="panel-card capture-alert-card">
                    {companyCaptures.map((cap) => (
                      <div key={cap.event_id} className="capture-alert-item">
                        <div className="capture-alert-head">
                          <span>
                            已自动更新 {cap.memory_id} v{cap.to_version}
                          </span>
                        </div>
                        <p className="capture-alert-copy">{cap.summary}</p>
                      </div>
                    ))}
                  </section>
                )}

                <section className="memory-group">
                  <div className="drawer-section-head">
                    <h3 className="memory-group-title">
                      {touchedMemories.length > 0
                        ? `本轮调用记忆（${touchedMemories.length}）`
                        : `${company.name} · 核心印象`}
                    </h3>
                    <button type="button" className="link-button" onClick={() => onChangeTab('profile')}>
                      <span>全部 ({profile.memories.length})</span>
                      <ChevronRightIcon size={13} />
                    </button>
                  </div>

                  <div className="memory-group-card">
                    {(touchedMemories.length > 0 ? touchedMemories : profile.memories.slice(0, 5)).map(
                      (rec) => (
                        <MemoryCard
                          key={rec.memory_id}
                          record={rec}
                          highlighted={highlightedSet.has(rec.memory_id)}
                          pulsed={pulsedMemoryId === rec.memory_id}
                          onOpen={() => onOpenMemory(rec, 0)}
                        />
                      ),
                    )}
                  </div>
                </section>

                <LiveMemoryActivityVisual
                  profile={profile}
                  sources={sources}
                  recalledMemoryIds={liveRecalledIds}
                  updatedMemoryIds={liveUpdatedIds}
                  captures={companyCaptures}
                  turnStage={latestTurn?.stage}
                  asOf={asOf}
                  onOpenMemory={onOpenMemory}
                  onOpenCompanyMemory={onOpenCompanyMemory}
                  onOpenEvent={(eventId) => {
                    onSelectEvent(eventId);
                    onChangeTab('evolution');
                  }}
                  onOpenAnchor={onOpenAnchor}
                  onSelectCategory={(cat) => {
                    setCatFilter(cat);
                    setPanelChartFocus({ kind: 'category', category: cat });
                    onChangeTab('profile');
                  }}
                />
              </>
            )}

            {turnTraces.length > 1 && (
              <div className="trace-feed-stack is-history-stack">
                {turnTraces.slice(1).map((trace) => (
                  <TurnMemoryTraceCard
                    key={trace.turn_id}
                    trace={trace}
                    defaultExpanded={false}
                    onQuickVerifyCapture={onQuickVerifyCapture}
                    onOpenCompanyMemory={onOpenCompanyMemory}
                    onOpenEvent={(eventId) => {
                      onSelectEvent(eventId);
                      onChangeTab('evolution');
                    }}
                  />
                ))}
              </div>
            )}

            {events.length > 0 && (
              <div className="viz-activity-footer">
                <span>该企业累计 {events.length} 次版本演进留痕</span>
                <button type="button" className="link-button" onClick={() => onChangeTab('evolution')}>
                  <span>查看演进时间轨</span>
                  <ChevronRightIcon size={12} />
                </button>
              </div>
            )}
          </>
        )}

        {/* TAB 2: COMPANY IMPRESSIONS (with inline 6th-category 综合观察 at top) */}
        {activeTab === 'profile' && (
          <>
            {synthesis ? (
              <section className="panel-card">
                <InlineSynthesisBlock
                  synthesis={synthesis}
                  compact
                  onOpenMemoryVersion={onOpenMemoryVersion}
                />
              </section>
            ) : (
              <div className="edit-warning" role="status">
                <span>综合观察未自动生成，以下展示已成功返回的企业正式记忆。</span>
                {onGenerateSynthesis && <button type="button" className="outline-button" disabled={synthesisPending} onClick={onGenerateSynthesis}>{synthesisPending ? '生成中…' : '按需生成综合观察'}</button>}
              </div>
            )}

            {profile.backend_information_gaps.length > 0 && (
              <div className="edit-warning" role="note">
                <b>后端画像限定与信息缺口</b>
                <ul>
                  {profile.backend_information_gaps.map((gap, index) => (
                    <li key={`${index}-${gap}`}>{gap}</li>
                  ))}
                </ul>
                {profile.risk_count === 0 && <span>当前数据不足以判断“无风险”。</span>}
              </div>
            )}

            {riskStatusUnknown && (
              <div className="status-badge tone-pending" role="status">
                {profile.risk_count === 0
                  ? '风险信息不完整，不能据此判断无风险'
                  : '部分企业记忆数据不完整，当前速览与统计仅反映已获取记录'}
              </div>
            )}

            {/* Lightweight Executive Brief (Highlights + Risks & Attention) */}
            {(panelBrief.highlights.length > 0 || panelBrief.risksAndConcerns.length > 0) && (
              <section className="panel-card panel-quick-brief" aria-label="企业记忆轻量速览">
                <div className="panel-quick-brief-head">
                  <span className="panel-quick-brief-badge">记忆速览</span>
                  <span className="panel-quick-brief-focus" title={panelBrief.recentFocus}>
                    重点：{panelBrief.recentFocus}
                  </span>
                </div>

                {panelBrief.highlights.length > 0 && (
                  <div className="panel-quick-brief-group">
                    <span className="panel-quick-brief-label">核心亮点</span>
                    <ul className="panel-quick-brief-list">
                      {panelBrief.highlights.slice(0, 2).map((item) => (
                        <li key={`p-hi-${item.memoryId}`}>
                          <button
                            type="button"
                            className="panel-quick-brief-item"
                            aria-label={`速览亮点：${item.text}`}
                            title={`查看「${item.topicLabel}」详情与原文`}
                            onClick={() => onOpenMemory(item.record, 0)}
                          >
                            <span className="exec-bullet-dot is-positive" aria-hidden="true" />
                            <span className="panel-quick-brief-text">{item.text}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {panelBrief.risksAndConcerns.length > 0 && (
                  <div className="panel-quick-brief-group">
                    <span className="panel-quick-brief-label">主要风险与关注</span>
                    <ul className="panel-quick-brief-list">
                      {panelBrief.risksAndConcerns.slice(0, 3).map((item) => (
                        <li key={`p-rk-${item.memoryId}`}>
                          <button
                            type="button"
                            className="panel-quick-brief-item"
                            aria-label={`速览关注：${item.text}`}
                            title={`查看「${item.topicLabel}」详情与原文（${item.statusLabel}）`}
                            onClick={() => onOpenMemory(item.record, 0)}
                          >
                            <span className={`exec-bullet-dot is-${item.tone}`} aria-hidden="true" />
                            <span className="panel-quick-brief-text">
                              <span
                                className={`status-badge exec-bullet-status ${panelBulletStatusClass(item.statusTone)}`}
                              >
                                {item.statusLabel}
                              </span>
                              <span>{item.text}</span>
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="panel-quick-brief-foot">
                  <span>点下方段落任一句可直达原文出处</span>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => onOpenFullLibrary(companyId)}
                  >
                    <span>完整速览与脉络</span>
                    <ChevronRightIcon size={12} />
                  </button>
                </div>
              </section>
            )}

            <div className="compact-filter-bar">
              <input
                aria-label="筛选记忆关键词"
                placeholder="筛选关键词…"
                value={memSearch}
                onChange={(e) => setMemSearch(e.target.value)}
              />
              <div className="dossier-mode-switch is-compact" role="group" aria-label="右侧记忆阅读模式">
                <button
                  type="button"
                  className={`dossier-mode-btn ${panelMemoryMode === 'prose' ? 'is-active' : ''}`}
                  aria-pressed={panelMemoryMode === 'prose'}
                  onClick={() => setPanelMemoryMode('prose')}
                >
                  段落
                </button>
                <button
                  type="button"
                  className={`dossier-mode-btn ${panelMemoryMode === 'detail' ? 'is-active' : ''}`}
                  aria-pressed={panelMemoryMode === 'detail'}
                  onClick={() => setPanelMemoryMode('detail')}
                >
                  明细
                </button>
              </div>
              <button type="button" className="outline-button" onClick={onExportProfile}>
                <DownloadIcon size={13} />
                <span>导出画像</span>
              </button>
            </div>

            <div className="pill-filter-row">
              <button
                type="button"
                className={`pill-btn ${catFilter === 'all' && panelChartFocus.kind !== 'invalidated' ? 'active' : ''}`}
                aria-pressed={catFilter === 'all' && panelChartFocus.kind !== 'invalidated'}
                onClick={() => {
                  setCatFilter('all');
                  setPanelChartFocus({ kind: 'none' });
                }}
              >
                全部
              </button>
              {MEMORY_CATEGORIES.map((cat) => (
                <button
                  type="button"
                  key={cat.key}
                  className={`pill-btn ${catFilter === cat.key && panelChartFocus.kind !== 'invalidated' ? 'active' : ''}`}
                  aria-pressed={catFilter === cat.key && panelChartFocus.kind !== 'invalidated'}
                  onClick={() => {
                    setCatFilter(cat.key);
                    setPanelChartFocus({ kind: 'category', category: cat.key });
                  }}
                >
                  {cat.shortLabel}
                </button>
              ))}
              {profile.invalidated_count > 0 && (
                <button
                  type="button"
                  className={`pill-btn ${panelChartFocus.kind === 'invalidated' ? 'active' : ''}`}
                  aria-pressed={panelChartFocus.kind === 'invalidated'}
                  onClick={() => {
                    setCatFilter('all');
                    setPanelChartFocus(
                      panelChartFocus.kind === 'invalidated'
                        ? { kind: 'none' }
                        : { kind: 'invalidated' },
                    );
                  }}
                >
                  已失效 ({profile.invalidated_count})
                </button>
              )}
            </div>

            {MEMORY_CATEGORIES.map((cat) => {
              const items = filteredProfileMemories
                .filter((rec) => rec.current.memory_category === cat.key)
                .sort(
                  (a, b) =>
                    (TOPIC_ORDER[a.current.topic_key] ?? 999) -
                    (TOPIC_ORDER[b.current.topic_key] ?? 999),
                );
              if (items.length === 0) return null;
              return (
                <section key={cat.key} className="memory-group">
                  <div className="memory-group-head-row">
                    <h3 className="memory-group-title">{cat.label}</h3>
                    <span className="memory-group-count">{items.length}</span>
                  </div>
                  {panelMemoryMode === 'prose' ? (
                    <div className="memory-group-card is-prose-card">
                      <p className="panel-prose-para">
                        {items.map((rec) => {
                          const snap = rec.current;
                          const topicLabel = TOPIC_MAP[snap.topic_key]?.label ?? snap.topic_key;
                          const impression = snap.impression ?? snap.title;
                          const needsBadge =
                            snap.verification_status !== 'verified' ||
                            snap.lifecycle_status === 'invalidated' ||
                            snap.risk_status !== null ||
                            snap.tracking_status !== null;
                          const toneClasses = [
                            snap.verification_status === 'disputed' ? 'is-disputed' : '',
                            isActiveRisk(snap.memory_type, snap.risk_status) ? 'is-risk' : '',
                            snap.lifecycle_status === 'invalidated' ? 'is-invalidated' : '',
                            highlightedSet.has(rec.memory_id) ? 'is-highlighted' : '',
                            pulsedMemoryId === rec.memory_id ? 'is-pulsed' : '',
                          ]
                            .filter(Boolean)
                            .join(' ');
                          return (
                            <button
                              type="button"
                              key={rec.memory_id}
                              aria-label={`${topicLabel}：${impression}`}
                              title={`「${topicLabel} · v${snap.version}」点击查看详情与原文出处`}
                              className={`dossier-prose-clause panel-prose-clause ${toneClasses}`}
                              onClick={() => onOpenMemory(rec, 0)}
                            >
                              <span className="dossier-prose-text">
                                {formatPanelProseSentence(impression)}
                              </span>
                              {needsBadge && (
                                <span className="dossier-prose-inline-badge">
                                  <ExceptionBadges snapshot={snap} showClosedStates />
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </p>
                    </div>
                  ) : (
                    <div className="memory-group-card">
                      {items.map((rec) => (
                        <MemoryCard
                          key={rec.memory_id}
                          record={rec}
                          highlighted={highlightedSet.has(rec.memory_id)}
                          pulsed={pulsedMemoryId === rec.memory_id}
                          onOpen={() => onOpenMemory(rec, 0)}
                        />
                      ))}
                    </div>
                  )}
                </section>
              );
            })}

            {filteredProfileMemories.length === 0 && (
              <div className="panel-card empty-state">
                <b>暂无匹配记忆</b>
              </div>
            )}

            <div className="gaps-disclosure">
              <button
                type="button"
                className="gaps-disclosure-btn"
                onClick={() => setShowGaps((v) => !v)}
              >
                <span>信息缺口 · 核心 P0 缺 {p0Gaps.length} 项</span>
                <span className="inline-icon-label">
                  <span>{showGaps ? '收起' : '展开'}</span>
                  {showGaps ? <ChevronUpIcon size={13} /> : <ChevronDownIcon size={13} />}
                </span>
              </button>
              {showGaps && (
                <div className="badge-row gaps-pill-list">
                  {p0Gaps.map((g) => (
                    <span key={g.topic_key} className="gap-pill is-p0">
                      P0 · {g.label}
                    </span>
                  ))}
                  {profile.backend_information_gaps.map((gap, index) => (
                    <span key={`${index}-${gap}`} className="gap-pill">后端限定 · {gap}</span>
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        {/* TAB 3: EVOLUTION & DIFF */}
        {activeTab === 'evolution' && (
          <>
            <div className="pill-filter-row">
              {(
                [
                  ['ALL', '全部'],
                  ['ADD', '新增'],
                  ['UPDATE', '更新'],
                  ['FLAG_DISPUTE', '争议'],
                  ['INVALIDATE', '失效'],
                ] as const
              ).map(([key, label]) => (
                <button
                  type="button"
                  key={key}
                  className={`pill-btn ${actionFilter === key ? 'active' : ''}`}
                  onClick={() => {
                    setActionFilter(key);
                    setSelectedEvolutionDate(null);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>

            {visibleEvents.length === 0 || !currentEvent ? (
              <div className="panel-card empty-state">
                <b>暂无演进记录</b>
              </div>
            ) : (
              <>
                <EvolutionTimelineRail
                  events={visibleEvents}
                  activeEventId={currentEvent.event_id}
                  selectedDate={selectedEvolutionDate}
                  asOf={asOf}
                  onSelectEvent={onSelectEvent}
                  onSelectDate={setSelectedEvolutionDate}
                />

                {selectedEvolutionDate && dateFilteredEvents.length > 0 && (
                  <div className="evolution-date-filter-banner" role="status">
                    <span>
                      仅看 <b>{selectedEvolutionDate}</b>（{dateFilteredEvents.length} 项）
                    </span>
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => setSelectedEvolutionDate(null)}
                    >
                      全部日期
                    </button>
                  </div>
                )}

                <div className="memory-row-list is-scrollable-events">
                  {effectiveListEvents.map((evt) => (
                    <button
                      type="button"
                      key={evt.event_id}
                      className={`history-button ${currentEvent.event_id === evt.event_id ? 'is-selected' : ''}`}
                      onClick={() => onSelectEvent(evt.event_id)}
                    >
                      <div className="drawer-section-head">
                        <b>{TOPIC_MAP[evt.topic_key]?.label ?? evt.topic_key}</b>
                        <small>{evt.changed_at.slice(0, 10)}</small>
                      </div>
                      <p>{evt.diff_summary}</p>
                    </button>
                  ))}
                </div>

                <section className="panel-card detail-stack">
                  <div className="drawer-section-head">
                    <EventActionBadge action={currentEvent.action} subtype={currentEvent.subtype} />
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => onOpenCompanyMemory(companyId, currentEvent.memory_id)}
                    >
                      <span>打开详情</span>
                      <ChevronRightIcon size={13} />
                    </button>
                  </div>

                  <div className="compare-grid">
                    <article className="compare-box">
                      <b className="compare-title">
                        变更前（{currentEvent.before_snapshot ? `v${currentEvent.before_snapshot.version}` : '新建'}）
                      </b>
                      {currentEvent.before_snapshot ? (
                        <>
                          <FourDimStatusBadges snapshot={currentEvent.before_snapshot} />
                          <p>{currentEvent.before_snapshot.body}</p>
                        </>
                      ) : (
                        <p className="muted-copy">首次建立记忆</p>
                      )}
                    </article>

                    <article
                      className={`compare-box ${currentEvent.action === 'FLAG_DISPUTE' ? 'is-dispute' : 'is-after'}`}
                    >
                      <b className="compare-title">变更后（v{currentEvent.after_snapshot.version}）</b>
                      <FourDimStatusBadges snapshot={currentEvent.after_snapshot} />
                      <p>{currentEvent.after_snapshot.body}</p>
                    </article>
                  </div>

                  {currentEvent.dispute_sides && currentEvent.dispute_sides.length > 0 && (
                    <div className="hypothesis-panel">
                      <b className="hypothesis-title">争议双方来源对比</b>
                      <div className="compare-grid">
                        {currentEvent.dispute_sides.map((side) => (
                          <div key={side.label} className="hypothesis-card">
                            <b className="compare-title">{side.label}</b>
                            <p className="hypothesis-copy">{side.stance}</p>
                            {side.anchors.map((anc) => {
                              const resolved = resolveAnchorFromSources(sources, anc);
                              if (!resolved) return null;
                              return (
                                <button
                                  type="button"
                                  key={anc}
                                  className="link-button"
                                  onClick={() => onOpenAnchor(resolved.source.id, anc)}
                                >
                                  <span>原文 {anc}</span>
                                  <ChevronRightIcon size={12} />
                                </button>
                              );
                            })}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {currentEvent.after_snapshot.competing_hypotheses &&
                    currentEvent.after_snapshot.competing_hypotheses.length > 0 && (
                      <div className="hypothesis-panel">
                        <b className="hypothesis-title">竞争性风险假设（待验证）</b>
                        {currentEvent.after_snapshot.competing_hypotheses.map((hyp) => (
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
                </section>
              </>
            )}
          </>
        )}

        {/* TAB 4: PROVENANCE SOURCES & PDF UPLOAD PREVIEW */}
        {activeTab === 'sources' && (
          <>
            {attachmentsSupported && <section className="panel-card compact-filter-bar">
              <input
                aria-label="筛选来源"
                placeholder="搜索出处…"
                value={sourceQuery}
                onChange={(e) => onSourceQueryChange(e.target.value)}
              />
              <select
                aria-label="PDF 归属企业"
                disabled={pdfUploading}
                value={uploadCompanyId}
                onChange={(e) => onUploadCompanyChange(e.target.value)}
              >
                {UPLOAD_COMPANY_OPTIONS.map((opt) => (
                  <option key={opt.value || 'unassigned'} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="outline-button"
                disabled={pdfUploading}
                onClick={() => panelFileRef.current?.click()}
              >
                <UploadIcon size={14} />
                <span>{pdfUploading ? '解析中…' : '上传文档'}</span>
              </button>
              {pdfUploading && (
                <button type="button" className="link-button" onClick={onCancelPdfUpload}>
                  取消上传
                </button>
              )}
              <input
                ref={panelFileRef}
                className="visually-hidden"
                type="file"
                accept=".pdf,.txt,.md"
                disabled={pdfUploading}
                aria-label="上传 PDF 或本地文本"
                onChange={async (event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (!file) return;
                  await onFileUpload(file);
                }}
              />
            </section>}

            {renderPreviewBox()}

            <SourceKindFilterBar
              counts={sourceCounts}
              activeKind={sourceKindFilter}
              onChange={onSourceKindFilterChange}
            />

            <InvalidSourceKindNotice count={invalidSourceCount} />

            {visibleSources.length === 0 ? (
              <SourceEmptyState
                sourceKindFilter={sourceKindFilter}
                hasQuery={Boolean(sourceQuery.trim())}
                onResetFilter={() => {
                  onSourceKindFilterChange('all');
                  if (sourceQuery.trim()) onSourceQueryChange('');
                }}
              />
            ) : (
              <>
                <SourceTrustOverviewBar
                  compact
                  sources={visibleSources}
                  activeMemories={profile.memories}
                  asOf={asOf}
                  selectedSourceId={activeSource?.id}
                  onSelectSource={onSelectSource}
                />

                <div className="pill-filter-row" aria-label="出处列表">
                  {visibleSources.map((doc) => (
                    <button
                      type="button"
                      key={doc.id}
                      className={`pill-btn source-pill-item ${activeSource?.id === doc.id ? 'active' : ''}`}
                      title={doc.synthetic_note || undefined}
                      onClick={() => onSelectSource(doc.id)}
                    >
                      <SourceKindTag kind={doc.source_kind} compact />
                      <span>
                        {getSourceProvenancePrefix(doc)}
                        {doc.title}
                      </span>
                    </button>
                  ))}
                </div>

                {activeSource && (
                  <SourceDetailCard
                    source={activeSource}
                    highlightedAnchor={highlightedAnchor}
                    asOf={asOf}
                  />
                )}
              </>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
