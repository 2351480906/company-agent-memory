import { z } from 'zod';

export const trackingTopics = ['regulatory_attention', 'financial_accounting_followup', 'business_operation_followup', 'legal_compliance_followup', 'commitment_rectification', 'major_project_followup', 'other_tracking'] as const;
export const trackingStatuses = ['pending', 'in_progress', 'waiting', 'monitoring', 'completed', 'terminated', 'unknown'] as const;
export const riskStatuses = ['identified', 'under_review', 'resolved', 'not_substantiated'] as const;
export const trackingStatusSchema = z.enum(trackingStatuses);
export const riskStatusSchema = z.enum(riskStatuses);

export const categoryTopics = {
  tracking_issue: trackingTopics,
  company_profile: ['identity', 'ownership', 'main_business', 'products_services', 'business_model', 'industry_position', 'business_partners', 'competitive_advantage', 'organization', 'strategy'],
  financial_characteristics: ['revenue_performance', 'revenue_composition', 'profitability', 'cash_flow', 'financial_health', 'operating_efficiency', 'concentration_dependence', 'rd_investment'],
  major_event: ['ownership_control_change', 'major_restructuring', 'business_strategy_change', 'capital_market_event', 'financial_accounting_event', 'regulatory_legal_event', 'governance_personnel_event', 'operation_safety_event', 'major_contract_project', 'other_material_event'],
  review_record: ['review_opinion', 'review_activity', 'verification_result', 'review_conclusion', 'human_feedback', 'followup_action'],
} as const;
export const memoryCategorySchema = z.enum(['company_profile', 'financial_characteristics', 'major_event', 'tracking_issue', 'review_record']);
export const memoryTypes = ['company_fact', 'event', 'regulatory_issue', 'risk', 'review_record'] as const;
export const memoryTypeSchema = z.enum(memoryTypes);
export const topicKeys = [...categoryTopics.company_profile, ...categoryTopics.financial_characteristics, ...categoryTopics.major_event, ...categoryTopics.review_record, ...trackingTopics] as const;
export const topicKeySchema = z.enum(topicKeys);

// Configuration is trusted program input, never LLM output or request JSON.
export const contractPolicySchema = z.object({
  decision_reference: z.string().min(1),
  tracking_topics: z.array(z.string().min(1)),
  tracking_statuses: z.array(z.string().min(1)),
  risk_statuses: z.array(z.string().min(1)),
  independent_risk_enabled: z.boolean(),
}).strict();
export type ContractPolicy = z.infer<typeof contractPolicySchema>;
export const pendingPolicy: ContractPolicy = {
  decision_reference: 'V1.3-contract-decisions:pending', tracking_topics: [], tracking_statuses: [], risk_statuses: [], independent_risk_enabled: false,
};
export type MemoryCategory = z.infer<typeof memoryCategorySchema>;
export type MemoryType = z.infer<typeof memoryTypeSchema>;
// Default entry points share this approved policy. Pending mode remains explicit only.
export const formalPolicy: ContractPolicy = {
  decision_reference: 'V1.3-contract-decisions:1.3.0:2026-11-26',
  tracking_topics: [...trackingTopics], tracking_statuses: [...trackingStatuses],
  risk_statuses: [...riskStatuses], independent_risk_enabled: true,
};
export type TrackingStatus = z.infer<typeof trackingStatusSchema>;
export type RiskStatus = z.infer<typeof riskStatusSchema>;
export type TopicKey = z.infer<typeof topicKeySchema>;
