/**
 * Deterministic presentation-only MemoryWorkbenchClient implementation over synthetic V1.3 data.
 * Supports multi-company conversations, automatic immutable memory capture (default pending),
 * and manual versioned edits in frontend demo memory.
 */

import { DEMO_COMPANIES, type CompanyDataset } from './demo-data.js';
import type {
  AutoMemoryCaptureView,
  ChatAttachmentView,
  ChatMessageView,
  ChatSessionView,
  DetectedCompanyRef,
  ManualMemoryEditInput,
  ManualMemoryEditResult,
  TurnExecutionResult,
} from './chat-types.js';
import type {
  CategorySummaryView,
  CompanyOverview,
  CompanyProfileView,
  CompanySynthesisView,
  MemoryEventView,
  MemoryRecordView,
  MemorySnapshotView,
  MemoryWorkbenchClient,
  ResearchCitationView,
  ResearchQueryInput,
  ResearchQueryView,
  SourceDocumentView,
  SourceSegmentView,
  SynthesisCitationRef,
  SynthesisDimensionView,
} from './memory-client.js';
import {
  CATEGORY_MAP,
  CORE_P0_TOPICS,
  isActiveRisk,
  LIFECYCLE_LABELS,
  MEMORY_CATEGORIES,
  RISK_LABELS,
  TOPIC_MAP,
  TRACKING_LABELS,
  V13_TOPICS,
  VERIFICATION_LABELS,
} from './taxonomy.js';

function cloneDatasets(): CompanyDataset[] {
  return structuredClone(DEMO_COMPANIES) as CompanyDataset[];
}

function isAtOrBefore(timestamp: string, asOf: string | null): boolean {
  if (!asOf) return true;
  return timestamp <= asOf;
}

function resolveMemoriesAtAsOf(dataset: CompanyDataset, asOf: string | null): MemoryRecordView[] {
  const records: MemoryRecordView[] = [];
  for (const [memoryId, versions] of Object.entries(dataset.memory_histories)) {
    const visible = versions.filter((snap) => isAtOrBefore(snap.changed_at, asOf));
    if (visible.length === 0) continue;
    records.push({
      memory_id: memoryId,
      company_id: dataset.company.company_id,
      current: visible[0]!,
      versions: visible,
      is_as_of_historical: asOf !== null && visible[0]!.version !== versions[0]!.version,
    });
  }
  return records;
}

function resolveSourcesAtAsOf(dataset: CompanyDataset, asOf: string | null): SourceDocumentView[] {
  const result: SourceDocumentView[] = [];
  for (const doc of dataset.sources) {
    const segments = doc.segments.filter((seg) => isAtOrBefore(seg.available_at, asOf));
    if (segments.length === 0) continue;
    result.push({ ...doc, segments });
  }
  return result;
}

function resolveAnchorInDataset(
  dataset: CompanyDataset,
  anchor: string,
): { source: SourceDocumentView; segment: SourceSegmentView } | undefined {
  for (const source of dataset.sources) {
    const segment = source.segments.find((item) => item.anchor === anchor);
    if (segment) return { source, segment };
  }
  return undefined;
}

function toSynthesisRef(snap: MemorySnapshotView): SynthesisCitationRef {
  return {
    memory_id: snap.memory_id,
    version: snap.version,
    title: snap.title,
    category: snap.memory_category,
    topic_key: snap.topic_key,
    verification_status: snap.verification_status,
    risk_status: snap.risk_status,
  };
}

function matchesKeyword(snap: MemorySnapshotView, query: string, stripNames: string[] = []): boolean {
  const rawClean = query.toLowerCase().trim();
  if (!rawClean) return true;
  let stripped = rawClean;
  for (const name of stripNames) {
    if (name) stripped = stripped.replaceAll(name.toLowerCase(), '');
  }
  const clean = stripped.trim() || rawClean;
  const topicLabel = TOPIC_MAP[snap.topic_key]?.label ?? '';
  const catLabel = CATEGORY_MAP[snap.memory_category]?.label ?? '';
  const haystack = `${snap.memory_id} ${snap.title} ${snap.body} ${topicLabel} ${catLabel}`.toLowerCase();
  if (haystack.includes(clean)) return true;
  return snap.keywords.some((kw) => clean.includes(kw.toLowerCase()));
}

function detectIntent(text: string): 'synthesis' | 'capture' | 'query' {
  const trimmed = text.trim();
  if (/(综合观察|综合研判|整体研判|综合分析|synthesis)/i.test(trimmed)) {
    return 'synthesis';
  }
  if (
    /^(补充调研|记录一条|新增调研|调研记录|访谈记录|记录一下|更新记忆|补充信息|备注：|调研：|据调研|刚刚获悉|最新进展：)/.test(
      trimmed,
    ) ||
    /(新增.*定点|补充.*调研|记入记忆|沉淀.*记忆|最新调研显示|现场访谈获悉)/.test(trimmed)
  ) {
    return 'capture';
  }
  return 'query';
}

export class DemoMemoryClient implements MemoryWorkbenchClient {
  readonly mode = 'demo' as const;
  private datasets: CompanyDataset[];
  private dynamicSeq = 1;

  constructor() {
    this.datasets = cloneDatasets();
  }

  resetDemoState(): void {
    this.datasets = cloneDatasets();
    this.dynamicSeq = 1;
  }

  private getDataset(companyId: string): CompanyDataset {
    return this.datasets.find((item) => item.company.company_id === companyId) ?? this.datasets[0]!;
  }

  /** Detects ALL companies referenced in a user message (supports 0, 1, or multiple companies per turn). */
  detectCompaniesFromText(text: string): string[] {
    const lower = text.toLowerCase();
    const found: string[] = [];
    const add = (id: string) => {
      if (!found.includes(id)) found.push(id);
    };

    for (const ds of this.datasets) {
      const c = ds.company;
      if (
        lower.includes(c.name.toLowerCase()) ||
        lower.includes(c.code.toLowerCase()) ||
        lower.includes(c.company_id.toLowerCase())
      ) {
        add(c.company_id);
      }
    }

    if (/(旭阳|特种树脂厂|成品周转仓|华东新材料扩产)/.test(text)) {
      add('COMP-XUYANG');
    }
    if (/(清禾|光学膜|功能膜|涂布|voc|34\.1%|36\.8%)/i.test(text)) {
      add('COMP-QINGHE');
    }
    if (/(星澜|光电装备|激光|光学镜头|封测|5,420|5420|1\.15)/.test(text)) {
      add('COMP-XINGLAN');
    }
    if (/(华辰|mems|imu|车规|aec-q100|资本化)/i.test(text)) {
      add('COMP-HUACHEN');
    }
    if (/(明远|智控|伺服|运动控制|164天|164 天)/.test(text)) {
      add('COMP-MINGYUAN');
    }
    if (/(泽瑞|生物酶|菌株|转氨酶|46\.5%)/.test(text)) {
      add('COMP-ZERUI');
    }
    return found;
  }

  listCompanies(): CompanyOverview[] {
    return this.datasets.map((item) => item.company);
  }

  getCompany(companyId: string): CompanyOverview {
    return this.getDataset(companyId).company;
  }

  getQuickQuestions(companyId: string): readonly string[] {
    return this.getDataset(companyId).quick_questions;
  }

