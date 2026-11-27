import { createHash } from 'node:crypto';
import type { MemoryMetadata, TopicKey } from '../domain/contracts.js';

export const domainLexicon = Object.freeze([
  '机器人', '新能源汽车', '监管问询', '主营', '主营业务', '营业收入', '净利润', '现金流', '研发投入',
  '控股股东', '实际控制人', '重大资产重组', '关联交易', '审计意见', '内部控制', '持续经营',
  '风险警示', '行政处罚', '诉讼仲裁', '承诺履行', '整改进展', '重大合同', '重大项目',
]);

export const topicLabels: Readonly<Record<TopicKey, string>> = Object.freeze({
  identity: '企业身份', ownership: '股权结构', main_business: '主营业务', products_services: '产品与服务',
  business_model: '商业模式', industry_position: '行业地位', business_partners: '商业伙伴', competitive_advantage: '竞争优势',
  organization: '组织架构', strategy: '发展战略', revenue_performance: '收入表现', revenue_composition: '收入构成',
  profitability: '盈利能力', cash_flow: '现金流', financial_health: '财务健康', operating_efficiency: '经营效率',
  concentration_dependence: '集中度与依赖', rd_investment: '研发投入', ownership_control_change: '控制权变更',
  major_restructuring: '重大资产重组', business_strategy_change: '经营战略变化', capital_market_event: '资本市场事件',
  financial_accounting_event: '财务会计事件', regulatory_legal_event: '监管法律事件', governance_personnel_event: '治理与人事事件',
  operation_safety_event: '经营安全事件', major_contract_project: '重大合同项目', other_material_event: '其他重大事件',
  review_opinion: '审查意见', review_activity: '审查活动', verification_result: '核验结果', review_conclusion: '审查结论',
  human_feedback: '人工反馈', followup_action: '后续行动', regulatory_attention: '监管关注',
  financial_accounting_followup: '财务会计跟踪', business_operation_followup: '经营跟踪', legal_compliance_followup: '法律合规跟踪',
  commitment_rectification: '承诺整改', major_project_followup: '重大项目跟踪', other_tracking: '其他跟踪事项',
});

export function normalizeIndexText(text: string): string {
  return text.normalize('NFKC').replaceAll('\r\n', '\n').replaceAll('\r', '\n');
}

export function memoryIndexText(metadata: Pick<MemoryMetadata, 'title' | 'topic_key'>, body: string): string {
  const label = topicLabels[metadata.topic_key as TopicKey];
  if (!label) throw new Error('Unknown Memory topic label');
  return normalizeIndexText(`${metadata.title}\n${label}\n${body}`);
}

function normalizedDictionary(dictionary: readonly string[]): string[] {
  return [...new Set(dictionary.map(word => normalizeIndexText(word).toLowerCase()).filter(word => word.length > 0))]
    .sort((a, b) => Array.from(b).length - Array.from(a).length || a.localeCompare(b, 'zh-CN'));
}

export function tokenize(text: string, dictionary: readonly string[] = domainLexicon): string[] {
  const normalized = normalizeIndexText(text).toLowerCase();
  const words = normalizedDictionary(dictionary);
  const segments = Array.from(new Intl.Segmenter('zh-CN', { granularity: 'word' }).segment(normalized));
  const tokens: string[] = [];
  let coveredUntil = 0;
  for (const segment of segments) {
    if (segment.index < coveredUntil) continue;
    const phrase = words.find(word => normalized.startsWith(word, segment.index));
    if (phrase) {
      tokens.push(phrase);
      coveredUntil = segment.index + phrase.length;
    } else if (segment.isWordLike) tokens.push(segment.segment.toLowerCase());
  }
  return tokens;
}

export function safeMatch(text: string, dictionary: readonly string[] = domainLexicon): string {
  return tokenize(text, dictionary).map(token => `"${token.replaceAll('"', '""')}"`).join(' AND ');
}

export interface LexicalDescriptor {
  readonly recipe: 'fts-zh-v2';
  readonly icu: string;
  readonly dictionary_sha256: string;
}

export function lexicalDescriptor(companyDictionary: readonly string[] = []): LexicalDescriptor {
  const dictionary = normalizedDictionary([...domainLexicon, ...companyDictionary]);
  return Object.freeze({
    recipe: 'fts-zh-v2', icu: process.versions.icu ?? 'unknown',
    dictionary_sha256: createHash('sha256').update(JSON.stringify(dictionary), 'utf8').digest('hex'),
  });
}
