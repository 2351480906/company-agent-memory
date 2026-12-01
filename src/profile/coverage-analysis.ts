import type { MemoryHit } from '../domain/memory.js';
import type { MemoryCategory } from '../domain/taxonomy.js';
import { categoryTopics } from '../domain/taxonomy.js';

const CATEGORY_ORDER: readonly MemoryCategory[] = [
  'company_profile',
  'financial_characteristics',
  'major_event',
  'tracking_issue',
  'review_record',
];

export interface MemoryCoverageAnalysis {
  coveredCount: number;
  totalCount: number;
  missingByCategory: ReadonlyArray<{ category: MemoryCategory; topics: readonly string[] }>;
  limitations: readonly string[];
}

export function analyzeMemoryCoverage(hits: readonly MemoryHit[]): MemoryCoverageAnalysis {
  const covered = new Set(hits.map((hit) => `${hit.metadata.memory_category}:${hit.metadata.topic_key}`));
  const missingByCategory = CATEGORY_ORDER.map((category) => ({
    category,
    topics: categoryTopics[category].filter((topic) => !covered.has(`${category}:${topic}`)),
  }));
  const totalCount = CATEGORY_ORDER.reduce((count, category) => count + categoryTopics[category].length, 0);
  const limitations: string[] = [
    `主题覆盖：${totalCount - missingByCategory.reduce((count, item) => count + item.topics.length, 0)}/${totalCount}；未记录不等于不存在，知识缺口不等于执行失败。`,
  ];

  for (const item of missingByCategory) {
    if (item.topics.length > 0) limitations.push(`未覆盖主题（${item.category}）：${item.topics.join('、')}`);
  }

  const disputed = hits.filter((hit) => hit.metadata.verification_status === 'disputed').map(memoryLabel);
  const pendingVerification = hits
    .filter((hit) => hit.metadata.verification_status === 'pending' || hit.metadata.verification_status === 'unverified')
    .map(memoryLabel);
  const openTracking = hits
    .filter((hit) => hit.metadata.tracking_status != null && !['completed', 'terminated'].includes(hit.metadata.tracking_status))
    .map((hit) => `${memoryLabel(hit)}(tracking=${hit.metadata.tracking_status})`);
  const openRisks = hits
    .filter((hit) => hit.metadata.risk_status === 'identified' || hit.metadata.risk_status === 'under_review')
    .map((hit) => `${memoryLabel(hit)}(risk=${hit.metadata.risk_status})`);
  const unsupportedRisks = hits
    .filter((hit) => hit.metadata.risk_status === 'not_substantiated')
    .map(memoryLabel);

  if (disputed.length > 0) limitations.push(`争议记忆（不得视为已裁决事实）：${disputed.join('、')}`);
  if (pendingVerification.length > 0) limitations.push(`待核验记忆（不得视为已核实事实）：${pendingVerification.join('、')}`);
  if (openTracking.length > 0) limitations.push(`未完成跟踪事项：${openTracking.join('、')}`);
  if (openRisks.length > 0) limitations.push(`未决风险：${openRisks.join('、')}`);
  if (unsupportedRisks.length > 0) {
    limitations.push(`当前证据不支持的风险记录（not_substantiated 不等于风险不存在）：${unsupportedRisks.join('、')}`);
  }

  return {
    coveredCount: totalCount - missingByCategory.reduce((count, item) => count + item.topics.length, 0),
    totalCount,
    missingByCategory,
    limitations,
  };
}

function memoryLabel(hit: MemoryHit): string {
  return `${hit.metadata.memory_id}@v${hit.metadata.version}`;
}