  getProfileQuickAsks(companyId: string): readonly { label: string; query: string }[] {
    return this.getDataset(companyId).profile_quick_asks;
  }

  listSources(companyId: string, asOf: string | null): SourceDocumentView[] {
    return resolveSourcesAtAsOf(this.getDataset(companyId), asOf);
  }

  resolveAnchor(
    companyId: string,
    anchor: string,
  ): { source: SourceDocumentView; segment: SourceSegmentView } | undefined {
    return resolveAnchorInDataset(this.getDataset(companyId), anchor);
  }

  getMemoryRecord(companyId: string, memoryId: string, asOf: string | null): MemoryRecordView | undefined {
    return resolveMemoriesAtAsOf(this.getDataset(companyId), asOf).find((item) => item.memory_id === memoryId);
  }

  listMemoryEvents(companyId: string, asOf: string | null): MemoryEventView[] {
    const dataset = this.getDataset(companyId);
    const out: MemoryEventView[] = [];
    for (const evt of dataset.events) {
      if (!isAtOrBefore(evt.changed_at, asOf)) continue;
      const history = dataset.memory_histories[evt.memory_id] ?? [];
      const afterSnap = history.find((item) => item.version === evt.to_version);
      if (!afterSnap) continue;
      const beforeSnap = evt.from_version ? (history.find((item) => item.version === evt.from_version) ?? null) : null;
      out.push({ ...evt, before_snapshot: beforeSnap, after_snapshot: afterSnap });
    }
    return out;
  }

  getCompanyProfile(companyId: string, asOf: string | null): CompanyProfileView {
    const dataset = this.getDataset(companyId);
    const allRecords = resolveMemoriesAtAsOf(dataset, asOf);
    const activeMemories = allRecords.filter((rec) => rec.current.lifecycle_status === 'active');
    const invalidatedCount = allRecords.length - activeMemories.length;
    const disputedCount = activeMemories.filter((rec) => rec.current.verification_status === 'disputed').length;
    const riskCount = activeMemories.filter((rec) =>
      isActiveRisk(rec.current.memory_type, rec.current.risk_status),
    ).length;

    const coveredTopicKeys = new Set(activeMemories.map((rec) => rec.current.topic_key));
    const coreCovered = CORE_P0_TOPICS.filter((topic) => coveredTopicKeys.has(topic.key)).length;
    const corePct = Math.round((coreCovered / CORE_P0_TOPICS.length) * 100);

    const categoriesSummary: CategorySummaryView[] = MEMORY_CATEGORIES.map((cat) => {
      const catTopics = V13_TOPICS.filter((t) => t.category === cat.key);
      const catMemories = activeMemories.filter((m) => m.current.memory_category === cat.key);
      const covered = new Set(catMemories.map((m) => m.current.topic_key)).size;
      return {
        category: cat.key,
        active_count: catMemories.length,
        disputed_count: catMemories.filter((m) => m.current.verification_status === 'disputed').length,
        risk_count: catMemories.filter((m) => m.current.memory_type === 'risk').length,
        total_topics: catTopics.length,
        covered_topics: covered,
      };
    });

    const gaps = V13_TOPICS.filter((t) => !coveredTopicKeys.has(t.key)).map((t) => ({
      category: t.category,
      topic_key: t.key,
      label: t.label,
      is_core_p0: Boolean(t.isCoreP0),
    }));

    const activeAnchors = new Set(activeMemories.flatMap((m) => m.current.source_refs.map((ref) => ref.anchor)));
    const totalSnapshots = allRecords.reduce((sum, rec) => sum + rec.versions.length, 0);
    const events = this.listMemoryEvents(companyId, asOf);

    return {
      company: dataset.company,
      as_of: asOf,
      generated_at: asOf ?? `${dataset.company.latest_cutoff_label}T16:00:00Z`,
      stale: false,
      memories: activeMemories,
      all_memories_count: allRecords.length,
      invalidated_count: invalidatedCount,
      disputed_count: disputedCount,
      risk_count: riskCount,
      categories_summary: categoriesSummary,
      core_topics_covered: coreCovered,
      core_topics_total: CORE_P0_TOPICS.length,
      core_coverage_pct: corePct,
      information_gaps: gaps,
      total_snapshots: totalSnapshots,
      active_evidence_anchors: activeAnchors.size,
      latest_event: events[0] ?? null,
    };
  }

