/**
 * V1.3 frozen 1.3.0 taxonomy dictionary mirrored for frontend ViewModels.
 * Aligns 1:1 with src/domain/taxonomy.ts and src/domain/memory.ts without importing backend internals.
 */

export type MemoryCategory =
  | 'company_profile'
  | 'financial_characteristics'
  | 'major_event'
  | 'tracking_issue'
  | 'review_record';

export type MemoryType =
  | 'company_fact'
  | 'event'
  | 'regulatory_issue'
  | 'risk'
  | 'review_record';

export type LifecycleStatus = 'active' | 'invalidated';
export type VerificationStatus = 'unverified' | 'pending' | 'verified' | 'disputed';
export type TrackingStatus =
  | 'pending'
  | 'in_progress'
  | 'waiting'
  | 'monitoring'
  | 'completed'
  | 'terminated'
  | 'unknown';
export type RiskStatus = 'identified' | 'under_review' | 'resolved' | 'not_substantiated';

export type EventAction = 'ADD' | 'UPDATE' | 'FLAG_DISPUTE' | 'INVALIDATE';
export type EventSubtype =
  | 'new'
  | 'corroborate'
  | 'refine'
  | 'evolve'
  | 'correct'
  | 'status_change'
  | 'conflict'
  | 'invalid';

export interface CategoryMeta {
  key: MemoryCategory;
  label: string;
  shortLabel: string;
  englishLabel: string;
  description: string;
  allowedTypes: readonly MemoryType[];
}

export interface TopicMeta {
  key: string;
  category: MemoryCategory;
  label: string;
  isCoreP0?: boolean;
}

export const MEMORY_CATEGORIES: readonly CategoryMeta[] = [
  {
    key: 'company_profile',
    label: '企业基础画像',
    shortLabel: '基础画像',
    englishLabel: 'COMPANY PROFILE',
    description: '企业身份、股权控制、主营业务、产品服务、经营模式、行业定位、核心竞争力、治理与战略。',
    allowedTypes: ['company_fact'],
  },
  {
    key: 'financial_characteristics',
    label: '经营与财务特征',
    shortLabel: '经营财务',
    englishLabel: 'FINANCIAL CHARACTERISTICS',
    description: '营收表现、收入构成、盈利能力、现金流、财务稳健性、营运效率、客户集中度与研发投入。',
    allowedTypes: ['company_fact'],
  },
  {
    key: 'major_event',
    label: '重大事件',
    shortLabel: '重大事件',
    englishLabel: 'MAJOR EVENTS',
    description: '控制权变更、重大重组、资本市场事项、财会事项、监管法律、治理人事、经营安全与重大合同。',
    allowedTypes: ['event'],
  },
  {
    key: 'tracking_issue',
    label: '持续跟踪事项',
    shortLabel: '持续跟踪',
    englishLabel: 'TRACKING & RISK ISSUES',
    description: '监管问询、财会/业务/合规跟进、承诺整改、重大项目推进及可独立拆分的风险观察事项。',
    allowedTypes: ['regulatory_issue', 'risk'],
  },
  {
    key: 'review_record',
    label: '历史审查与工作记录',
    shortLabel: '历史审查',
    englishLabel: 'REVIEW RECORDS',
    description: '审查意见、复核活动、核验结果、阶段结论、人工反馈及后续跟进安排（保留提出者归属）。',
    allowedTypes: ['review_record'],
  },
] as const;

export const CATEGORY_MAP: Record<MemoryCategory, CategoryMeta> = Object.fromEntries(
  MEMORY_CATEGORIES.map((item) => [item.key, item]),
) as Record<MemoryCategory, CategoryMeta>;

