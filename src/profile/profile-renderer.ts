/**
 * 企业总览 profile.md 确定性渲染器（不调用 LLM，不写入正式记忆库）。
 * 按 REQUIREMENTS.md §8.1 组织前五类 41 主题结构化总览：
 * - 失效记忆不进入总览；
 * - 明确标注 memory_id@vN、核验状态（含 disputed / unverified）、时间、跟踪/风险状态与来源引用数；
 * - 核心 P0 空主题标明“暂无足够资料”并汇总至 information_gaps。
 */
import type { MemoryHit } from '../domain/memory.js';
import type { MemoryCategory } from '../domain/taxonomy.js';
import { categoryTopics } from '../domain/taxonomy.js';
import { analyzeMemoryCoverage } from './coverage-analysis.js';

export interface RenderedProfile {
  body: string;
  source_memories: Array<{ memory_id: string; version: number }>;
  information_gaps: string[];
}

const CATEGORY_ORDER: readonly MemoryCategory[] = [
  'company_profile',
  'financial_characteristics',
  'major_event',
  'tracking_issue',
  'review_record',
];

const CATEGORY_LABELS: Readonly<Record<MemoryCategory, string>> = {
  company_profile: '一、企业基础画像',
  financial_characteristics: '二、经营与财务特征',
  major_event: '三、重大事件',
  tracking_issue: '四、持续跟踪事项',
  review_record: '五、历史审查与工作记录',
};

const TOPIC_LABELS: Readonly<Record<string, string>> = {
  // company_profile
  identity: '企业基本信息',
  ownership: '股权与控制结构',
  main_business: '主营业务',
  products_services: '产品与服务',
  business_model: '商业与经营模式',
  industry_position: '行业与产业链',
  business_partners: '重要交易对手方',
  competitive_advantage: '核心竞争力',
  organization: '组织与治理',
  strategy: '长期战略定位',
  // financial_characteristics
  revenue_performance: '收入规模与增长',
  revenue_composition: '收入结构与业务贡献',
  profitability: '盈利能力',
  cash_flow: '现金流与资金状况',
  financial_health: '财务结构与偿债能力',
  operating_efficiency: '运营效率',
  concentration_dependence: '客户与供应商集中度',
  rd_investment: '研发与资本投入',
  // major_event
  ownership_control_change: '股权与控制权变更',
  major_restructuring: '重大资产重组',
  business_strategy_change: '重大业务与战略变化',
  capital_market_event: '资本市场事件',
  financial_accounting_event: '财务与会计重大事项',
  regulatory_legal_event: '监管与法律事件',
  governance_personnel_event: '公司治理与管理层变动',
  operation_safety_event: '生产经营与安全事件',
  major_contract_project: '重大合同与项目',
  other_material_event: '其他重大事件',
  // tracking_issue
  regulatory_attention: '监管关注事项',
  financial_accounting_followup: '财务与会计跟踪',
  business_operation_followup: '经营业务跟踪',
  legal_compliance_followup: '法律与合规跟踪',
  commitment_rectification: '承诺与整改跟踪',
  major_project_followup: '重大项目跟踪',
  other_tracking: '其他持续跟踪事项',
  // review_record
  review_opinion: '审查意见与关注点',
  review_activity: '核查过程与工作记录',
  verification_result: '核查结果与发现',
  review_conclusion: '审查结论与判断',
  human_feedback: '人工反馈与意见修正',
  followup_action: '后续工作与跟进任务',
};

const P0_CORE_TOPICS: Readonly<Record<'company_profile' | 'financial_characteristics', readonly string[]>> = {
  company_profile: [
    'identity',
    'ownership',
    'main_business',
    'products_services',
    'business_model',
    'industry_position',
  ],
  financial_characteristics: [
    'revenue_performance',
    'revenue_composition',
    'profitability',
    'cash_flow',
    'financial_health',
    'concentration_dependence',
  ],
};

const VERIFICATION_LABELS: Readonly<Record<string, string>> = {
  verified: '已核实(verified)',
  unverified: '未核实(unverified)',
  pending: '待核实(pending)',
  disputed: '存在争议(disputed)',
};