  getCompanySynthesis(
    companyId: string,
    asOf: string | null,
    queryText = '请结合当前有效长期记忆，生成企业综合研判观察（区分事实、争议、风险假设与信息缺口）。',
  ): CompanySynthesisView {
    const profile = this.getCompanyProfile(companyId, asOf);
    const active = profile.memories;
    const byCategory = (cat: MemorySnapshotView['memory_category']) =>
      active.filter((rec) => rec.current.memory_category === cat).map((rec) => rec.current);

    const profileSnaps = byCategory('company_profile');
    const finSnaps = byCategory('financial_characteristics');
    const eventSnaps = byCategory('major_event');
    const trackSnaps = byCategory('tracking_issue');
    const reviewSnaps = byCategory('review_record');

    const citedMap = new Map<string, SynthesisCitationRef>();
    const collectRefs = (snaps: MemorySnapshotView[]): SynthesisCitationRef[] => {
      const refs = snaps.map(toSynthesisRef);
      for (const ref of refs) {
        citedMap.set(`${ref.memory_id}@v${ref.version}`, ref);
      }
      return refs;
    };

    const cautionMemories = active
      .map((rec) => rec.current)
      .filter(
        (snap) =>
          snap.verification_status === 'disputed' ||
          snap.verification_status === 'unverified' ||
          snap.verification_status === 'pending',
      )
      .map(toSynthesisRef);

    const activeRiskSnaps = active
      .map((r) => r.current)
      .filter((s) => isActiveRisk(s.memory_type, s.risk_status));
    const disputedSnaps = active
      .map((r) => r.current)
      .filter((s) => s.verification_status === 'disputed');

    const dimensions: SynthesisDimensionView[] = [
      {
        key: 'overall_posture',
        title: '业务与经营脉络',
        summary:
          profileSnaps.length > 0
            ? [
                ...profileSnaps.slice(0, 2).map((s) => s.impression ?? s.title),
                ...finSnaps.slice(0, 1).map((s) => s.impression ?? s.title),
              ].join('；') + '。'
            : '当前截止时点下基础画像材料有限，尚不足以形成完整经营态势判断。',
        highlights: [
          ...profileSnaps.slice(0, 2).map((s) => `${TOPIC_MAP[s.topic_key]?.label ?? s.topic_key}：${s.impression ?? s.title}`),
          ...finSnaps.slice(0, 2).map((s) => `${TOPIC_MAP[s.topic_key]?.label ?? s.topic_key}：${s.impression ?? s.title}`),
        ],
        citations: collectRefs([...profileSnaps.slice(0, 2), ...finSnaps.slice(0, 2)]),
      },
      {
        key: 'cross_dimension_clues',
        title: '关键事项与跟踪进展',
        summary:
          trackSnaps.length > 0 || eventSnaps.length > 0
            ? [
                ...eventSnaps.slice(0, 1).map((s) => s.impression ?? s.title),
                ...trackSnaps.slice(0, 2).map((s) => s.impression ?? s.title),
              ].join('；') + '。'
            : '当前截止时点尚无重大事项更新或持续跟踪记录，建议随定期报告持续监测。',
        highlights: [
          ...eventSnaps.map((s) => `${TOPIC_MAP[s.topic_key]?.label ?? s.topic_key}：${s.impression ?? s.title}`),
          ...trackSnaps.map(
            (s) =>
              `${TOPIC_MAP[s.topic_key]?.label ?? s.topic_key}（${TRACKING_LABELS[s.tracking_status ?? 'unknown']}）：${s.impression ?? s.title}`,
          ),
        ],
        citations: collectRefs([...eventSnaps, ...trackSnaps]),
      },
      {
        key: 'highlights_and_disputes',
        title: '争议分歧与风险边界',
        summary:
          disputedSnaps.length > 0 || activeRiskSnaps.length > 0
            ? [
                ...disputedSnaps.map((s) => `口径争议：${s.impression ?? s.title}`),
                ...activeRiskSnaps.map((s) => `风险跟踪：${s.impression ?? s.title}`),
              ].join('；') + '。'
            : cautionMemories.length > 0
              ? '当前无活跃争议或未闭环风险，但存在待复核或未核实项，需后续补充核验依据。'
              : '当前引用记忆均已核实，暂未发现未决争议或活跃风险。',
        highlights:
          cautionMemories.length > 0
            ? cautionMemories.map(
                (ref) =>
                  `[${VERIFICATION_LABELS[ref.verification_status]}${ref.risk_status ? ` · ${RISK_LABELS[ref.risk_status]}` : ''}] ${ref.title}`,
              )
            : ['当前截止时点无争议或未核实项。'],
        citations: collectRefs(
          active
            .map((r) => r.current)
            .filter(
              (s) =>
                s.verification_status === 'disputed' ||
                isActiveRisk(s.memory_type, s.risk_status) ||
                s.verification_status === 'pending' ||
                s.verification_status === 'unverified',
            ),
        ),
      },
      {
        key: 'review_and_followup',
        title: '审查底稿与后续核查重点',
        summary:
          reviewSnaps.length > 0
            ? reviewSnaps.map((s) => s.impression ?? s.title).join('；') + '。'
            : '当前截止时点暂无人工审查意见记录，可优先补齐核心 P0 信息缺口。',
        highlights:
          reviewSnaps.length > 0
            ? reviewSnaps.map((s) => `${s.work_time ?? '近期'}：${s.impression ?? s.title}`)
            : ['建议优先补充盈利能力、现金流及研发投入等核心财务公告材料。'],
        citations: collectRefs([...reviewSnaps]),
      },
    ];

    const p0Gaps = profile.information_gaps.filter((g) => g.is_core_p0);
    const otherGaps = profile.information_gaps.filter((g) => !g.is_core_p0).slice(0, 6);
    const gapTexts = [
      ...p0Gaps.map((g) => `[核心 P0 缺口] ${CATEGORY_MAP[g.category].shortLabel} · ${g.label}：暂无足够资料`),
      ...otherGaps.map((g) => `[待补充主题] ${CATEGORY_MAP[g.category].shortLabel} · ${g.label}`),
    ];

    const isHistoricalXuyangQ3 = companyId === 'COMP-XUYANG' && Boolean(asOf && asOf <= '2025-12-31T23:59:59Z');
    const isHistoricalXuyangMar =
      companyId === 'COMP-XUYANG' &&
      Boolean(asOf && asOf > '2025-12-31T23:59:59Z' && asOf <= '2026-03-31T23:59:59Z');

    const followups =
      companyId === 'COMP-XUYANG'
        ? isHistoricalXuyangQ3
          ? [
              '持续跟踪 2025 年度报告披露后的新能源业务放量与核心客户结构。',
              '补齐盈利能力、现金流及股权持股明细等核心 P0 基础信息缺口。',
            ]
          : isHistoricalXuyangMar
            ? [
                '核实市场关于拟收购华南特种树脂厂的传闻真实性，等待公司正式澄清（MEM-013）。',
                '跟踪华东扩产基地达产延后 6 个月对 2026 年产能释放节奏的影响（MEM-009）。',
              ]
            : [
                '跟进 2025 年报问询函延期回复及新能源装备客户补充函证统计（MEM-010）。',
                '核验前五大客户中第二、第四大签约主体的同一控制穿透口径（MEM-008）。',
                '抽查汽车零部件大客户终验单据，验证竞争性风险假设实证依据（MEM-011）。',
              ]
        : companyId === 'COMP-XINGLAN'
          ? [
              '持续跟踪海外高端光学镜头与超快激光器的国产替代验证节点（XL-MEM-004）。',
              '跟进 1.15 亿元半导体封测检测设备框架订单的分批验收节奏（XL-MEM-003）。',
            ]
          : companyId === 'COMP-HUACHEN'
            ? [
                '复核车规级 IMU 项目开发支出资本化时点依据与会计师专项意见（HC-MEM-002）。',
                '跟踪 2026Q3 整机厂小批装车验证结果（HC-MEM-003）。',
              ]
            : companyId === 'COMP-MINGYUAN'
              ? [
                  '跟踪锂电设备集成商回款进度及坏账计提比例变动（MY-MEM-002）。',
                  '核查光伏与协作机械臂新订单对锂电周期下行的对冲效果。',
                ]
              : companyId === 'COMP-ZERUI'
                ? [
                    '持续关注欧洲与东南亚出口订单延续性及发酵原材料成本波动。',
                    '补充股权治理与核心客户集中度等未覆盖主题。',
                  ]
                : [
                    '持续跟踪 2026 年运费重分类后的季度毛利率同比可比口径（QH-MEM-002）。',
                    '补充股权结构、营收规模及现金流等核心 P0 基础与财务记忆。',
                  ];

    const allSourceMemories = Array.from(citedMap.values()).map((ref) => ({
      memory_id: ref.memory_id,
      version: ref.version,
    }));

    const overallStance =
      companyId === 'COMP-XUYANG'
        ? isHistoricalXuyangQ3
          ? '基于 2024 年报与 2025Q3 交流纪要，公司主营改性工程复合材料（汽车与 3C 场景）并以销定产；当前时点尚无异常跟踪或重大事件更新，核心财务指标仍待年报补充。'
          : isHistoricalXuyangMar
            ? '2025 年报确认营收 6.42 亿（+18.6%）及新能源装备放量，但华东扩产基地达产延后 6 个月；同期市场传闻拟收购华南特种树脂厂尚属未核实线索，需待公司正式说明。'
            : '主营复合新材料与营收增长逻辑有年报支撑，但近期同步浮现客户同一控制口径争议、应收账龄问询与终验周期风险假设；建议待问询正式回函与函证统计落地后再作审慎评估。'
        : companyId === 'COMP-XINGLAN'
          ? '高研发投入（11.8%）已获专项审计多源印证，且新签 1.15 亿元半导体封测框架订单支撑成长性；但海外高端光学镜头与激光器采购依赖风险已识别并持续跟踪中。'
          : companyId === 'COMP-HUACHEN'
            ? '工业级 MEMS 传感器主业清晰且车规 AEC-Q100 测试有序推进，但研发资本化比例同比骤升 9.4pct 至 28.5%，资本化时点合理性有待进一步复核。'
            : companyId === 'COMP-MINGYUAN'
              ? '伺服驱动与运动控制产品矩阵稳定，但受下游锂电扩产放缓拖累，应收账款周转拉长至 164 天、经营现金流同比下滑 31%，回款质量需重点跟踪。'
              : companyId === 'COMP-ZERUI'
                ? '自研高表达菌株库构筑产品壁垒，46.5% 毛利率与高于 1.15 的净现比印证盈利变现扎实，目前无未决争议或合规风险。'
                : '专精特新细分赛道清晰；年报毛利率已按合规口径更正，环保匿名线索经第三方复测暂未证实并已闭环，核心财务与治理维度仍待补充材料。';

    const cardStance =
      companyId === 'COMP-XUYANG'
        ? '复合新材增长有年报支撑，但浮现客户穿透争议、应收问询与终验风险。'
        : companyId === 'COMP-XINGLAN'
          ? '高研发获审计印证且签 1.15 亿封测大单，需跟踪海外镜头替代风险。'
          : companyId === 'COMP-HUACHEN'
            ? '工业 MEMS 主业清晰、车规测试推进，但研发资本化率骤升待复核。'
            : companyId === 'COMP-MINGYUAN'
              ? '伺服控制产品稳定，但锂电放缓致应收周转拉长、现金流下滑。'
              : companyId === 'COMP-ZERUI'
                ? '自研菌株壁垒稳固，46.5% 毛利率与 1.15+ 净现比表现扎实。'
                : '光学功能膜定位清晰，毛利率口径已更正且环保线索复测闭环。';

    return {
      company_id: companyId,
      as_of: asOf,
      generated_at: asOf ?? `${profile.company.latest_cutoff_label}T16:10:00Z`,
      query_text: queryText,
      is_derived_non_memory: true,
      disclaimer:
        '按需生成的第六类派生综合分析（company_synthesis），非正式长期记忆；不写入 memories / memory_events，不自动新增风险或修改任何核验/风险状态。本页为前端演示模式，未调用真实 LLM。',
      card_stance: cardStance,
      overall_stance: overallStance,
      dimensions,
      caution_memories: cautionMemories,
      information_gaps: gapTexts,
      followup_directions: followups,
      source_memories: allSourceMemories,
    };
  }

