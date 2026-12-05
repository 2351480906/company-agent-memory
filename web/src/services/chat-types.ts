/**
 * Chat & Agent Turn ViewModels supporting multi-company conversations aligned with V1.3 contracts.
 * Strictly grounded in Long-Term Memory (distinguished from stateless RAG chunk retrieval).
 */

import type {
  DisputeSideView,
  MemoryEventView,
  MemoryRecordView,
  ResearchCitationView,
  SynthesisCitationRef,
  WorkbenchError,
  WorkbenchResultStatus,
} from './memory-client.js';
import type {
  EventAction,
  EventSubtype,
  LifecycleStatus,
  RiskStatus,
  TrackingStatus,
  VerificationStatus,
} from './taxonomy.js';

export interface DetectedCompanyRef {
  company_id: string;
  name: string;
}

export interface AutoMemoryCaptureView {
  memory_id: string;
  company_id: string;
  company_name: string;
  topic_key: string;
  title: string;
  action: EventAction;
  subtype: EventSubtype;
  from_version: number | null;
  to_version: number;
  verification_status: VerificationStatus;
  event_id: string;
  summary: string;
  before_impression: string | null;
  after_impression: string;
  extracted_delta: string;
  before_verification: VerificationStatus | null;
  after_verification: VerificationStatus;
  confirmed_verified?: boolean | undefined;
  dispute_sides?: DisputeSideView[] | undefined;
  invalidation_reason?: string | undefined;
}

export interface ChatAttachmentView {
  name: string;
  origin: 'local' | 'reused' | 'converted' | 'needs_review';
  meta?: string | undefined;
  savedPath?: string | undefined;
}

export interface ChatMessageView {
  id: string;
  role: 'user' | 'assistant';
  timestamp: string;
  text: string;
  /** Multiple companies can be discussed in a single turn. */
  detected_companies?: DetectedCompanyRef[] | undefined;
  answer_kind?:
    | 'long_term_memory'
    | 'source_evidence'
    | 'company_synthesis'
    | 'memory_capture'
    | 'memory_gap'
    | 'retrieval_error'
    | undefined;
  recalled_memories?: MemoryRecordView[] | undefined;
  citations?: Array<ResearchCitationView & { company_id: string }> | undefined;
  result_status?: WorkbenchResultStatus | undefined;
  retrieval_status?: WorkbenchResultStatus | null | undefined;
  synthesis_refs?: Array<SynthesisCitationRef & { company_id: string }> | undefined;
  auto_captures?: AutoMemoryCaptureView[] | undefined;
  attachment?: ChatAttachmentView | undefined;
  diagnostics?: string[] | undefined;
  partial_warnings?: string[] | undefined;
  error?: WorkbenchError | undefined;
}

export interface ChatSessionView {
  id: string;
  title: string;
  updated_at: string;
  /** A single conversation can touch zero, one, or multiple companies. */
  mentioned_company_ids: string[];
  messages: ChatMessageView[];
}

export type ManualEditIntent = 'refine' | 'correct' | 'status_change';

export interface ManualMemoryEditInput {
  company_id: string;
  memory_id: string;
  expected_version: number;
  /** Explicit audit intent aligned with V1.3 UPDATE subtypes (defaults to 'refine'). */
  edit_intent?: ManualEditIntent | undefined;
  title: string;
  impression?: string | undefined;
  body: string;
  verification_status: VerificationStatus;
  tracking_status?: TrackingStatus | null | undefined;
  risk_status?: RiskStatus | null | undefined;
  change_reason: string;
  reviewer_id?: string | undefined;
  reviewer_label?: string | undefined;
}

export interface ManualVerificationInput {
  company_id: string;
  memory_id: string;
  expected_version: number;
  evidence_anchor?: string | undefined;
  review_note: string;
  reviewer_id?: string | undefined;
  reviewer_label?: string | undefined;
}

export interface ManualMemoryEditResult {
  record: MemoryRecordView;
  event: MemoryEventView;
}

export type TurnPipelineStage = 'recalling' | 'updating' | 'done' | 'cancelled' | 'error';

export type LiveTraceDecision = 'PENDING' | 'ADD' | 'UPDATE' | 'FLAG_DISPUTE' | 'INVALIDATE' | 'SKIP';

export interface LiveRecalledItemView {
  company_id: string;
  company_name: string;
  memory_id: string;
  topic_label: string;
  impression: string;
  version: number;
  verification_status: VerificationStatus;
  lifecycle_status: LifecycleStatus;
  is_active_risk: boolean;
}

export interface LiveMemoryTraceView {
  turn_id: number;
  turn_number: number;
  user_query: string;
  stage: TurnPipelineStage;
  decision: LiveTraceDecision;
  answer_kind?: ChatMessageView['answer_kind'];
  company_names: string[];
  recalled_items: LiveRecalledItemView[];
  captures: AutoMemoryCaptureView[];
  event_id?: string | undefined;
  partial_warnings?: string[] | undefined;
  error_message?: string | undefined;
}

export interface TurnExecutionResult {
  user_message: ChatMessageView;
  assistant_message: ChatMessageView;
  detected_company_ids: string[];
  /** Primary company to focus in the Right Memory Panel if at least one company was detected. */
  focus_company_id: string | null;
  suggested_panel_tab: 'activity' | 'profile' | 'evolution' | 'sources';
  highlighted_memory_ids: string[];
  latest_event_id?: string | undefined;
}

export interface AgentTurnRequest {
  text: string;
  sessionCompanyIds: string[];
  asOf: string | null;
  conversationHistory?: Array<Pick<ChatMessageView, 'role' | 'text'>> | undefined;
  attachment?: ChatAttachmentView | undefined;
  onStage?: ((stage: TurnPipelineStage, partial?: Partial<TurnExecutionResult>) => void) | undefined;
}

export interface WelcomeQuickPrompt {
  id: string;
  kicker: string;
  title: string;
  prompt: string;
  badge: string;
  tone: 'memory' | 'capture' | 'temporal' | 'synthesis';
}

export const WELCOME_QUICK_PROMPTS: readonly WelcomeQuickPrompt[] = [
  {
    id: 'qp-multi',
    kicker: '多企业交叉召回 · Cross-Company',
    title: '同轮对比旭阳新材与清禾精密材料的财务和风险',
    prompt: '对比一下旭阳新材和清禾精密材料 2025 年毛利率特征以及各自的风险跟踪进展？',
    badge: '多企业对比',
    tone: 'memory',
  },
  {
    id: 'qp-capture',
    kicker: '自动沉淀演进 · Auto-Update',
    title: '输入新调研信息，观察自动更新旭阳新材记忆',
    prompt: '补充调研记录：旭阳新材 2026Q1 新增两家华东新能源主机厂复合结构件定点，预计下半年集中交付验收。',
    badge: '自动更新',
    tone: 'capture',
  },
  {
    id: 'qp-temporal',
    kicker: '状态演进与失效识别 · 区别于 RAG',
    title: '追问旭阳新材并购传闻的当前状态（已证伪失效）',
    prompt: '旭阳新材之前传闻要收购华南特种树脂厂，现在是什么状态？',
    badge: '失效识别',
    tone: 'temporal',
  },
  {
    id: 'qp-synthesis',
    kicker: '第六类综合观察 · Derived Synthesis',
    title: '基于长期记忆生成星澜光电装备的综合研判观察',
    prompt: '结合现有长期记忆，生成星澜光电装备的综合研判观察，并指出核心风险与信息缺口。',
    badge: '综合观察',
    tone: 'synthesis',
  },
] as const;