function formatTimeSummary(hit: MemoryHit): string | null {
  const m = hit.metadata;
  const parts: string[] = [];
  if (m.report_periods && m.report_periods.length > 0) {
    parts.push(`报告期：${m.report_periods.join('、')}`);
  }
  if (m.event_time) parts.push(`事件时间：${m.event_time}`);
  if (m.work_time) parts.push(`工作时间：${m.work_time}`);
  if (m.effective_from || m.effective_to) {
    parts.push(`适用期：${m.effective_from ?? '未限定'} ~ ${m.effective_to ?? '至今'}`);
  }
  if (m.status_as_of) parts.push(`状态截至：${m.status_as_of}`);
  return parts.length > 0 ? parts.join('；') : null;
}

function topicSortIndex(category: MemoryCategory, topicKey: string): number {
  const list: readonly string[] = categoryTopics[category];
  const idx = list.indexOf(topicKey);
  return idx === -1 ? list.length : idx;
}

export function sanitizeHeadingText(text: string): string {
  return text
    .replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/([#`*_[\]<>])/g, '\\$1')
    .trim();
}

export function sanitizeSingleLineMarkdown(text: string): string {
  return text
    .replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isNonParagraphBlockLine(line: string): boolean {
  return (
    line.trim() === '' ||
    /^\s{0,3}#{1,6}(?:\s|$)/.test(line) ||
    /^\s{0,3}>/.test(line) ||
    /^\s{0,3}(?:[-*+]|\d+[.)])\s/.test(line) ||
    /^\s{0,3}(?:`{3,}|~{3,})/.test(line) ||
    /^\s{0,3}(?:[-*_]\s*){3,}$/.test(line)
  );
}

/**
 * 将记忆正文中的 Markdown 标题（ATX `#..######` 与 Setext `===`/`---`）统一下移三级（上限 h6），
 * 并按围栏字符与长度精确追踪代码块，防止破坏外层章节结构。
 */
export function demoteBodyMarkdownHeadings(body: string): string {
  const lines = body.trim().split(/\r?\n/);
  const output: string[] = [];
  const inFenceFlags: boolean[] = [];
  let fence: { char: '`' | '~'; length: number } | null = null;

  for (const line of lines) {
    if (fence !== null) {
      const closeMatch = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (
        closeMatch &&
        closeMatch[1]![0] === fence.char &&
        closeMatch[1]!.length >= fence.length
      ) {
        fence = null;
      }
      output.push(line);
      inFenceFlags.push(true);
      continue;
    }

    const openMatch = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (openMatch) {
      const marker = openMatch[1]!;
      const rest = openMatch[2] ?? '';
      const char = marker[0] as '`' | '~';
      if (char === '~' || !rest.includes('`')) {
        fence = { char, length: marker.length };
        output.push(line);
        inFenceFlags.push(true);
        continue;
      }
    }

    const setextMatch = /^\s{0,3}(=+|-+)\s*$/.exec(line);
    if (setextMatch && output.length > 0) {
      const lastIdx = output.length - 1;
      if (!inFenceFlags[lastIdx] && !isNonParagraphBlockLine(output[lastIdx]!)) {
        let startIdx = lastIdx;
        while (
          startIdx > 0 &&
          !inFenceFlags[startIdx - 1] &&
          !isNonParagraphBlockLine(output[startIdx - 1]!)
        ) {
          startIdx -= 1;
        }
        const headingText = output
          .slice(startIdx)
          .map((l) => l.trim())
          .join(' ');
        const baseLevel = setextMatch[1]![0] === '=' ? 1 : 2;
        const demotedLevel = Math.min(6, baseLevel + 3);
        output.splice(startIdx);
        inFenceFlags.splice(startIdx);
        output.push(`${'#'.repeat(demotedLevel)} ${headingText}`);
        inFenceFlags.push(false);
        continue;
      }
    }

    const atxMatch = /^(\s{0,3})(#{1,6})(\s+.*|\s*)$/.exec(line);
    if (atxMatch) {
      const level = Math.min(6, atxMatch[2]!.length + 3);
      output.push(`${atxMatch[1]}${'#'.repeat(level)}${atxMatch[3]}`);
      inFenceFlags.push(false);
      continue;
    }

    output.push(line);
    inFenceFlags.push(false);
  }

  return output.join('\n');
}

export function renderCompanyProfile(params: {
  companyId: string;
  companyName?: string;
  generatedAt: string;
  asOf: string | null;
  hits: readonly MemoryHit[];
  untraceableMemoryKeys?: readonly string[];
  extraGaps?: readonly string[];
}): RenderedProfile {
  const activeHits = params.hits.filter((hit) => hit.metadata.lifecycle_status === 'active');
  const untraceableMemoryKeys = new Set(params.untraceableMemoryKeys ?? []);

  // 按五类固定顺序 -> 分类内主题顺序 -> memory_id 确定性排序
  const sortedHits = [...activeHits].sort((a, b) => {
    const catDiff =
      CATEGORY_ORDER.indexOf(a.metadata.memory_category) -
      CATEGORY_ORDER.indexOf(b.metadata.memory_category);
    if (catDiff !== 0) return catDiff;
    const topicDiff =
      topicSortIndex(a.metadata.memory_category, a.metadata.topic_key) -
      topicSortIndex(b.metadata.memory_category, b.metadata.topic_key);
    if (topicDiff !== 0) return topicDiff;
    return a.metadata.memory_id.localeCompare(b.metadata.memory_id);
  });

  const seenMem = new Set<string>();
  const sourceMemories: Array<{ memory_id: string; version: number }> = [];
  for (const hit of sortedHits) {
    const key = `${hit.metadata.memory_id}@${hit.metadata.version}`;
    if (!seenMem.has(key)) {
      seenMem.add(key);
      sourceMemories.push({
        memory_id: hit.metadata.memory_id,
        version: hit.metadata.version,
      });
    }
  }

  const hitsByCategory = new Map<MemoryCategory, MemoryHit[]>();
  for (const cat of CATEGORY_ORDER) hitsByCategory.set(cat, []);
  for (const hit of sortedHits) {
    hitsByCategory.get(hit.metadata.memory_category)!.push(hit);
  }

  const informationGaps: string[] = [];
  const gapSeen = new Set<string>();
  const addGap = (msg: string) => {
    if (!gapSeen.has(msg)) {
      gapSeen.add(msg);
      informationGaps.push(msg);
    }
  };

  const coverage = analyzeMemoryCoverage(sortedHits);
  for (const limitation of coverage.limitations) addGap(limitation);

  for (const cat of ['company_profile', 'financial_characteristics'] as const) {
    const coveredTopics = new Set(hitsByCategory.get(cat)!.map((h) => h.metadata.topic_key));
    for (const topic of P0_CORE_TOPICS[cat]) {
      if (!coveredTopics.has(topic)) {
        addGap(`核心主题暂无足够资料：${CATEGORY_LABELS[cat]} / ${TOPIC_LABELS[topic] ?? topic} (${topic})`);
      }
    }
  }

  const disputedIds: string[] = [];
  const unverifiedIds: string[] = [];
  for (const hit of sortedHits) {
    const tag = `${hit.metadata.memory_id}@v${hit.metadata.version}`;
    if (hit.metadata.verification_status === 'disputed') disputedIds.push(tag);
    else if (hit.metadata.verification_status !== 'verified') unverifiedIds.push(tag);
  }
  if (disputedIds.length > 0) {
    addGap(`存在未解决的事实争议，读取时需重点核验：${disputedIds.join('、')}`);
  }
  if (unverifiedIds.length > 0) {
    addGap(`包含尚未完成正式核验的记忆：${unverifiedIds.join('、')}`);
  }
  for (const extra of params.extraGaps ?? []) {
    if (extra.trim()) addGap(extra.trim());
  }

  const lines: string[] = [];
  const safeCompanyName = params.companyName ? sanitizeHeadingText(params.companyName) : undefined;
  const displayCompany = safeCompanyName
    ? `${safeCompanyName} (${params.companyId})`
    : params.companyId;
  lines.push(`# 企业长期记忆总览：${displayCompany}`);
  lines.push('');
  lines.push(`- 生成时间：${params.generatedAt}`);
  lines.push(`- 截止时间（as_of）：${params.asOf ?? '当前最新状态'}`);
  lines.push(
    `- 引用正式记忆（${sourceMemories.length} 条）：${
      sourceMemories.length > 0
        ? sourceMemories.map((m) => `${m.memory_id}@v${m.version}`).join('、')
        : '无'
    }`,
  );
  lines.push('- 说明：本总览为基于前五类正式记忆按需汇总的派生视图，不是独立权威事实来源，亦非第六类企业综合观察。');
  lines.push('');
  lines.push('## 主题覆盖与缺口');
  lines.push('');
  lines.push(`- 主题覆盖：${coverage.coveredCount}/${coverage.totalCount}`);
  lines.push('- 解释：未记录不等于不存在；知识缺口不等于执行失败。');
  for (const item of coverage.missingByCategory) {
    lines.push(`- ${item.category} 未覆盖：${item.topics.length > 0 ? item.topics.join('、') : '无'}`);
  }

  for (const category of CATEGORY_ORDER) {
    lines.push('');
    lines.push(`## ${CATEGORY_LABELS[category]}`);
    const items = hitsByCategory.get(category)!;
    if (items.length === 0) {
      lines.push('');
      lines.push('暂无足够资料。');
      continue;
    }

    // 针对基础画像与经营财务，标注核心 P0 缺失主题
    if (category === 'company_profile' || category === 'financial_characteristics') {
      const covered = new Set(items.map((h) => h.metadata.topic_key));
      const missingLabels = P0_CORE_TOPICS[category]
        .filter((t) => !covered.has(t))
        .map((t) => TOPIC_LABELS[t] ?? t);
      if (missingLabels.length > 0) {
        lines.push('');
        lines.push(`> 暂无足够资料的核心主题：${missingLabels.join('、')}`);
      }
    }

    for (const hit of items) {
      const m = hit.metadata;
      const topicLabel = TOPIC_LABELS[m.topic_key] ?? m.topic_key;
      const safeTitle = sanitizeHeadingText(m.title);
      lines.push('');
      lines.push(`### [${topicLabel}] ${safeTitle}（${m.memory_id}@v${m.version}）`);

      const metaTags = [
        `类型：${m.memory_type}`,
        `核验状态：${VERIFICATION_LABELS[m.verification_status] ?? m.verification_status}`,
      ];
      if (m.tracking_status) metaTags.push(`跟踪进度：${m.tracking_status}`);
      if (m.risk_status) metaTags.push(`风险状态：${m.risk_status}`);
      const timeDesc = formatTimeSummary(hit);
      if (timeDesc) metaTags.push(timeDesc);
      metaTags.push(`来源引用数：${m.source_refs.length}`);
      lines.push(`- 元信息：${metaTags.join(' ｜ ')}`);

      if (untraceableMemoryKeys.has(`${m.memory_id}@${m.version}`)) {
        lines.push('> 【来源不可追溯】该正式记忆的部分或全部来源当前不可用；保留正文展示，但不得将其用于综合分析。');
      }

      if (m.verification_status === 'disputed') {
        lines.push('> 【争议提示】该记忆处于 disputed 状态，包含尚未裁决的矛盾证据，请结合双方原始来源核实。');
      } else if (m.verification_status !== 'verified') {
        lines.push(`> 【核验限定】该记忆当前为 ${m.verification_status} 状态，不得直接等同于已核实事实。`);
      }

      lines.push('');
      lines.push(demoteBodyMarkdownHeadings(hit.body));
    }
  }

  lines.push('');
  lines.push('## 信息缺口与限定说明');
  lines.push('');
  if (informationGaps.length === 0) {
    lines.push('前五类核心主题均已覆盖且无未核验或争议缺口。');
  } else {
    for (const gap of informationGaps) {
      lines.push(`- ${gap}`);
    }
  }

  return {
    body: lines.join('\n'),
    source_memories: sourceMemories,
    information_gaps: informationGaps,
  };
}