  searchMemories(input: ResearchQueryInput): ResearchQueryView {
    const dataset = this.getDataset(input.company_id);
    const allRecords = resolveMemoriesAtAsOf(dataset, input.as_of);
    const clean = input.query_text.trim();
    const diagnostics: string[] = [];
    const allCompanyNames = this.datasets.map((d) => d.company.name);

    const hits = allRecords.filter((rec) => {
      const snap = rec.current;
      if (input.lifecycle_status !== 'all' && snap.lifecycle_status !== input.lifecycle_status) return false;
      if (input.category !== 'all' && snap.memory_category !== input.category) return false;
      if (input.topic_key !== 'all' && snap.topic_key !== input.topic_key) return false;
      if (input.verified_only && snap.verification_status !== 'verified') return false;
      if (input.verification_status !== 'all' && snap.verification_status !== input.verification_status) return false;
      if (input.tracking_status !== 'all' && snap.tracking_status !== input.tracking_status) return false;
      if (input.risk_status !== 'all' && snap.risk_status !== input.risk_status) return false;
      if (input.report_period !== 'all' && !snap.report_periods.includes(input.report_period)) return false;
      return matchesKeyword(snap, clean, allCompanyNames);
    });

    if (hits.length > 0) {
      const citations: ResearchCitationView[] = [];
      let idx = 1;
      for (const hit of hits) {
        for (const binding of hit.current.source_refs) {
          const resolved = resolveAnchorInDataset(dataset, binding.anchor);
          if (!resolved) continue;
          citations.push({
            citation_id: `C${idx++}`,
            source_kind: 'long_term_memory',
            memory_id: hit.memory_id,
            version: hit.current.version,
            anchor: binding.anchor,
            source_id: resolved.source.id,
            source_title: resolved.source.title,
            segment_title: resolved.segment.title,
            excerpt: resolved.segment.text,
            role: resolved.segment.role,
          });
        }
      }

      const answerParts = hits.slice(0, 3).map((hit, i) => {
        const snap = hit.current;
        const verLabel = VERIFICATION_LABELS[snap.verification_status];
        const riskSuffix = snap.risk_status ? ` · ${RISK_LABELS[snap.risk_status]}` : '';
        const lifeSuffix = snap.lifecycle_status === 'invalidated' ? ' · 已失效历史记录' : '';
        return `${i + 1}. **${TOPIC_MAP[snap.topic_key]?.label ?? snap.topic_key}**（${snap.memory_id}@v${snap.version} · ${verLabel}${riskSuffix}${lifeSuffix}）：${snap.body}`;
      });

      diagnostics.push(`演示关键词匹配命中 ${hits.length} 条长期记忆（未调用真实 Embedding / FTS5 / LLM）`);
      if (input.as_of) diagnostics.push(`已应用系统截止时间 as_of=${input.as_of}`);

      return {
        company_id: input.company_id,
        query_text: input.query_text,
        as_of: input.as_of,
        status: 'OK',
        retrieval_status: 'OK',
        answer_kind: 'long_term_memory',
        answer: clean
          ? `结合「${dataset.company.name}」的长期记忆库，围绕您的问题共召回 ${hits.length} 条相关记忆：\n\n${answerParts.join('\n\n')}`
          : `共筛选出 ${hits.length} 条符合条件的长期记忆：\n\n${answerParts.join('\n\n')}`,
        hits,
        citations,
        diagnostics,
      };
    }

    const hasStrictMemoryFilters =
      input.category !== 'all' ||
      input.topic_key !== 'all' ||
      input.verified_only ||
      input.verification_status !== 'all' ||
      input.tracking_status !== 'all' ||
      input.risk_status !== 'all' ||
      input.lifecycle_status === 'invalidated';

    diagnostics.push(
      hasStrictMemoryFilters
        ? '当前显式限定条件已严格保留，未进行条件软化；无符合条件的长期记忆。'
        : '当前长期记忆库中尚未沉淀该主题记忆（信息缺口），不做无状态文档片段拼凑（区别于传统 RAG）。',
    );
    return {
      company_id: input.company_id,
      query_text: input.query_text,
      as_of: input.as_of,
      status: 'NO_MATCH',
      retrieval_status: 'NO_MATCH',
      hits: [],
      citations: [],
      diagnostics,
    };
  }

