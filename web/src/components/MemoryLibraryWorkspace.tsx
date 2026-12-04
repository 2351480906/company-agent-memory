import { useEffect, useRef, useState } from 'react';
import type {
  CompanyCardSummaryView,
  CompanyOverview,
  CompanyProfileView,
  CompanySynthesisView,
  MemoryEventView,
  MemoryRecordView,
  SourceDocumentView,
} from '../services/memory-client.js';
import { getSourceProvenancePrefix } from '../services/simulation-loader.js';
import { resolveAnchorFromSources } from '../services/workbench-services.js';
import {
  downloadMarkdownText,
  UPLOAD_COMPANY_OPTIONS,
  type LocalPreviewState,
} from '../services/pdf-upload.js';
import {
  CATEGORY_MAP,
  LIFECYCLE_LABELS,
  TOPIC_MAP,
  VERIFICATION_LABELS,
  type EventAction,
  type LifecycleStatus,
  type MemoryCategory,
  type VerificationStatus,
} from '../services/taxonomy.js';
import { filterMemoryLibraryRecords } from '../services/memory-library-filter.js';
import {
  applyProfileChartFilter,
  getPreferredScrollBehavior,
  type ProfileChartFocus,
  type WallQuickFilter,
} from '../services/viz-metrics.js';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  CloseIcon,
  DownloadIcon,
  MenuIcon,
  MessageIcon,
  SearchIcon,
  SlidersIcon,
  UploadIcon,
} from './Icons.js';
import { InlineSynthesisBlock } from './InlineSynthesisBlock.js';
import { ExecutiveBriefCard } from './ExecutiveBriefCard.js';
import {
  filterSourcesByQueryAndKind,
  formatSourceListDate,
  InvalidSourceKindNotice,
  SourceDetailCard,
  SourceEmptyState,
  SourceKindFilterBar,
  SourceKindTag,
  type SourceKindFilter,
} from './SourceProvenanceView.js';
import { EventActionBadge, FourDimStatusBadges } from './StatusBadges.js';
import { IntegratedMemoryDossier } from './IntegratedMemoryDossier.js';
import { AsOfTimelineBar } from './viz/AsOfTimelineBar.js';
import { CompanyCoverageMiniBar, LibraryOverviewStrip } from './viz/LibraryOverviewStrip.js';
import { CompanyCoverageMatrix } from './viz/CompanyCoverageMatrix.js';
import { CompanyProfileOverviewCard } from './viz/CompanyProfileOverviewCard.js';
import { CompanyTopicRelationMap } from './viz/CompanyTopicRelationMap.js';
import { TopicCoverageGrid } from './viz/TopicCoverageGrid.js';
import { EvolutionTimelineRail } from './viz/EvolutionTimelineRail.js';
import { ProvenanceTraceGraph } from './viz/ProvenanceTraceGraph.js';
import { SourceTrustOverviewBar } from './viz/SourceTrustOverviewBar.js';

export type LibraryTab = 'profile' | 'evolution' | 'trace' | 'sources';

