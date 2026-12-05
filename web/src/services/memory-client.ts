/**
 * Frontend ViewModel & Replaceable Async Service Boundary.
 * Components and App consume injected WorkbenchServices (query / mutation / agent)
 * so a real production HTTP/AgentRuntime adapter can replace DemoMemoryClient
 * without modifying App or component business logic.
 */

import type {
  AgentTurnRequest,
  ChatSessionView,
  ManualMemoryEditInput,
  ManualMemoryEditResult,
  ManualVerificationInput,
  TurnExecutionResult,
} from './chat-types.js';
import type {
  EventAction,
  EventSubtype,
  LifecycleStatus,
  MemoryCategory,
  MemoryType,
  RiskStatus,
  TrackingStatus,
  VerificationStatus,
} from './taxonomy.js';

/** Matches V1.3 frozen reportPeriodSchema: YYYY | YYYYQ[1-4] | YYYYH[1-2] */
export type ReportPeriod = `${number}` | `${number}Q${1 | 2 | 3 | 4}` | `${number}H${1 | 2}`;

/** Matches V1.3 frozen resultStatuses in src/domain/primitives.ts */
export type WorkbenchResultStatus =
  | 'OK'
  | 'NO_MATCH'
  | 'PARTIAL'
  | 'ERROR'
  | 'INVALID_INPUT'
  | 'FORBIDDEN'
  | 'UNSUPPORTED_SUBJECT';

export type WorkbenchErrorCode =
  | 'INVALID_INPUT'
  | 'FORBIDDEN'
  | 'UNSUPPORTED_SUBJECT'
  | 'NO_MATCH'
  | 'VERSION_CONFLICT'
  | 'IMMUTABLE_INVALIDATED'
  | 'VALIDATION_FAILED'
  | 'SOURCE_UNAVAILABLE'
  | 'MODEL_UNAVAILABLE'
  | 'INTERNAL_ERROR';

export interface WorkbenchError {
  code: WorkbenchErrorCode;
  message: string;
  retryable: boolean;
}

export interface ServiceResult<T> {
  status: WorkbenchResultStatus;
  data?: T | undefined;
  error?: WorkbenchError | undefined;
}

export type SourceRefView =
  | { kind: 'document_chunk'; document_id: string; chunk_id: string }
  | { kind: 'context_message'; context_id: string; message_id: string };

export interface AsOfPreset {
  value: string | null; // null = current latest; otherwise UTC ISO with millisecond precision (.000Z)
  label: string;
  description: string;
}

export interface CompanyOverview {
  company_id: string;
  code: string;
  name: string;
  short_name: string;
  sector: string;
  board_tag: string;
  summary: string;
  latest_cutoff_label: string;
  report_periods: readonly ReportPeriod[];
  as_of_presets: readonly AsOfPreset[];
}

export interface SourceSegmentView {
  anchor: string;
  source_ref: SourceRefView;
  title: string;
  page: number | null;
  section: string | null;
  role?: 'user' | 'assistant' | 'system' | 'tool';
  speaker_label?: string;
  available_at: string; // UTC ISO (.000Z)
  text: string;
}

export type SourceDataOrigin = 'real_disclosure' | 'synthetic' | 'unknown';

export interface SourceDocumentView {
  id: string;
  company_id: string;
  source_kind: 'document' | 'context';
  document_type: string;
  kind_label: string;
  title: string;
  /** UTC ISO (.000Z) or null, aligned with V1.3 src/domain/operations.ts utcSchema.nullable(). */
  published_at: string | null;
  available_at: string; // UTC ISO (.000Z)
  report_period: ReportPeriod | null;
  synthetic_note: string;
  /** Explicit structured provenance origin; free-text synthetic_note can never upgrade synthetic/unknown data to real. */
  data_origin?: SourceDataOrigin | undefined;
  /** Explicit structured synthetic flag; defaults conservative for external bundles lacking provenance declarations. */
  synthetic?: boolean | undefined;
  segments: SourceSegmentView[];
}

export interface ResolvedAnchor {
  source: SourceDocumentView;
  segment: SourceSegmentView;
}

export interface CompetingHypothesisView {
  id: string;
  proponent: string;
  summary: string;
  status: '待验证' | '暂未证实';
  evidence_anchors: string[];
}