  autoCaptureFromInput(
    companyId: string,
    rawText: string,
    sourceLabel = '对话人工调研记录（user）',
  ): { capture: AutoMemoryCaptureView; record: MemoryRecordView; event: MemoryEventView; anchor: string } {
    const dataset = this.getDataset(companyId);
    const seq = this.dynamicSeq++;
    const nowIso = `2026-04-15T16:${String(10 + (seq % 49)).padStart(2, '0')}:00Z`;
    const anchor = `U${String(seq).padStart(2, '0')}`;

    let liveContext = dataset.sources.find((s) => s.id === `${companyId}-LIVE-CTX`);
    if (!liveContext) {
      liveContext = {
        id: `${companyId}-LIVE-CTX`,
        company_id: companyId,
        source_kind: 'context',
        document_type: 'research_record',
        kind_label: '对话记录',
        title: '当前演示会话自动沉淀上下文',
        published_at: '2026-04-15',
        available_at: nowIso,
        report_period: null,
        synthetic_note: '当前浏览器会话输入并自动沉淀的虚构演示记录（刷新页面后重置）。',
        segments: [],
      };
      dataset.sources.unshift(liveContext);
    }

    const cleanedNote = rawText.replace(/^(补充调研记录：|补充调研：|记录一条新调研：|调研记录：|备注：)/, '').trim();
    const segment: SourceSegmentView = {
      anchor,
      source_ref: { kind: 'context_message', context_id: liveContext.id, message_id: `LIVE-MSG-${seq}` },
      title: `会话补充记录 #${seq}`,
      page: null,
      section: sourceLabel,
      role: 'user',
      speaker_label: sourceLabel,
      available_at: nowIso,
      text: `【虚构材料 · 会话输入】${cleanedNote}`,
    };
    liveContext.segments.unshift(segment);

    const targetId =
      companyId === 'COMP-XUYANG' && /(复合|结构件|定点|客户|交付|新能源|业务|产品|树脂)/.test(cleanedNote)
        ? 'MEM-001'
        : companyId === 'COMP-QINGHE' && /(毛利率|膜|业务|产品)/.test(cleanedNote)
          ? 'QH-MEM-001'
          : null;

    if (targetId && dataset.memory_histories[targetId]?.length) {
      const history = dataset.memory_histories[targetId]!;
      const prev = history[0]!;
      const nextVersion = prev.version + 1;
      const nextMarker = `[S${prev.source_refs.length + 1}]`;
      const prevBase = (prev.impression ?? prev.title).split('，')[0]!;
      const noteWithoutCompany = cleanedNote.replace(new RegExp(`^${dataset.company.name}\\s*`), '');
      const compactDelta = noteWithoutCompany.length > 22 ? `${noteWithoutCompany.slice(0, 22)}…` : noteWithoutCompany;
      const mergedImpression = `${prevBase}；最新补充：${compactDelta}`;

      const nextSnap: MemorySnapshotView = {
        ...structuredClone(prev),
        version: nextVersion,
        changed_at: nowIso,
        updated_at: nowIso,
        verification_status: 'pending',
        impression: mergedImpression,
        body: `${prev.body} 最新会话补充：${cleanedNote}${nextMarker}`,
        source_refs: [...prev.source_refs, { marker: nextMarker, anchor, ref: segment.source_ref }],
        change_reason: `Agent 依据对话输入自动沉淀更新（默认置为待复核，保留历史版本 v${prev.version}）。`,
      };
      history.unshift(nextSnap);

      const eventId = `EVT-LIVE-${seq}`;
      const evtBase: Omit<MemoryEventView, 'before_snapshot' | 'after_snapshot'> = {
        event_id: eventId,
        operation_id: `OP-LIVE-${seq}`,
        company_id: companyId,
        memory_id: targetId,
        memory_title: nextSnap.title,
        memory_category: nextSnap.memory_category,
        topic_key: nextSnap.topic_key,
        action: 'UPDATE',
        subtype: 'evolve',
        from_version: prev.version,
        to_version: nextVersion,
        changed_at: nowIso,
        actor: { type: 'agent', id: 'demo-auto-memory', label: 'Agent 自动沉淀（前端演示）' },
        change_reason: nextSnap.change_reason,
        diff_summary: `自动追加对话新信息并生成 v${nextVersion}（默认待复核），原 v${prev.version} 快照完整保留。`,
        diff_highlights: [`自动更新 v${prev.version}→v${nextVersion}`, '默认状态：待复核 (pending)', `来源锚点 ${anchor}`],
        evidence_anchors: nextSnap.source_refs.map((r) => r.anchor),
      };
      dataset.events.unshift(evtBase);

      const record = this.getMemoryRecord(companyId, targetId, null)!;
      const event: MemoryEventView = { ...evtBase, before_snapshot: prev, after_snapshot: nextSnap };
      return {
        capture: {
          memory_id: targetId,
          company_id: companyId,
          company_name: dataset.company.name,
          topic_key: nextSnap.topic_key,
          title: nextSnap.title,
          action: 'UPDATE',
          subtype: 'evolve',
          from_version: prev.version,
          to_version: nextVersion,
          verification_status: 'pending',
          event_id: eventId,
          summary: `已自动更新「${TOPIC_MAP[nextSnap.topic_key]?.label ?? nextSnap.topic_key}」至 v${nextVersion}（默认待复核）`,
          before_impression: prev.impression ?? prev.title,
          after_impression: mergedImpression,
          extracted_delta: noteWithoutCompany,
          before_verification: prev.verification_status,
          after_verification: 'pending',
        },
        record,
        event,
        anchor,
      };
    }

    const newMemId = `MEM-LIVE-${String(seq).padStart(2, '0')}`;
    const newImpression = cleanedNote.length > 36 ? `${cleanedNote.slice(0, 36)}…` : cleanedNote;
    const newSnap: MemorySnapshotView = {
      memory_id: newMemId,
      company_id: companyId,
      version: 1,
      changed_at: nowIso,
      created_at: nowIso,
      updated_at: nowIso,
      memory_category: 'review_record',
      memory_type: 'review_record',
      topic_key: 'human_feedback',
      title: cleanedNote.length > 26 ? `${cleanedNote.slice(0, 26)}…` : cleanedNote,
      impression: newImpression,
      body: `${cleanedNote}[S1]`,
      lifecycle_status: 'active',
      verification_status: 'pending',
      tracking_status: null,
      status_as_of: null,
      risk_status: null,
      effective_from: null,
      effective_to: null,
      report_periods: [],
      event_time: null,
      work_time: '2026-04-15',
      related_memory_ids: [],
      source_refs: [{ marker: '[S1]', anchor, ref: segment.source_ref }],
      change_reason: 'Agent 自动沉淀会话调研/人工反馈记录（默认待复核）。',
      keywords: [cleanedNote.slice(0, 6), '调研', '反馈', '会话'],
    };
    dataset.memory_histories[newMemId] = [newSnap];

    const eventId = `EVT-LIVE-${seq}`;
    const evtBase: Omit<MemoryEventView, 'before_snapshot' | 'after_snapshot'> = {
      event_id: eventId,
      operation_id: `OP-LIVE-${seq}`,
      company_id: companyId,
      memory_id: newMemId,
      memory_title: newSnap.title,
      memory_category: newSnap.memory_category,
      topic_key: newSnap.topic_key,
      action: 'ADD',
      subtype: 'new',
      from_version: null,
      to_version: 1,
      changed_at: nowIso,
      actor: { type: 'agent', id: 'demo-auto-memory', label: 'Agent 自动沉淀（前端演示）' },
      change_reason: newSnap.change_reason,
      diff_summary: `从对话中自动新建人工反馈记忆 ${newMemId}（v1 · 待复核）。`,
      diff_highlights: ['自动新建 ADD/new', '默认状态：待复核 (pending)', `来源锚点 ${anchor}`],
      evidence_anchors: [anchor],
    };
    dataset.events.unshift(evtBase);

    const record = this.getMemoryRecord(companyId, newMemId, null)!;
    const event: MemoryEventView = { ...evtBase, before_snapshot: null, after_snapshot: newSnap };
    return {
      capture: {
        memory_id: newMemId,
        company_id: companyId,
        company_name: dataset.company.name,
        topic_key: newSnap.topic_key,
        title: newSnap.title,
        action: 'ADD',
        subtype: 'new',
        from_version: null,
        to_version: 1,
        verification_status: 'pending',
        event_id: eventId,
        summary: `已自动新建「人工复核反馈」记忆 ${newMemId}（v1 · 待复核）`,
        before_impression: null,
        after_impression: newImpression,
        extracted_delta: cleanedNote,
        before_verification: null,
        after_verification: 'pending',
      },
      record,
      event,
      anchor,
    };
  }