export function MemoryLibraryWorkspace({
  companies,
  companyCards,
  companyCardsWarning = null,
  selectedCompanyId,
  activeTab,
  asOf,
  loading = false,
  attachmentsSupported = true,
  partialWarning = null,
  profile,
  synthesis,
  synthesisPending = false,
  events,
  sources,
  activeEventId,
  selectedSourceId,
  highlightedAnchor,
  sourceQuery,
  sourceKindFilter,
  uploadCompanyId,
  pdfUploading,
  preview,
  notice,
  onClearNotice,
  onOpenMobileNav,
  onSelectCompany,
  onChangeTab,
  onChangeAsOf,
  onExportProfile,
  onGenerateSynthesis,
  onStartChatForCompany,
  onBackToChat,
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
}: {
  companies: CompanyOverview[];
  companyCards: CompanyCardSummaryView[];
  companyCardsWarning?: string | null;
  selectedCompanyId: string | null;
  activeTab: LibraryTab;
  asOf: string | null;
  loading?: boolean;
  attachmentsSupported?: boolean;
  partialWarning?: string | null;
  profile: CompanyProfileView | null;
  synthesis: CompanySynthesisView | null;
  synthesisPending?: boolean;
  events: MemoryEventView[];
  sources: SourceDocumentView[];
  activeEventId: string | null;
  selectedSourceId: string;
  highlightedAnchor: string | null;
  sourceQuery: string;
  sourceKindFilter: SourceKindFilter;
  uploadCompanyId: string;
  pdfUploading: boolean;
  preview: LocalPreviewState | null;
  notice: string;
  onClearNotice: () => void;
  onOpenMobileNav: () => void;
  onSelectCompany: (companyId: string | null) => void;
  onChangeTab: (tab: LibraryTab) => void;
  onChangeAsOf: (asOf: string | null) => void;
  onExportProfile: () => void;
  onGenerateSynthesis?: (() => void) | undefined;
  onStartChatForCompany: (companyName: string) => void;
  onBackToChat: () => void;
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
}) {
  const [companyQuery, setCompanyQuery] = useState('');
  const [wallFilter, setWallFilter] = useState<WallQuickFilter>('all');
  const [hoveredMatrixCompanyId, setHoveredMatrixCompanyId] = useState<string | null>(null);

  const [showFilters, setShowFilters] = useState(false);
  const [showGaps, setShowGaps] = useState(false);
  const [showDetailArchive, setShowDetailArchive] = useState(false);
  const [memSearch, setMemSearch] = useState('');
  const [verificationFilter, setVerificationFilter] = useState<VerificationStatus | 'all'>('all');
  const [lifecycleFilter, setLifecycleFilter] = useState<LifecycleStatus | 'all'>('active');
  const [chartFocus, setChartFocus] = useState<ProfileChartFocus>({ kind: 'none' });
  const [profileViewMode, setProfileViewMode] = useState<'dossier' | 'map'>('dossier');
  const [actionFilter, setActionFilter] = useState<EventAction | 'ALL'>('ALL');
  const [selectedEvolutionDate, setSelectedEvolutionDate] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const gapsRef = useRef<HTMLDivElement>(null);
  const pendingFocusRef = useRef<{ companyId: string; focus: ProfileChartFocus } | null>(null);
  const prevCompanyIdRef = useRef<string | null>(selectedCompanyId);

  useEffect(() => {
    const companyChanged = prevCompanyIdRef.current !== selectedCompanyId;
    prevCompanyIdRef.current = selectedCompanyId;

    if (
      selectedCompanyId &&
      pendingFocusRef.current &&
      pendingFocusRef.current.companyId === selectedCompanyId
    ) {
      setChartFocus(pendingFocusRef.current.focus);
      setShowDetailArchive(true);
      pendingFocusRef.current = null;
    } else {
      setChartFocus({ kind: 'none' });
      if (companyChanged) {
        setShowDetailArchive(false);
      }
    }
    if (companyChanged) {
      setActionFilter('ALL');
    }
    setProfileViewMode('dossier');
    setSelectedEvolutionDate(null);
  }, [selectedCompanyId, asOf]);

  const openCompanyProfile = (companyId: string, initialCategory?: MemoryCategory) => {
    pendingFocusRef.current = initialCategory
      ? { companyId, focus: { kind: 'category', category: initialCategory } }
      : null;
    onSelectCompany(companyId);
    onChangeTab('profile');
    setMemSearch('');
    setVerificationFilter('all');
    setLifecycleFilter('active');
    setActionFilter('ALL');
    setShowFilters(false);
    setShowGaps(false);
  };

  const hasCustomFilters =
    memSearch.trim().length > 0 || verificationFilter !== 'all' || lifecycleFilter !== 'active';

  // Blocker-01: While loading a newly selected company or as_of cutoff, never render stale data from a prior cutoff
  if (selectedCompanyId && loading) {
    const targetComp = companies.find((c) => c.company_id === selectedCompanyId);
    return (
      <main className="library-main" aria-label="企业记忆库工作台" aria-busy="true">
        <header className="chat-topbar">
          <div className="chat-topbar-left">
            <button
              type="button"
              className="mobile-menu-btn"
              aria-label="打开导航菜单"
              onClick={onOpenMobileNav}
            >
              <MenuIcon size={16} />
            </button>
            <button type="button" className="back-link-btn" onClick={() => onSelectCompany(null)}>
              <ArrowLeftIcon size={14} />
              <span>全部企业</span>
            </button>
            <span className="topbar-sep">/</span>
            <span className="chat-topbar-title">{targetComp?.name ?? '加载中'}</span>
          </div>
          <div className="chat-topbar-right">
            <button type="button" className="panel-toggle-btn" onClick={onBackToChat}>
              <span>返回对话</span>
            </button>
          </div>
        </header>
        <div className="library-scroll">
          <div className="library-focused-container">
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
        </div>
      </main>
    );
  }

  // ============================================================================
  // LEVEL 1: Multi-Company Card Wall (Swiss-minimalist directory)
  // ============================================================================
  if (!selectedCompanyId || !profile) {
    const decoratedCards = companyCards.map(({ company: comp, profile: p, synthesis: s }) => {
      const pendingCount = p.memories.filter(
        (m) => m.current.verification_status === 'pending' || m.current.verification_status === 'unverified',
      ).length;
      const hasAlert = p.disputed_count > 0 || p.risk_count > 0 || p.data_incomplete;
      return { comp, profile: p, synthesis: s, pendingCount, hasAlert };
    });

    const alertTotal = decoratedCards.filter((item) => item.hasAlert).length;
    const filteredCards = decoratedCards.filter(({ comp, profile: p, pendingCount, hasAlert }) => {
      if (wallFilter === 'alerts' && !hasAlert) return false;
      if (wallFilter === 'disputed' && p.disputed_count === 0) return false;
      if (wallFilter === 'risk' && p.risk_count === 0) return false;
      if (wallFilter === 'pending' && pendingCount === 0) return false;
      if (!companyQuery.trim()) return true;
      const q = companyQuery.trim().toLowerCase();
      return `${comp.name} ${comp.code} ${comp.sector}`.toLowerCase().includes(q);
    });

    return (
      <main className="library-main" aria-label="企业记忆库工作台">
        <header className="chat-topbar">
          <div className="chat-topbar-left">
            <button
              type="button"
              className="mobile-menu-btn"
              aria-label="打开导航菜单"
              onClick={onOpenMobileNav}
            >
              <MenuIcon size={16} />
            </button>
            <span className="chat-topbar-title">企业记忆库</span>
          </div>

          <div className="chat-topbar-right">
            <button type="button" className="panel-toggle-btn" onClick={onBackToChat}>
              <span>返回对话</span>
            </button>
          </div>
        </header>

        {notice && (
          <div className="action-notice" role="status">
            <span>{notice}</span>
            <button type="button" className="icon-dismiss-btn" aria-label="关闭提示" onClick={onClearNotice}>
              <CloseIcon size={14} />
            </button>
          </div>
        )}

        {partialWarning && (
          <div className="action-notice" role="alert">
            <span>{partialWarning}</span>
          </div>
        )}

        {companyCardsWarning && (
          <div className="edit-warning" role="alert">{companyCardsWarning}</div>
        )}

        <div className="library-scroll">
          <div className="library-wall-container">
            <LibraryOverviewStrip
              companyCards={companyCards}
              activeQuickFilter={wallFilter}
              onChangeQuickFilter={setWallFilter}
            />

            <CompanyCoverageMatrix
              companyCards={companyCards}
              hoveredCompanyId={hoveredMatrixCompanyId}
              onHoverCompany={setHoveredMatrixCompanyId}
              onSelectCompany={(companyId) => openCompanyProfile(companyId)}
              onSelectCompanyCategory={(companyId, category) =>
                openCompanyProfile(companyId, category)
              }
            />

            <div className="wall-toolbar">
              <div className="company-pills">
                <button
                  type="button"
                  className={`company-pill-btn ${wallFilter === 'all' ? 'is-selected' : ''}`}
                  onClick={() => setWallFilter('all')}
                >
                  全部企业 ({companies.length})
                </button>
                <button
                  type="button"
                  className={`company-pill-btn ${wallFilter === 'alerts' ? 'is-selected' : ''}`}
                  onClick={() => setWallFilter('alerts')}
                >
                  仅看异常 ({alertTotal})
                </button>
              </div>

              <div className="search-field">
                <span className="search-field-icon" aria-hidden="true">
                  <SearchIcon size={14} />
                </span>
                <input
                  className="company-search-input"
                  aria-label="搜索企业库"
                  placeholder="搜索企业名称或行业…"
                  value={companyQuery}
                  onChange={(e) => setCompanyQuery(e.target.value)}
                />
              </div>
            </div>

            <div className="company-wall-grid" aria-label="企业卡片墙">
              {filteredCards.map(({ comp, profile: p, synthesis: s }) => (
                <button
                  type="button"
                  key={comp.company_id}
                  className={`company-wall-card ${hoveredMatrixCompanyId === comp.company_id ? 'is-matrix-linked' : ''}`}
                  onMouseEnter={() => setHoveredMatrixCompanyId(comp.company_id)}
                  onMouseLeave={() => setHoveredMatrixCompanyId(null)}
                  onClick={() => {
                    onSelectCompany(comp.company_id);
                    onChangeTab('profile');
                    setMemSearch('');
                    setVerificationFilter('all');
                    setLifecycleFilter('active');
                    setShowFilters(false);
                    setShowGaps(false);
                  }}
                >
                  <div className="wall-card-top">
                    <span className="wall-avatar" aria-hidden="true">
                      {comp.name.slice(0, 1)}
                    </span>
                    <div className="wall-card-identity">
                      <div className="wall-card-title-row">
                        <h3>{comp.name}</h3>
                        <span className="wall-card-code">{comp.code}</span>
                      </div>
                      <span className="wall-card-sector">{comp.sector.replace(/^专精特新\s*·\s*/, '')}</span>
                    </div>
                  </div>

                  <div className="wall-card-synth-meta">
                    <span className="wall-synth-badge" title={s?.disclaimer ?? '暂无可引用的正式记忆'}>
                      综合观察{s ? '' : '待按需生成'}
                    </span>
                    <span className="wall-synth-refs">引用 {s?.source_memories.length ?? 0} 条</span>
                  </div>
                  <p className="wall-card-summary">{s?.card_stance ?? '选择企业后，可在授权确认后按需生成。'}</p>

                  <CompanyCoverageMiniBar profile={p} />

                  <div className="wall-card-foot">
                    <span className="badge-row">
                      {p.disputed_count > 0 && (
                        <span className="status-badge tone-disputed">争议 {p.disputed_count}</span>
                      )}
                      {p.risk_count > 0 && (
                        <span className="status-badge tone-risk">风险 {p.risk_count}</span>
                      )}
                      {p.data_incomplete && (
                        <span className="status-badge tone-pending">
                          {p.risk_count === 0 ? '风险信息不完整' : '数据不完整'}
                        </span>
                      )}
                      {p.disputed_count === 0 && p.risk_count === 0 && !p.data_incomplete && (
                        <span className="wall-card-clean">
                          <i className="wall-clean-dot" />
                          <span>正常</span>
                        </span>
                      )}
                    </span>
                    <span className="wall-card-foot-right">
                      <span className="wall-card-count">{p.memories.length} 条</span>
                      <span className="wall-arrow-circle" aria-hidden="true">
                        <ArrowRightIcon size={13} />
                      </span>
                    </span>
                  </div>
                </button>
              ))}
            </div>

            {filteredCards.length === 0 && (
              <div className="panel-card empty-state">
                {companyCardsWarning
                  ? <><b>企业卡片暂不可用</b><p>{companyCardsWarning}</p></>
                  : <b>未找到匹配企业</b>}
              </div>
            )}
          </div>
        </div>
      </main>
    );
  }

  // ============================================================================
  // LEVEL 2: Focused Single-Company Detail View (inline 6th-category 综合观察)
  // ============================================================================
  const baseProfileMemories =
    chartFocus.kind === 'invalidated'
      ? filterMemoryLibraryRecords(profile.library_memories, {
          query: memSearch,
          verificationStatus: verificationFilter,
          lifecycleStatus: 'invalidated',
        })
      : hasCustomFilters
        ? filterMemoryLibraryRecords(profile.library_memories, {
            query: memSearch,
            verificationStatus: verificationFilter,
            lifecycleStatus: lifecycleFilter,
          })
        : profile.memories;

  const displayedMemories = applyProfileChartFilter(baseProfileMemories, chartFocus);

  const p0Gaps = profile.information_gaps.filter((g) => g.is_core_p0);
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
    <main className="library-main" aria-label="企业记忆库工作台">
      <header className="chat-topbar">
        <div className="chat-topbar-left">
          <button
            type="button"
            className="mobile-menu-btn"
            aria-label="打开导航菜单"
            onClick={onOpenMobileNav}
          >
            <MenuIcon size={16} />
          </button>
          <button
            type="button"
            className="back-link-btn"
            onClick={() => onSelectCompany(null)}
          >
            <ArrowLeftIcon size={14} />
            <span>全部企业</span>
          </button>
          <span className="topbar-sep">/</span>
          <span className="chat-topbar-title">{profile.company.name}</span>
        </div>

        <div className="chat-topbar-right">
          <button type="button" className="panel-toggle-btn" onClick={onBackToChat}>
            <span>返回对话</span>
          </button>
        </div>
      </header>

      {notice && (
        <div className="action-notice" role="status">
          <span>{notice}</span>
          <button type="button" className="icon-dismiss-btn" aria-label="关闭提示" onClick={onClearNotice}>
            <CloseIcon size={14} />
          </button>
        </div>
      )}

      <div className="library-scroll">
        <div className="library-focused-container">
          {/* Clean Company Header + Horizontal AsOf Milestone Time-Machine Bar */}
          <section className="company-summary-head is-slim-head">
            <div className="company-summary-top">
              <div className="company-summary-title-group">
                <h1>{profile.company.name}</h1>
                <span className="company-summary-sector">{profile.company.sector}</span>
              </div>

              <div className="company-summary-actions">
                <button type="button" className="outline-button" onClick={onExportProfile}>
                  <DownloadIcon size={14} />
                  <span>导出画像</span>
                </button>
                <button
                  type="button"
                  className="primary-button"
                  onClick={() => onStartChatForCompany(profile.company.name)}
                >
                  <MessageIcon size={14} />
                  <span>发起对话</span>
                </button>
              </div>
            </div>

            <AsOfTimelineBar
              profile={profile}
              asOf={asOf}
              onChangeAsOf={onChangeAsOf}
            />

            {activeTab !== 'profile' &&
              (synthesis ? (
                <InlineSynthesisBlock
                  synthesis={synthesis}
                  singleLine
                  onOpenMemoryVersion={onOpenMemoryVersion}
                />
              ) : (
                <div className="edit-warning" role="status">
                  <span>综合观察未自动生成。以下仅展示后端已返回的正式记忆。</span>
                  {onGenerateSynthesis && (
                    <button
                      type="button"
                      className="outline-button"
                      disabled={synthesisPending}
                      onClick={onGenerateSynthesis}
                    >
                      {synthesisPending ? '生成中…' : '按需生成综合观察'}
                    </button>
                  )}
                </div>
              ))}
          </section>

          {partialWarning && (
            <div className="edit-warning" role="status">
              {partialWarning}
            </div>
          )}

          {profile.backend_information_gaps.length > 0 && (
            <div className="edit-warning" role="note">
              <b>后端画像限定与信息缺口</b>
              <ul>{profile.backend_information_gaps.map((gap, index) => <li key={`${index}-${gap}`}>{gap}</li>)}</ul>
              {profile.risk_count === 0 && <span>当前数据不足以判断“无风险”。</span>}
            </div>
          )}
          {riskStatusUnknown && (
            <div className="status-badge tone-pending">
              {profile.risk_count === 0
                ? '风险信息不完整，不能据此判断无风险'
                : '部分企业记忆数据不完整，当前统计与风险仅反映已获取记录'}
            </div>
          )}

          {/* Crisp 4-Tab Bar */}
          <div className="library-tabs-row">
            <nav className="library-tabs" role="tablist" aria-label="企业记忆库功能视图">
              {(
                [
                  ['profile', `记忆印象 (${profile.memories.length})`],
                  ['evolution', `演进 (${events.length})`],
                  ['trace', '溯源脉络'],
                  ['sources', `原始出处 (${sources.length})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  type="button"
                  role="tab"
                  key={key}
                  aria-selected={activeTab === key}
                  className={`library-tab ${activeTab === key ? 'active' : ''}`}
                  onClick={() => onChangeTab(key)}
                >
                  {label}
                </button>
              ))}
            </nav>

            {activeTab === 'profile' && (
              <button
                type="button"
                className="subtle-tool-btn"
                onClick={() => {
                  const next = !showFilters;
                  setShowFilters(next);
                  if (next) setShowDetailArchive(true);
                }}
              >
                <SlidersIcon size={13} />
                <span>{showFilters ? '收起筛选' : '筛选'}</span>
              </button>
            )}
          </div>

          {/* TAB 1: EXECUTIVE BRIEF FIRST + DEFAULT-COLLAPSED UNDERLYING FORMAL MEMORY ARCHIVE */}
          {activeTab === 'profile' && (
            <div className="section-stack is-brief-first">
              <ExecutiveBriefCard
                profile={profile}
                synthesis={synthesis}
                synthesisPending={synthesisPending}
                events={events}
                asOf={asOf}
                onOpenMemory={onOpenMemory}
                onOpenMemoryVersion={onOpenMemoryVersion}
                onGenerateSynthesis={onGenerateSynthesis}
              />

              <div className="archive-disclosure-bar">
                <button
                  type="button"
                  className={`archive-disclosure-btn ${showDetailArchive ? 'is-open' : ''}`}
                  aria-expanded={showDetailArchive}
                  onClick={() => setShowDetailArchive((v) => !v)}
                >
                  <span className="archive-disclosure-copy">
                    <strong>
                      {showDetailArchive
                        ? '收起底层正式记忆档案'
                        : `展开底层正式记忆档案（${profile.memories.length} 条 · 5 类主题）`}
                    </strong>
                    <small>
                      {showDetailArchive
                        ? '返回简洁的一页研判简报视图'
                        : '查看五类覆盖分布、整合档案、主题关联图谱与 41 项主题拼图'}
                    </small>
                  </span>
                  <span className="archive-disclosure-icon" aria-hidden="true">
                    {showDetailArchive ? <ChevronUpIcon size={15} /> : <ChevronDownIcon size={15} />}
                  </span>
                </button>
              </div>

              {showDetailArchive && (
                <div className="section-stack archive-expanded-stack">
                  <CompanyProfileOverviewCard
                    profile={profile}
                    riskStatusUnknown={riskStatusUnknown}
                    focus={chartFocus}
                    matchedCount={displayedMemories.length}
                    onChangeFocus={setChartFocus}
                    onOpenGaps={() => {
                      setShowGaps(true);
                      if (typeof gapsRef.current?.scrollIntoView === 'function') {
                        gapsRef.current.scrollIntoView({ behavior: getPreferredScrollBehavior(), block: 'nearest' });
                      }
                    }}
                  />

                  {showFilters && (
                    <div className="panel-card compact-filter-bar">
                      <input
                        aria-label="记忆库关键词筛选"
                        placeholder="按关键词筛选…"
                        value={memSearch}
                        onChange={(e) => setMemSearch(e.target.value)}
                      />
                      <select
                        aria-label="核验状态筛选"
                        value={verificationFilter}
                        onChange={(e) => setVerificationFilter(e.target.value as VerificationStatus | 'all')}
                      >
                        <option value="all">全部核验状态</option>
                        {Object.entries(VERIFICATION_LABELS).map(([k, v]) => (
                          <option key={k} value={k}>
                            {v}
                          </option>
                        ))}
                      </select>
                      <select
                        aria-label="生命周期筛选"
                        value={lifecycleFilter}
                        onChange={(e) => setLifecycleFilter(e.target.value as LifecycleStatus | 'all')}
                      >
                        <option value="active">{LIFECYCLE_LABELS.active}</option>
                        <option value="all">含已失效</option>
                        <option value="invalidated">仅已失效</option>
                      </select>
                    </div>
                  )}

                  <div className="dossier-mode-bar">
                    <div className="dossier-mode-tabs" role="tablist" aria-label="记忆印象展示模式">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={profileViewMode === 'dossier'}
                        className={`dossier-mode-tab ${profileViewMode === 'dossier' ? 'is-active' : ''}`}
                        onClick={() => setProfileViewMode('dossier')}
                      >
                        整合档案 ({displayedMemories.length})
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={profileViewMode === 'map'}
                        className={`dossier-mode-tab ${profileViewMode === 'map' ? 'is-active' : ''}`}
                        onClick={() => setProfileViewMode('map')}
                      >
                        主题关联图谱
                      </button>
                    </div>
                    <span className="dossier-mode-caption">
                      {profileViewMode === 'dossier'
                        ? '按五类业务语义结构化整合 · 点击任意条目查看详情与出处'
                        : '以企业为中枢呈现五大域主题结构与真实关联链'}
                    </span>
                  </div>

                  {displayedMemories.length === 0 ? (
                    <div className="panel-card empty-state">
                      <b>暂无匹配记忆</b>
                    </div>
                  ) : profileViewMode === 'map' ? (
                    <CompanyTopicRelationMap
                      profile={profile}
                      memories={displayedMemories}
                      asOf={asOf}
                      onOpenMemory={onOpenMemory}
                    />
                  ) : (
                    <IntegratedMemoryDossier
                      memories={displayedMemories}
                      asOf={asOf}
                      showSpotlight={chartFocus.kind === 'none' && !hasCustomFilters}
                      onOpenMemory={onOpenMemory}
                    />
                  )}

                  <TopicCoverageGrid
                    profile={profile}
                    asOf={asOf}
                    onOpenMemory={onOpenMemory}
                    onClickGap={() => {
                      setShowGaps(true);
                      if (typeof gapsRef.current?.scrollIntoView === 'function') {
                        gapsRef.current.scrollIntoView({ behavior: getPreferredScrollBehavior(), block: 'nearest' });
                      }
                    }}
                  />

                  <div className="gaps-disclosure" ref={gapsRef}>
                    <button
                      type="button"
                      className="gaps-disclosure-btn"
                      onClick={() => setShowGaps((v) => !v)}
                    >
                      <span>
                        信息缺口 · 核心 P0 缺 {p0Gaps.length} 项（共 {profile.information_gaps.length} 个未覆盖主题）
                      </span>
                      <span className="inline-icon-label">
                        <span>{showGaps ? '收起' : '展开查看'}</span>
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
                        {profile.information_gaps
                          .filter((g) => !g.is_core_p0)
                          .slice(0, 12)
                          .map((g) => (
                            <span key={g.topic_key} className="gap-pill">
                              {CATEGORY_MAP[g.category].shortLabel} · {g.label}
                            </span>
                          ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 2: EVOLUTION & DIFF */}
          {activeTab === 'evolution' && (
            <div className="tab-stack">
              <div className="pill-filter-row">
                {(
                  [
                    ['ALL', '全部'],
                    ['ADD', '新增'],
                    ['UPDATE', '更新'],
                    ['FLAG_DISPUTE', '争议'],
                    ['INVALIDATE', '失效'],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    type="button"
                    key={k}
                    className={`pill-btn ${actionFilter === k ? 'active' : ''}`}
                    onClick={() => {
                      setActionFilter(k);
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
                    showActorBar
                    onSelectEvent={onSelectEvent}
                    onSelectDate={setSelectedEvolutionDate}
                  />

                  <div className="library-split-pane">
                  <aside className="memory-row-list">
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
                  </aside>

                  <section className="panel-card detail-stack">
                    <div className="drawer-section-head">
                      <EventActionBadge action={currentEvent.action} subtype={currentEvent.subtype} />
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => onOpenCompanyMemory(selectedCompanyId, currentEvent.memory_id)}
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

                      <article className={`compare-box ${currentEvent.action === 'FLAG_DISPUTE' ? 'is-dispute' : 'is-after'}`}>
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
                  </section>
                </div>
                </>
              )}
            </div>
          )}

          {/* TAB 3: LAYERED PROVENANCE & RELATION TRACE GRAPH */}
          {activeTab === 'trace' && (
            <ProvenanceTraceGraph
              profile={profile}
              synthesis={synthesis}
              synthesisPending={synthesisPending}
              sources={sources}
              asOf={asOf}
              onOpenMemory={onOpenMemory}
              onOpenAnchor={onOpenAnchor}
              onGenerateSynthesis={onGenerateSynthesis}
            />
          )}

          {/* TAB 4: PROVENANCE SOURCES & PDF PREPROCESSING */}
          {activeTab === 'sources' && (
            <div className="tab-stack">
              <div className="panel-card compact-filter-bar">
                <input
                  aria-label="筛选来源"
                  placeholder="搜索出处材料…"
                  value={sourceQuery}
                  onChange={(e) => onSourceQueryChange(e.target.value)}
                />
                {attachmentsSupported && <>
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
                  onClick={() => fileRef.current?.click()}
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
                  ref={fileRef}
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
                </>}
              </div>

              {preview && (
                <section className="local-preview">
                  <div className="drawer-section-head">
                    <b>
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
                        <span>关闭</span>
                      </button>
                    </div>
                  </div>
                  <pre>{preview.text || '（文件内容为空）'}</pre>
                </section>
              )}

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
                    sources={visibleSources}
                    activeMemories={profile.memories}
                    asOf={asOf}
                    selectedSourceId={activeSource?.id}
                    onSelectSource={onSelectSource}
                  />
                  <div className="library-split-pane">
                  <aside className="memory-row-list" aria-label="出处列表">
                    {visibleSources.map((doc) => (
                      <button
                        type="button"
                        key={doc.id}
                        className={`history-button ${activeSource?.id === doc.id ? 'is-selected' : ''}`}
                        title={doc.synthetic_note || undefined}
                        onClick={() => onSelectSource(doc.id)}
                      >
                        <div className="drawer-section-head">
                          <div className="badge-row">
                            <SourceKindTag kind={doc.source_kind} compact />
                            <small>{doc.kind_label}</small>
                          </div>
                          <small className="muted-copy" title={doc.available_at}>
                            {formatSourceListDate(doc, asOf)}
                          </small>
                        </div>
                        <b>
                          {getSourceProvenancePrefix(doc)}
                          {doc.title}
                        </b>
                        <small className="muted-copy">共 {doc.segments.length} 条片段</small>
                      </button>
                    ))}
                  </aside>

                  {activeSource && (
                    <SourceDetailCard
                      source={activeSource}
                      highlightedAnchor={highlightedAnchor}
                      asOf={asOf}
                    />
                  )}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