// Exact 41 topics frozen in src/domain/taxonomy.ts (10 + 8 + 10 + 7 + 6 = 41)
export const V13_TOPICS: readonly TopicMeta[] = [
  // 1. company_profile (10)
  { key: 'identity', category: 'company_profile', label: '企业身份', isCoreP0: true },
  { key: 'ownership', category: 'company_profile', label: '股权与控制', isCoreP0: true },
  { key: 'main_business', category: 'company_profile', label: '主营业务', isCoreP0: true },
  { key: 'products_services', category: 'company_profile', label: '产品与服务', isCoreP0: true },
  { key: 'business_model', category: 'company_profile', label: '经营模式', isCoreP0: true },
  { key: 'industry_position', category: 'company_profile', label: '行业定位', isCoreP0: true },
  { key: 'business_partners', category: 'company_profile', label: '客户与供应商' },
  { key: 'competitive_advantage', category: 'company_profile', label: '核心竞争力' },
  { key: 'organization', category: 'company_profile', label: '组织与治理' },
  { key: 'strategy', category: 'company_profile', label: '战略方向' },

  // 2. financial_characteristics (8)
  { key: 'revenue_performance', category: 'financial_characteristics', label: '营收表现', isCoreP0: true },
  { key: 'revenue_composition', category: 'financial_characteristics', label: '收入构成' },
  { key: 'profitability', category: 'financial_characteristics', label: '盈利能力', isCoreP0: true },
  { key: 'cash_flow', category: 'financial_characteristics', label: '现金流特征' },
  { key: 'financial_health', category: 'financial_characteristics', label: '财务健康与偿债' },
  { key: 'operating_efficiency', category: 'financial_characteristics', label: '营运效率' },
  { key: 'concentration_dependence', category: 'financial_characteristics', label: '集中度与依赖' },
  { key: 'rd_investment', category: 'financial_characteristics', label: '研发投入' },

  // 3. major_event (10)
  { key: 'ownership_control_change', category: 'major_event', label: '股权与控制权变更' },
  { key: 'major_restructuring', category: 'major_event', label: '重大资产重组' },
  { key: 'business_strategy_change', category: 'major_event', label: '业务与战略调整' },
  { key: 'capital_market_event', category: 'major_event', label: '资本市场事项' },
  { key: 'financial_accounting_event', category: 'major_event', label: '重大财会事项' },
  { key: 'regulatory_legal_event', category: 'major_event', label: '监管与法律事件' },
  { key: 'governance_personnel_event', category: 'major_event', label: '治理与高管变动' },
  { key: 'operation_safety_event', category: 'major_event', label: '经营与安全事件' },
  { key: 'major_contract_project', category: 'major_event', label: '重大合同与项目' },
  { key: 'other_material_event', category: 'major_event', label: '其他重大事项' },

  // 4. tracking_issue (7)
  { key: 'regulatory_attention', category: 'tracking_issue', label: '监管关注与问询' },
  { key: 'financial_accounting_followup', category: 'tracking_issue', label: '财会核查跟进' },
  { key: 'business_operation_followup', category: 'tracking_issue', label: '经营事项跟进' },
  { key: 'legal_compliance_followup', category: 'tracking_issue', label: '法律合规跟进' },
  { key: 'commitment_rectification', category: 'tracking_issue', label: '承诺与整改跟踪' },
  { key: 'major_project_followup', category: 'tracking_issue', label: '重大项目跟进' },
  { key: 'other_tracking', category: 'tracking_issue', label: '其他跟踪事项' },

  // 5. review_record (6)
  { key: 'review_opinion', category: 'review_record', label: '审查意见记录' },
  { key: 'review_activity', category: 'review_record', label: '核查与调研活动' },
  { key: 'verification_result', category: 'review_record', label: '核验结论记录' },
  { key: 'review_conclusion', category: 'review_record', label: '阶段审查结论' },
  { key: 'human_feedback', category: 'review_record', label: '人工复核反馈' },
  { key: 'followup_action', category: 'review_record', label: '后续跟进动作' },
] as const;

export const TOPIC_MAP: Record<string, TopicMeta> = Object.fromEntries(
  V13_TOPICS.map((item) => [item.key, item]),
);

export const TOPIC_ORDER: Record<string, number> = Object.fromEntries(
  V13_TOPICS.map((item, idx) => [item.key, idx]),
);

/** Returns true only for open/active risks (excludes resolved or unsubstantiated closed clues). */
export function isActiveRisk(memoryType: MemoryType, riskStatus: RiskStatus | null): boolean {
  return (
    memoryType === 'risk' &&
    riskStatus !== 'not_substantiated' &&
    riskStatus !== 'resolved'
  );
}

export const CORE_P0_TOPICS: readonly TopicMeta[] = V13_TOPICS.filter((item) => item.isCoreP0);

export const MEMORY_TYPE_LABELS: Record<MemoryType, string> = {
  company_fact: '企业事实/特征',
  event: '重大事件',
  regulatory_issue: '监管/跟踪事项',
  risk: '独立风险观察',
  review_record: '审查工作记录',
};

export const LIFECYCLE_LABELS: Record<LifecycleStatus, string> = {
  active: '当前有效',
  invalidated: '已失效',
};

export const VERIFICATION_LABELS: Record<VerificationStatus, string> = {
  verified: '已核实',
  pending: '待复核',
  unverified: '未核实',
  disputed: '存在争议',
};

export const TRACKING_LABELS: Record<TrackingStatus, string> = {
  pending: '待启动',
  in_progress: '推进中',
  waiting: '等待回复/进展',
  monitoring: '持续观察',
  completed: '已完成',
  terminated: '已终止',
  unknown: '状态未知',
};

export const RISK_LABELS: Record<RiskStatus, string> = {
  identified: '已识别风险',
  under_review: '核查评估中',
  resolved: '已化解/闭环',
  not_substantiated: '暂未证实',
};

export const EVENT_ACTION_LABELS: Record<EventAction, string> = {
  ADD: '新增记忆 (ADD)',
  UPDATE: '更新演进 (UPDATE)',
  FLAG_DISPUTE: '标记争议 (FLAG_DISPUTE)',
  INVALIDATE: '标记失效 (INVALIDATE)',
};

export const EVENT_SUBTYPE_LABELS: Record<EventSubtype, string> = {
  new: '新建主题认知',
  corroborate: '多源印证',
  refine: '补充细化',
  evolve: '事实演进',
  correct: '口径纠偏',
  status_change: '状态推进',
  conflict: '多源冲突存疑',
  invalid: '证伪/失效归档',
};