  editMemoryVersion(input: ManualMemoryEditInput): ManualMemoryEditResult {
    const dataset = this.getDataset(input.company_id);
    const history = dataset.memory_histories[input.memory_id];
    if (!history || history.length === 0) {
      throw new Error(`Memory ${input.memory_id} not found`);
    }
    const prev = history[0]!;
    const seq = this.dynamicSeq++;
    const nowIso = `2026-04-15T17:${String(10 + (seq % 49)).padStart(2, '0')}:00Z`;
    const nextVersion = prev.version + 1;

    const nextImpression = input.impression?.trim()
      ? input.impression.trim()
      : input.body.trim() !== prev.body.trim()
        ? (() => {
            const plain = input.body.trim().replace(/\[S\d+\]/g, '').trim();
            return plain.length > 36 ? `${plain.slice(0, 36)}…` : plain;
          })()
        : prev.impression;

    const nextSnap: MemorySnapshotView = {
      ...structuredClone(prev),
      version: nextVersion,
      changed_at: nowIso,
      updated_at: nowIso,
      title: input.title.trim() || prev.title,
      impression: nextImpression,
      body: input.body.trim() || prev.body,
      verification_status: input.verification_status,
      change_reason: input.change_reason.trim() || '人工审阅修订（生成不可变新版本）。',
    };
    history.unshift(nextSnap);

    const subtype = input.body.trim() !== prev.body.trim() ? 'correct' : 'corroborate';
    const eventId = `EVT-EDIT-${seq}`;
    const evtBase: Omit<MemoryEventView, 'before_snapshot' | 'after_snapshot'> = {
      event_id: eventId,
      operation_id: `OP-EDIT-${seq}`,
      company_id: input.company_id,
      memory_id: input.memory_id,
      memory_title: nextSnap.title,
      memory_category: nextSnap.memory_category,
      topic_key: nextSnap.topic_key,
      action: 'UPDATE',
      subtype,
      from_version: prev.version,
      to_version: nextVersion,
      changed_at: nowIso,
      actor: { type: 'human', id: 'reviewer-local', label: '研审员（手动修订/复核）' },
      change_reason: nextSnap.change_reason,
      diff_summary: `人工修订生成 v${nextVersion}（核验状态：${VERIFICATION_LABELS[nextSnap.verification_status]}），保留 v${prev.version} 不可变历史快照。`,
      diff_highlights: [
        `v${prev.version}→v${nextVersion}`,
        `核验状态：${VERIFICATION_LABELS[nextSnap.verification_status]}`,
        '不可变快照留痕',
      ],
      evidence_anchors: nextSnap.source_refs.map((r) => r.anchor),
    };
    dataset.events.unshift(evtBase);

    return {
      record: this.getMemoryRecord(input.company_id, input.memory_id, null)!,
      event: { ...evtBase, before_snapshot: prev, after_snapshot: nextSnap },
    };
  }

