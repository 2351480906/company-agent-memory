/**
 * Frontend ViewModel & Client abstraction boundary.
 * Components only consume MemoryWorkbenchClient so a real AgentRuntime adapter
 * can replace DemoMemoryClient in the next phase without modifying page code.
 */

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

export type SourceRefView =
  | { kind: 'document_chunk'; document_id: string; chunk_id: string }
  | { kind: 'context_message'; context_id: string; message_id: string };

export interface AsOfPreset {
  value: string | null; // null = current latest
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
  report_periods: readonly string[];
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
  available_at: string;
  text: string;
}

export interface SourceDocumentView {
  id: string;
  company_id: string;
  source_kind: 'document' | 'context';
  document_type: string;
  kind_label: string;
  title: string;
  published_at: string;
  available_at: string;
  report_period: string | null;
  synthetic_note: string;
  segments: SourceSegmentView[];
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
  changed_at: string; // UTC ISO
  created_at: string;
  updated_at: string;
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
  report_periods: string[];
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

export interface CompanySynthesisView {
  company_id: string;
  as_of: string | null;
  generated_at: string;
  query_text: string;
  is_derived_non_memory: true;
  disclaimer: string;
  /** Concise 30–38 char complete 1-sentence summary for the Company Card Wall (zero truncation). */
  card_stance: string;
  overall_stance: string;
  dimensions: SynthesisDimensionView[];
  caution_memories: SynthesisCitationRef[];
  information_gaps: string[];
  followup_directions: string[];
  source_memories: Array<{ memory_id: string; version: number }>;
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
  report_period: string; // 'all' or period
}

export interface ResearchCitationView {
  citation_id: string; // e.g. C1, C2
  source_kind: 'long_term_memory' | 'source_evidence';
  memory_id?: string | undefined;
  version?: number | undefined;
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
  status: 'OK' | 'NO_MATCH';
  retrieval_status: 'OK' | 'NO_MATCH';
  answer_kind?: 'long_term_memory' | 'source_evidence';
  answer?: string;
  hits: MemoryRecordView[];
  citations: ResearchCitationView[];
  diagnostics: string[];
}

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
  resolveAnchor(
    companyId: string,
    anchor: string,
  ): { source: SourceDocumentView; segment: SourceSegmentView } | undefined;
  buildProfileMarkdown(companyId: string, asOf: string | null): { filename: string; content: string };
}