export interface MemorySourceBinding {
  marker: string; // e.g. "[S1]"
  anchor: string;
  ref: SourceRefView;
}

export interface MemorySnapshotView {
  memory_id: string;
  company_id: string;
  version: number;
  changed_at: string; // UTC ISO (.000Z)
  created_at: string; // UTC ISO (.000Z)
  updated_at: string; // UTC ISO (.000Z)
  memory_category: MemoryCategory;
  memory_type: MemoryType;
  topic_key: string;
  title: string;
  /** Concise 1-sentence abstract cognitive impression (15-35 chars) shown on scannable list surfaces. */
  impression?: string | undefined;
  body: string; // Uses [S1], [S2] markers aligned with 1-based source_refs
  lifecycle_status: LifecycleStatus;
  verification_status: VerificationStatus;
  tracking_status: TrackingStatus | null;
  status_as_of: string | null;
  risk_status: RiskStatus | null;
  effective_from: string | null;
  effective_to: string | null;
  report_periods: ReportPeriod[];
  event_time: string | null;
  work_time: string | null;
  related_memory_ids: string[];
  source_refs: MemorySourceBinding[];
  change_reason: string;
  keywords: string[];
  competing_hypotheses?: CompetingHypothesisView[];
}

export interface MemoryRecordView {
  memory_id: string;
  company_id: string;
  current: MemorySnapshotView;
  versions: MemorySnapshotView[]; // newest first (<= as_of)
  is_as_of_historical: boolean;
}

export interface DisputeSideView {
  label: string;
  stance: string;
  anchors: string[];
}

export interface MemoryEventView {
  event_id: string;
  operation_id: string;
  company_id: string;
  memory_id: string;
  memory_title: string;
  memory_category: MemoryCategory;
  topic_key: string;
  action: EventAction;
  subtype: EventSubtype;
  from_version: number | null;
  to_version: number;
  changed_at: string;
  actor: { type: 'system' | 'agent' | 'human'; id: string; label: string };
  change_reason: string;
  diff_summary: string;
  diff_highlights: string[];
  evidence_anchors: string[];
  before_snapshot: MemorySnapshotView | null;
  after_snapshot: MemorySnapshotView;
  dispute_sides?: DisputeSideView[];
}

export interface CategorySummaryView {
  category: MemoryCategory;
  active_count: number;
  disputed_count: number;
  risk_count: number;
  total_topics: number;
  covered_topics: number;
}

export interface CompanyProfileView {
  company: CompanyOverview;
  as_of: string | null;
  generated_at: string;
  stale: boolean;
  memories: MemoryRecordView[]; // Active memories visible at as_of
  library_memories: MemoryRecordView[]; // All verified snapshots visible at as_of, including invalidated records
  backend_information_gaps: string[];
  data_incomplete: boolean;
  all_memories_count: number; // Including invalidated at as_of
  invalidated_count: number;
  disputed_count: number;
  risk_count: number;
  categories_summary: CategorySummaryView[];
  core_topics_covered: number;
  core_topics_total: number;
  core_coverage_pct: number;
  information_gaps: Array<{ category: MemoryCategory; topic_key: string; label: string; is_core_p0: boolean }>;
  total_snapshots: number;
  active_evidence_anchors: number;
  latest_event: MemoryEventView | null;
}

export interface SynthesisCitationRef {
  memory_id: string;
  version: number;
  title: string;
  category: MemoryCategory;
  topic_key: string;
  verification_status: VerificationStatus;
  risk_status: RiskStatus | null;
}

export interface SynthesisDimensionView {
  key: string;
  title: string;
  summary: string;
  highlights: string[];
  citations: SynthesisCitationRef[];
}

export interface SynthesisHighlightTerm {
  text: string;
  tone?: 'positive' | 'risk' | 'tracking' | 'neutral' | undefined;
}

export interface CuratedMemoryBasisRef {
  memory_id: string;
  version: number;
}

export interface CuratedFollowUpFocusItem {
  text: string;
  /** Optional explicit versioned memory references supporting this follow-up item. */
  basis_memories?: CuratedMemoryBasisRef[] | undefined;
}