  /**
   * Executes one conversational Agent turn. Supports 0, 1, or MULTIPLE companies in a single turn!
   */
  runAgentTurn(params: {
    text: string;
    sessionCompanyIds: string[];
    asOf: string | null;
    attachment?: ChatAttachmentView | undefined;
  }): TurnExecutionResult {
    const explicitIds = this.detectCompaniesFromText(params.text);
    // If the user explicitly names one or more companies, use those; otherwise inherit latest session company if any
    const targetIds =
      explicitIds.length > 0
        ? explicitIds
        : params.sessionCompanyIds.length > 0
          ? [params.sessionCompanyIds[params.sessionCompanyIds.length - 1]!]
          : [];

    const detectedRefs: DetectedCompanyRef[] = targetIds.map((id) => ({
      company_id: id,
      name: this.getCompany(id).name,
    }));

    const nowTime = new Date().toTimeString().slice(0, 5);
    const msgSeq = this.dynamicSeq++;
    const userMessage: ChatMessageView = {
      id: `msg-u-${msgSeq}`,
      role: 'user',
      timestamp: nowTime,
      text: params.text,
      detected_companies: detectedRefs.length > 0 ? detectedRefs : undefined,
      attachment: params.attachment,
    };

    const intent = detectIntent(params.text);

    // Case A: User hasn't specified any company yet and session has none -> search across all archived companies
    const searchScopeIds = targetIds.length > 0 ? targetIds : this.datasets.map((d) => d.company.company_id);

    if (intent === 'capture') {
      const captureTarget = targetIds[0] ?? 'COMP-XUYANG';
      const company = this.getCompany(captureTarget);
      const captured = this.autoCaptureFromInput(captureTarget, params.text);
      const assistantMessage: ChatMessageView = {
        id: `msg-a-${msgSeq}`,
        role: 'assistant',
        timestamp: nowTime,
        detected_companies: [{ company_id: captureTarget, name: company.name }],
        answer_kind: 'memory_capture',
        text: `已自动更新「${company.name}」的长期记忆（${captured.capture.memory_id} · ${captured.capture.from_version ? `v${captured.capture.from_version}→v${captured.capture.to_version}` : 'v1'}，默认标为待复核）。\n历史版本已保留，可随时在右侧面板核验或修改。`,
        recalled_memories: [captured.record],
        auto_captures: [captured.capture],
      };
      return {
        user_message: userMessage,
        assistant_message: assistantMessage,
        detected_company_ids: [captureTarget],
        focus_company_id: captureTarget,
        suggested_panel_tab: 'activity',
        highlighted_memory_ids: [captured.record.memory_id],
        latest_event_id: captured.event.event_id,
      };
    }

    if (intent === 'synthesis') {
      const synthIds = targetIds.length > 0 ? targetIds : ['COMP-XUYANG'];
      const sections: string[] = [];
      const allRefs: Array<SynthesisCitationRef & { company_id: string }> = [];
      for (const cid of synthIds) {
        const company = this.getCompany(cid);
        const synth = this.getCompanySynthesis(cid, params.asOf, params.text);
        const cautionNote =
          synth.caution_memories.length > 0
            ? `\n核验提示：引用了 ${synth.caution_memories.length} 条争议/待核实记忆（${synth.caution_memories.map((c) => `${c.memory_id}@v${c.version}`).join('、')}）。`
            : '';
        sections.push(
          `【${company.name}】\n${synth.overall_stance}${cautionNote}\n核心缺口：${synth.information_gaps.slice(0, 2).join('；')}。`,
        );
        const uniqueCompanyRefs = Array.from(
          new Map(
            synth.dimensions.flatMap((d) => d.citations).map((ref) => [`${ref.memory_id}@v${ref.version}`, ref]),
          ).values(),
        ).slice(0, 4);
        for (const r of uniqueCompanyRefs) {
          allRefs.push({ ...r, company_id: cid });
        }
      }

      const assistantMessage: ChatMessageView = {
        id: `msg-a-${msgSeq}`,
        role: 'assistant',
        timestamp: nowTime,
        detected_companies: synthIds.map((id) => ({ company_id: id, name: this.getCompany(id).name })),
        answer_kind: 'company_synthesis',
        text: sections.join('\n\n'),
        synthesis_refs: allRefs,
      };
      return {
        user_message: userMessage,
        assistant_message: assistantMessage,
        detected_company_ids: synthIds,
        focus_company_id: synthIds[0]!,
        suggested_panel_tab: 'profile',
        highlighted_memory_ids: allRefs.map((m) => m.memory_id),
      };
    }

    // Standard Pure Long-Term Memory Read Retrieval (no stateless RAG chunk fallback)
    const asksHistoryOrInvalidated = /(传闻|收购|并购|澄清|失效|之前|历史|过去)/.test(params.text);
    const perCompanyHits: Array<{ companyId: string; companyName: string; res: ResearchQueryView }> = [];
    for (const cid of searchScopeIds) {
      const res = this.searchMemories({
        company_id: cid,
        query_text: params.text,
        as_of: params.asOf,
        category: 'all',
        topic_key: 'all',
        verified_only: false,
        verification_status: 'all',
        lifecycle_status: asksHistoryOrInvalidated ? 'all' : 'active',
        tracking_status: 'all',
        risk_status: 'all',
        report_period: 'all',
      });
      if (res.status === 'OK') {
        perCompanyHits.push({ companyId: cid, companyName: this.getCompany(cid).name, res });
      }
    }

    const memoryHits = perCompanyHits.filter((item) => item.res.answer_kind === 'long_term_memory');
    if (memoryHits.length > 0) {
      // When asking about historical/invalidated rumors, prioritize invalidated hits and avoid unrelated bleed-through
      const prioritizedHits = memoryHits.map((item) => {
        if (!asksHistoryOrInvalidated) return item;
        const invalidatedOnly = item.res.hits.filter((h) => h.current.lifecycle_status === 'invalidated');
        if (invalidatedOnly.length > 0) {
          return { ...item, res: { ...item.res, hits: invalidatedOnly } };
        }
        return item;
      });

      const matchedCompanyRefs: DetectedCompanyRef[] = prioritizedHits.map((item) => ({
        company_id: item.companyId,
        name: item.companyName,
      }));
      const combinedMemories = prioritizedHits.flatMap((item) => item.res.hits);
      const hasInvalidated = combinedMemories.some((m) => m.current.lifecycle_status === 'invalidated');
      let citSeq = 1;
      const combinedCitations: Array<ResearchCitationView & { company_id: string }> = [];
      const answerSections: string[] = [];

      for (const item of prioritizedHits) {
        const lines = item.res.hits.slice(0, 2).map((hit) => {
          const snap = hit.current;
          const flag =
            snap.lifecycle_status === 'invalidated'
              ? ' [已失效]'
              : snap.verification_status === 'disputed'
                ? ' [争议]'
                : isActiveRisk(snap.memory_type, snap.risk_status)
                  ? ' [风险]'
                  : snap.memory_type === 'risk' && snap.risk_status === 'not_substantiated'
                    ? ' [已闭环·未证实]'
                    : snap.verification_status === 'pending'
                      ? ' [待复核]'
                      : '';
          const summary = snap.impression ?? snap.title;
          return `• ${TOPIC_MAP[snap.topic_key]?.label ?? snap.topic_key}${flag}：${summary}`;
        });
        answerSections.push(
          prioritizedHits.length > 1 ? `【${item.companyName}】\n${lines.join('\n')}` : lines.join('\n'),
        );
        for (const c of item.res.citations.slice(0, 2)) {
          combinedCitations.push({ ...c, citation_id: `C${citSeq++}`, company_id: item.companyId });
        }
      }

      const invalidatedNote = hasInvalidated
        ? '\n\n注：该传闻已标记为失效（INVALIDATE），不进入当前有效画像，仅保留在历史版本中。'
        : '';

      // Locate matching INVALIDATE event so the Right Memory Panel jumps directly to the falsification diff
      let latestEventId: string | undefined;
      if (hasInvalidated) {
        const primaryCid = matchedCompanyRefs[0]!.company_id;
        const invMemIds = new Set(
          combinedMemories.filter((m) => m.current.lifecycle_status === 'invalidated').map((m) => m.memory_id),
        );
        const invEvt = this.listMemoryEvents(primaryCid, params.asOf).find(
          (evt) => evt.action === 'INVALIDATE' && invMemIds.has(evt.memory_id),
        );
        latestEventId = invEvt?.event_id;
      }

      const assistantMessage: ChatMessageView = {
        id: `msg-a-${msgSeq}`,
        role: 'assistant',
        timestamp: nowTime,
        detected_companies: matchedCompanyRefs,
        answer_kind: 'long_term_memory',
        text: `${answerSections.join('\n\n')}${invalidatedNote}`,
        recalled_memories: combinedMemories,
        citations: combinedCitations,
      };
      return {
        user_message: userMessage,
        assistant_message: assistantMessage,
        detected_company_ids: matchedCompanyRefs.map((c) => c.company_id),
        focus_company_id: matchedCompanyRefs[0]!.company_id,
        suggested_panel_tab: hasInvalidated ? 'evolution' : 'activity',
        highlighted_memory_ids: combinedMemories.map((m) => m.memory_id),
        latest_event_id: latestEventId,
      };
    }

    const assistantMessage: ChatMessageView = {
      id: `msg-a-${msgSeq}`,
      role: 'assistant',
      timestamp: nowTime,
      detected_companies: detectedRefs.length > 0 ? detectedRefs : undefined,
      answer_kind: 'memory_gap',
      text: `长期记忆中暂无关于“${params.text}”的沉淀记录（信息缺口），暂不猜测或拼凑原文。\n可直接输入新调研记录自动补充，或前往「企业记忆库」查看已覆盖主题。`,
    };
    return {
      user_message: userMessage,
      assistant_message: assistantMessage,
      detected_company_ids: targetIds,
      focus_company_id: targetIds[0] ?? null,
      suggested_panel_tab: 'profile',
      highlighted_memory_ids: [],
    };
  }