export interface CuratedSynthesisRecord {
  /** Strictly null (latest view only). Historical as_of !== null replays ALWAYS derive synthesis live from historical snapshots to prevent future-fact prose spoilers. */
  as_of: null;
  /** Strict UTC ISO timestamp when this curated synthesis was authored; must satisfy basis.changed_at <= generated_at for every basis memory. */
  generated_at: string;
  /** Concise thematic positioning (e.g. "过会后的上市推进与经营合规性"). */
  company_theme: string;
  /** Calm, abstract institutional overall stance (~75-115 chars). */
  overall_stance: string;
  /** Optional concise 1-sentence card_stance for Company Card Wall. */
  card_stance?: string | undefined;
  /** Abstract positive highlights. */
  highlights: string[];
  /** Abstract risks and concerns. */
  risks_and_concerns: string[];
  /** Structured follow-up focus points with optional explicit versioned basis_memories. */
  follow_up_focus: CuratedFollowUpFocusItem[];
  /** Optional explicit phrases inside overall_stance to subtly highlight. */
  highlight_terms?: SynthesisHighlightTerm[] | undefined;
  /** Mandatory non-empty exact (memory_id, version) basis verified active & visible at as_of. */
  basis_memories: CuratedMemoryBasisRef[];
}

export interface CompanySynthesisView {
  company_id: string;
  as_of: string | null;
  generated_at: string;
  query_text: string;
  is_derived_non_memory: true;
  disclaimer: string;
  /** Optional concise thematic anchor displayed beside the 综合观察 pill. */
  company_theme?: string | undefined;
  /** Optional curated key phrases inside overall_stance for restrained highlighting. */
  highlight_terms?: SynthesisHighlightTerm[] | undefined;
  /** Concise 1-sentence derived summary for the Company Card Wall (strictly derived from as_of memories). */
  card_stance: string;
  overall_stance: string;
  dimensions: SynthesisDimensionView[];
  caution_memories: SynthesisCitationRef[];
  information_gaps: string[];
  followup_directions: string[];
  source_memories: Array<{ memory_id: string; version: number }>;
}

export interface CompanyCardSummaryView {
  company: CompanyOverview;
  profile: CompanyProfileView;
  synthesis: CompanySynthesisView | null;
}

export interface ResearchQueryInput {
  company_id: string;
  query_text: string;
  as_of: string | null;
  category: MemoryCategory | 'all';
  topic_key: string; // 'all' or topic_key
  verified_only: boolean;
  verification_status: VerificationStatus | 'all';
  lifecycle_status: LifecycleStatus | 'all';
  tracking_status: TrackingStatus | 'all';
  risk_status: RiskStatus | 'all';
  report_period: ReportPeriod | 'all';
}

export interface ResearchCitationView {
  citation_id: string; // e.g. C1, C2
  source_kind: 'long_term_memory' | 'source_evidence';
  memory_id?: string | undefined;
  version?: number | undefined;
  source_ref?: SourceRefView | undefined;
  anchor: string;
  source_id: string;
  source_title: string;
  segment_title: string;
  excerpt: string;
  role?: string | undefined;
}

export interface ResearchQueryView {
  company_id: string;
  query_text: string;
  as_of: string | null;
  status: WorkbenchResultStatus;
  retrieval_status: WorkbenchResultStatus | null;
  error?: WorkbenchError | undefined;
  answer_kind?: 'long_term_memory' | 'source_evidence';
  answer?: string;
  hits: MemoryRecordView[];
  citations: ResearchCitationView[];
  diagnostics: string[];
}

/** Synchronous underlying client interface (implemented by DemoMemoryClient for deterministic tests). */
export interface MemoryWorkbenchClient {
  readonly mode: 'demo' | 'production';
  listCompanies(): CompanyOverview[];
  getCompany(companyId: string): CompanyOverview;
  getCompanyProfile(companyId: string, asOf: string | null): CompanyProfileView;
  getCompanySynthesis(companyId: string, asOf: string | null, queryText?: string): CompanySynthesisView;
  searchMemories(input: ResearchQueryInput): ResearchQueryView;
  listMemoryEvents(companyId: string, asOf: string | null): MemoryEventView[];
  listSources(companyId: string, asOf: string | null): SourceDocumentView[];
  getMemoryRecord(companyId: string, memoryId: string, asOf: string | null): MemoryRecordView | undefined;
  resolveAnchor(companyId: string, anchor: string, asOf: string | null): ResolvedAnchor | undefined;
  buildProfileMarkdown(companyId: string, asOf: string | null): { filename: string; content: string };
}