  createPresetSessions(): ChatSessionView[] {
    const xyMem7 = this.getMemoryRecord('COMP-XUYANG', 'MEM-007', null);
    const xyMem8 = this.getMemoryRecord('COMP-XUYANG', 'MEM-008', null);
    const xyMem10 = this.getMemoryRecord('COMP-XUYANG', 'MEM-010', null);
    const qhMem2 = this.getMemoryRecord('COMP-QINGHE', 'QH-MEM-002', null);
    const qhMem3 = this.getMemoryRecord('COMP-QINGHE', 'QH-MEM-003', null);

    return [
      {
        id: 'session-multi-compare',
        title: '旭阳新材 & 清禾精密 · 财务与风险对比',
        updated_at: '今天 11:20',
        mentioned_company_ids: ['COMP-XUYANG', 'COMP-QINGHE'],
        messages: [
          {
            id: 'preset-u-multi',
            role: 'user',
            timestamp: '11:18',
            text: '同一场研审里对比一下旭阳新材和清禾精密材料的毛利率与风险跟踪进展？',
            detected_companies: [
              { company_id: 'COMP-XUYANG', name: '旭阳新材' },
              { company_id: 'COMP-QINGHE', name: '清禾精密材料' },
            ],
          },
          {
            id: 'preset-a-multi',
            role: 'assistant',
            timestamp: '11:19',
            detected_companies: [
              { company_id: 'COMP-XUYANG', name: '旭阳新材' },
              { company_id: 'COMP-QINGHE', name: '清禾精密材料' },
            ],
            answer_kind: 'long_term_memory',
            text: '【旭阳新材】\n• 营收表现：2025 年营收 6.42 亿（+18.6%），毛利率 31.4%。\n• 客户集中度 [争议]：年报称前五大 58.4%，穿透疑受同一汽车集团控制超 32%。\n\n【清禾精密材料】\n• 盈利能力：运费重分类后毛利率由 36.8% 更正为 34.1%。\n• 环保合规：VOC 匿名线索复测未见超标，已闭环。',
            recalled_memories: [xyMem7, xyMem8, qhMem2, qhMem3].filter((x): x is MemoryRecordView => Boolean(x)),
            citations: [
              {
                citation_id: 'C1',
                company_id: 'COMP-XUYANG',
                source_kind: 'long_term_memory',
                memory_id: 'MEM-008',
                version: 2,
                anchor: 'R01',
                source_id: 'CTX-001',
                source_title: '2025 年报审查工作对话与人工底稿',
                segment_title: '审查员人工穿透核查记录',
                excerpt: '【虚构材料】人工工商穿透发现，公司前五大客户中的第二大与第四大签约主体疑似受同一汽车集团控制……',
                role: 'user',
              },
              {
                citation_id: 'C2',
                company_id: 'COMP-QINGHE',
                source_kind: 'long_term_memory',
                memory_id: 'QH-MEM-002',
                version: 2,
                anchor: 'Q03',
                source_id: 'QH-DOC-02',
                source_title: '年报更正公告及第三方环保核查报告',
                segment_title: '会计口径更正公告 · 第 1 页',
                excerpt: '【虚构材料】按履约成本口径将销售运费重分类至营业成本后，2025 年度综合毛利率更正为 34.1%……',
              },
            ],
            diagnostics: ['预设单对话多企业对比示例 · 可在右侧记忆面板随时切换两家企业'],
          },
        ],
      },
      {
        id: 'session-xuyang-review',
        title: '旭阳新材 · 2025 年报与问询排查',
        updated_at: '昨天 16:15',
        mentioned_company_ids: ['COMP-XUYANG'],
        messages: [
          {
            id: 'preset-u-1',
            role: 'user',
            timestamp: '16:14',
            text: '旭阳新材年报问询函目前什么进展？',
            detected_companies: [{ company_id: 'COMP-XUYANG', name: '旭阳新材' }],
          },
          {
            id: 'preset-a-1',
            role: 'assistant',
            timestamp: '16:15',
            detected_companies: [{ company_id: 'COMP-XUYANG', name: '旭阳新材' }],
            answer_kind: 'long_term_memory',
            text: '• 监管问询 [等待回复]：年报问询一年以上应收占比上升 6.2pct；公司已因补充函证申请延期 5 个交易日回复。',
            recalled_memories: [xyMem10].filter((x): x is MemoryRecordView => Boolean(x)),
            citations: [
              {
                citation_id: 'C1',
                company_id: 'COMP-XUYANG',
                source_kind: 'long_term_memory',
                memory_id: 'MEM-010',
                version: 2,
                anchor: 'E02',
                source_id: 'DOC-005',
                source_title: '模拟年报问询函及阶段回函公告',
                segment_title: '延期回复公告 · 第 1 页',
                excerpt: '【虚构材料】公司公告称因需会计师对部分新能源装备客户签收单据执行补充函证，申请延期 5 个交易日提交正式回复。',
              },
            ],
            diagnostics: ['预设跨对话演示记录'],
          },
        ],
      },
    ];
  }

  buildProfileMarkdown(companyId: string, asOf: string | null): { filename: string; content: string } {
    const profile = this.getCompanyProfile(companyId, asOf);
    const sources = this.listSources(companyId, asOf);
    const cutoffLabel = asOf ? `历史截止时点 ${asOf}` : `当前最新（截至 ${profile.company.latest_cutoff_label}）`;

    const lines: string[] = [
      `# ${profile.company.name} · 演示企业画像（profile.md）`,
      `> 虚构案例（${profile.company.code}）。基于前端演示数据生成，未连接正式记忆库，不代表真实企业信息。`,
      `> 视图口径：${cutoffLabel} · 仅汇总前五类当前有效正式记忆（不含第六类综合观察与已失效记忆）。`,
    ];

    for (const cat of MEMORY_CATEGORIES) {
      lines.push(`## ${cat.label}（${cat.key}）`);
      const catTopics = V13_TOPICS.filter((t) => t.category === cat.key);
      for (const topic of catTopics) {
        const matched = profile.memories.filter((m) => m.current.topic_key === topic.key);
        if (matched.length === 0) {
          if (topic.isCoreP0 || cat.key === 'company_profile') {
            lines.push(`### ${topic.label}\n暂无足够资料`);
          }
          continue;
        }
        for (const rec of matched) {
          const snap = rec.current;
          const statusParts = [
            LIFECYCLE_LABELS[snap.lifecycle_status],
            VERIFICATION_LABELS[snap.verification_status],
            snap.tracking_status ? `跟踪:${TRACKING_LABELS[snap.tracking_status]}` : null,
            snap.risk_status ? `风险:${RISK_LABELS[snap.risk_status]}` : null,
          ].filter(Boolean);
          const anchors = snap.source_refs.map((ref) => ref.anchor).join('、');
          lines.push(
            `### ${topic.label} · ${snap.title}\n${snap.body}\n\n${snap.memory_id} / v${snap.version} · ${statusParts.join(' · ')}\n来源锚点：${anchors}`,
          );
        }
      }
    }

    lines.push(
      `## 信息缺口汇总\n${
        profile.information_gaps.length > 0
          ? profile.information_gaps
              .map((g) => `- ${g.is_core_p0 ? '[核心 P0] ' : ''}${CATEGORY_MAP[g.category].shortLabel} · ${g.label}：暂无足够资料`)
              .join('\n')
          : '无缺口'
      }`,
    );

    lines.push(
      '## 演示来源清单',
      ...sources.map(
        (source) =>
          `### ${source.id} · ${source.title}（${source.kind_label}）\n${source.segments
            .map((seg) => `${seg.anchor} · ${seg.title}\n${seg.text}`)
            .join('\n\n')}`,
      ),
    );

    return {
      filename: `${profile.company.name}-演示企业画像.md`,
      content: lines.join('\n\n'),
    };
  }
}

export const demoMemoryClient = new DemoMemoryClient();