/** Separated async read/query service boundary (ready for HTTP/RPC production adapter). */
export interface MemoryQueryService {
  listCompanies(signal?: AbortSignal): Promise<ServiceResult<CompanyOverview[]>>;
  listCompanyCardSummaries(signal?: AbortSignal): Promise<ServiceResult<CompanyCardSummaryView[]>>;
  getCompanyProfile(
    companyId: string,
    asOf: string | null,
    signal?: AbortSignal,
  ): Promise<ServiceResult<CompanyProfileView>>;
  getCompanySynthesis(
    companyId: string,
    asOf: string | null,
    queryText?: string,
    signal?: AbortSignal,
  ): Promise<ServiceResult<CompanySynthesisView>>;
  searchMemories(input: ResearchQueryInput, signal?: AbortSignal): Promise<ResearchQueryView>;
  listMemoryEvents(
    companyId: string,
    asOf: string | null,
    signal?: AbortSignal,
  ): Promise<ServiceResult<MemoryEventView[]>>;
  listSources(
    companyId: string,
    asOf: string | null,
    signal?: AbortSignal,
  ): Promise<ServiceResult<SourceDocumentView[]>>;
  getMemoryRecord(
    companyId: string,
    memoryId: string,
    asOf: string | null,
    signal?: AbortSignal,
  ): Promise<ServiceResult<MemoryRecordView>>;
  resolveAnchor(
    companyId: string,
    anchor: string,
    asOf: string | null,
    signal?: AbortSignal,
  ): Promise<ServiceResult<ResolvedAnchor>>;
  buildProfileMarkdown(
    companyId: string,
    asOf: string | null,
    signal?: AbortSignal,
  ): Promise<ServiceResult<{ filename: string; content: string }>>;
}

/**
 * Separated async mutation/approval service boundary.
 * Requires expected_version optimistic concurrency; in production, state elevation
 * routes through the trusted backend StateApprover rather than frontend client authority.
 */
export interface MemoryMutationService {
  editMemoryVersion(
    input: ManualMemoryEditInput,
    signal?: AbortSignal,
  ): Promise<ServiceResult<ManualMemoryEditResult>>;
  confirmMemoryVerification(
    input: ManualVerificationInput,
    signal?: AbortSignal,
  ): Promise<ServiceResult<ManualMemoryEditResult>>;
}

/** Separated async conversational Agent turn execution boundary. */
export interface AgentConversationService {
  createPresetSessions(signal?: AbortSignal): Promise<ServiceResult<ChatSessionView[]>>;
  runAgentTurn(
    request: AgentTurnRequest,
    signal?: AbortSignal,
  ): Promise<ServiceResult<TurnExecutionResult>>;
}

/** Local-only simulation dataset status & runtime switcher (demo mode only; never persisted). */
export interface LocalSimulationStatus {
  active: boolean;
  label: string | null;
  scope: string | null;
  complianceNotice: string | null;
  companyCount: number;
  dataOrigin: SourceDataOrigin;
  synthetic: boolean;
}

export interface LocalSimulationController {
  getStatus(): LocalSimulationStatus;
  loadFromJsonText(jsonText: string, sourceName?: string): Promise<ServiceResult<LocalSimulationStatus>>;
  resetToDefault(): Promise<ServiceResult<LocalSimulationStatus>>;
}

/** Top-level injectable service bundle consumed by App. */
export interface WorkbenchServices {
  readonly mode: 'demo' | 'production';
  readonly librarySupported?: boolean;
  readonly attachmentsSupported?: boolean;
  readonly readOnlyResearch?: boolean;
  readonly query: MemoryQueryService;
  readonly mutation: MemoryMutationService;
  readonly agent: AgentConversationService;
  /** Optional local-only runtime dataset loader (present in demo mode only; omitted in production HTTP mode). */
  readonly localSimulation?: LocalSimulationController | undefined;
  /** Optional synchronous snapshot for zero-flicker demo/SSR bootstrap; production async adapters omit this. */
  getInitialSnapshot?: () => {
    companies: CompanyOverview[];
    companyCards: CompanyCardSummaryView[];
    presetSessions: ChatSessionView[];
  };
}
