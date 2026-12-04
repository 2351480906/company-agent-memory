// @vitest-environment jsdom
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import App, { TURN_ANIMATION_CONFIG } from '../../web/src/App.js';
import { demoMemoryClient } from '../../web/src/services/demo-memory-client.js';
import { createDemoWorkbenchServices } from '../../web/src/services/workbench-services.js';
import type { WorkbenchServices } from '../../web/src/services/memory-client.js';
import {
  buildEvolutionSwimlaneModel,
  buildEvolutionTimelineLayout,
  buildLiveMemoryMapModel,
  buildProvenanceTraceGraph,
  buildTopicPuzzleGrid,
  computeCompanyCoverageMatrix,
  computeLibraryWallMetrics,
  computeProfileVizMetrics,
  computeSourceTrustMetrics,
  resolveRelatedMemoryRecords,
} from '../../web/src/services/viz-metrics.js';

const ORIGINAL_ANIM = { ...TURN_ANIMATION_CONFIG };

beforeEach(() => {
  demoMemoryClient.resetDemoState();
  TURN_ANIMATION_CONFIG.recallDelayMs = 0;
  TURN_ANIMATION_CONFIG.updateDelayMs = 0;
});

afterEach(() => {
  Object.assign(TURN_ANIMATION_CONFIG, ORIGINAL_ANIM);
  cleanup();
  vi.restoreAllMocks();
});

describe('V1.3 pure visualization metrics and temporal isolation', () => {
  it('computes multi-company wall metrics safely including empty-directory fallback', () => {
    const empty = computeLibraryWallMetrics([]);
    expect(empty.companyCount).toBe(0);
    expect(empty.avgCoreCoveragePct).toBe(0);
    expect(empty.verification.total).toBe(0);

    const companies = demoMemoryClient.listCompanies();
    const cards = companies.map((company) => {
      const profile = demoMemoryClient.getCompanyProfile(company.company_id, null);
      const synthesis = demoMemoryClient.getCompanySynthesis(company.company_id, null);
      return { company, profile, synthesis };
    });

    const metrics = computeLibraryWallMetrics(cards);
    expect(metrics.companyCount).toBe(6);
    expect(metrics.totalActiveMemories).toBeGreaterThan(20);
    expect(
      metrics.verification.verified +
        metrics.verification.pending +
        metrics.verification.unverified +
        metrics.verification.disputed,
    ).toBe(metrics.verification.total);
    expect(metrics.companiesWithDispute).toBeGreaterThan(0);
    expect(metrics.companiesWithRisk).toBeGreaterThan(0);
  });

  it('keeps verification breakdown strictly orthogonal to active risks and invalidated count', () => {
    const profile = demoMemoryClient.getCompanyProfile('COMP-XUYANG', null);
    const metrics = computeProfileVizMetrics(profile);

    expect(metrics.activeTotal).toBe(profile.memories.length);
    expect(
      metrics.verification.verified +
        metrics.verification.pending +
        metrics.verification.unverified +
        metrics.verification.disputed,
    ).toBe(metrics.activeTotal);
    expect(metrics.activeRiskCount).toBe(profile.risk_count);
    expect(metrics.invalidatedCount).toBe(profile.invalidated_count);
    expect(metrics.categories).toHaveLength(5);
  });

  it('orders timeline chronologically and defends against post-as_of event leakage', () => {
    const allEvents = demoMemoryClient.listMemoryEvents('COMP-XUYANG', null);
    const cutoff = '2026-03-20T23:59:59.000Z';

    // Deliberately pass unfiltered allEvents with historical cutoff to verify defense-in-depth
    const layout = buildEvolutionTimelineLayout(allEvents, cutoff);
    expect(layout.cutoffLabel).toBe('2026-03-20');
    expect(layout.cutoffX).not.toBeNull();
    expect(layout.nodes.length).toBeGreaterThan(0);
    for (let i = 0; i < layout.nodes.length; i += 1) {
      expect(Date.parse(layout.nodes[i]!.event.changed_at)).toBeLessThanOrEqual(Date.parse(cutoff));
      if (i > 0) {
        expect(Date.parse(layout.nodes[i]!.event.changed_at)).toBeGreaterThanOrEqual(
          Date.parse(layout.nodes[i - 1]!.event.changed_at),
        );
      }
    }
  });

  it('builds layered provenance trace graph honoring invalidated exclusion, synthesis boundary, and as_of', () => {
    const profile = demoMemoryClient.getCompanyProfile('COMP-XUYANG', null);
    const synthesis = demoMemoryClient.getCompanySynthesis('COMP-XUYANG', null);
    const sources = demoMemoryClient.listSources('COMP-XUYANG', null);

    const focusDefault = buildProvenanceTraceGraph({
      profile,
      synthesis,
      sources,
      asOf: null,
      scope: 'focus',
      includeInvalidated: false,
    });
    expect(focusDefault.invalidatedMemories).toHaveLength(0);
    expect(focusDefault.availableInvalidatedCount).toBeGreaterThan(0);
    expect(focusDefault.relationEdges.length).toBeGreaterThan(0);
    expect(focusDefault.sourceEdges.length).toBeGreaterThan(0);
    expect(focusDefault.synthesisEdges.length).toBeGreaterThan(0);

    const withInvalidated = buildProvenanceTraceGraph({
      profile,
      synthesis,
      sources,
      asOf: null,
      scope: 'all',
      includeInvalidated: true,
    });
    expect(withInvalidated.invalidatedMemories.length).toBe(withInvalidated.availableInvalidatedCount);
    const invalidatedIds = new Set(withInvalidated.invalidatedMemories.map((m) => m.memoryId));
    // Invalidated memories MUST NEVER link into 6th-category synthesis or active relation arcs
    expect(withInvalidated.synthesisEdges.some((e) => invalidatedIds.has(e.memoryId))).toBe(false);
    expect(
      withInvalidated.relationEdges.some(
        (e) => invalidatedIds.has(e.fromMemoryId) || invalidatedIds.has(e.toMemoryId),
      ),
    ).toBe(false);

    // Historical cutoff: 2026-03-20 must not expose April memories (MEM-011 / MEM-012) or edges to them
    const cutoff = '2026-03-20T23:59:59.000Z';
    const histProfile = demoMemoryClient.getCompanyProfile('COMP-XUYANG', cutoff);
    const histSynth = demoMemoryClient.getCompanySynthesis('COMP-XUYANG', cutoff);
    const histSources = demoMemoryClient.listSources('COMP-XUYANG', cutoff);
    const histGraph = buildProvenanceTraceGraph({
      profile: histProfile,
      synthesis: histSynth,
      sources: histSources,
      asOf: cutoff,
      scope: 'all',
      includeInvalidated: true,
    });
    const histMemIds = new Set([
      ...histGraph.activeMemories.map((m) => m.memoryId),
      ...histGraph.invalidatedMemories.map((m) => m.memoryId),
    ]);
    expect(histMemIds.has('MEM-011')).toBe(false);
    expect(histMemIds.has('MEM-012')).toBe(false);
    for (const edge of histGraph.relationEdges) {
      expect(histMemIds.has(edge.fromMemoryId)).toBe(true);
      expect(histMemIds.has(edge.toMemoryId)).toBe(true);
    }

    // Null synthesis (production read-only mode) produces empty synthesis nodes/edges cleanly
    const nullSynthGraph = buildProvenanceTraceGraph({
      profile,
      synthesis: null,
      sources,
      asOf: null,
      scope: 'focus',
      includeInvalidated: false,
    });
    expect(nullSynthGraph.synthesisNodes).toHaveLength(0);
    expect(nullSynthGraph.synthesisEdges).toHaveLength(0);
  });

  it('resolves related memory chips strictly within as_of-visible candidates', () => {
    const cutoff = '2026-03-20T23:59:59.000Z';
    const histProfile = demoMemoryClient.getCompanyProfile('COMP-XUYANG', cutoff);
    const latestMem008 = demoMemoryClient.getMemoryRecord('COMP-XUYANG', 'MEM-008', null)!.current;
    // MEM-008 v2 references MEM-010 (Mar 28) & MEM-011 (Apr 12) — neither exists at 2026-03-20
    const resolvedAtCutoff = resolveRelatedMemoryRecords(
      latestMem008,
      histProfile.library_memories,
      cutoff,
    );
    expect(resolvedAtCutoff).toHaveLength(0);

    const latestProfile = demoMemoryClient.getCompanyProfile('COMP-XUYANG', null);
    const resolvedLatest = resolveRelatedMemoryRecords(
      latestMem008,
      latestProfile.library_memories,
      null,
    );
    expect(resolvedLatest.map((r) => r.memory_id)).toEqual(['MEM-010', 'MEM-011']);
  });

  it('computes source trust layering and live memory map hit highlights strictly under as_of', () => {
    const profile = demoMemoryClient.getCompanyProfile('COMP-XUYANG', null);
    const sources = demoMemoryClient.listSources('COMP-XUYANG', null);

    const trust = computeSourceTrustMetrics(sources, profile.memories, null);
    expect(trust.documentCount).toBeGreaterThan(0);
    expect(trust.contextCount).toBeGreaterThan(0);
    expect(trust.userContextSegments).toBeGreaterThan(0);
    expect(trust.assistantContextSegments).toBeGreaterThan(0);
    expect(trust.maxContribution).toBeGreaterThan(0);

    const liveMap = buildLiveMemoryMapModel({
      profile,
      sources,
      recalledMemoryIds: ['MEM-007', 'MEM-008'],
      updatedMemoryIds: ['MEM-001'],
      asOf: null,
    });
    expect(liveMap.mode).toBe('turn_active');
    expect(liveMap.recalledCount).toBe(2);
    expect(liveMap.updatedCount).toBe(1);
    expect(liveMap.focalMemories.some((n) => n.memoryId === 'MEM-001' && n.isUpdated)).toBe(true);
    expect(liveMap.focalMemories.some((n) => n.memoryId === 'MEM-008' && n.isRecalled)).toBe(true);
    expect(liveMap.sources.length).toBeGreaterThan(0);
    expect(liveMap.relatedMemories.length).toBeGreaterThan(0);
    expect(liveMap.sourceEdges.length).toBeGreaterThan(0);
    expect(liveMap.relationEdges.length).toBeGreaterThan(0);
  });

  it('computes Phase 2 heatmap matrix, 41-topic puzzle grid, and evolution swimlanes strictly under as_of', () => {
    const companies = demoMemoryClient.listCompanies();
    const cards = companies.map((company) => ({
      company,
      profile: demoMemoryClient.getCompanyProfile(company.company_id, null),
      synthesis: demoMemoryClient.getCompanySynthesis(company.company_id, null),
    }));

    const matrix = computeCompanyCoverageMatrix(cards);
    expect(matrix.rows).toHaveLength(6);
    expect(matrix.categoryAverages).toHaveLength(5);
    expect(
      matrix.categoryAverages.reduce((sum, avg) => sum + avg.totalTopics, 0),
    ).toBe(41);

    const latestProfile = demoMemoryClient.getCompanyProfile('COMP-XUYANG', null);
    const latestPuzzle = buildTopicPuzzleGrid(latestProfile, null);
    expect(latestPuzzle.totalTopics).toBe(41);
    expect(latestPuzzle.groups).toHaveLength(5);
    expect(latestPuzzle.coveredTopics).toBeGreaterThan(0);
    expect(latestPuzzle.p0Covered).toBeLessThanOrEqual(latestPuzzle.p0Total);

    const cutoff = '2026-03-20T23:59:59.000Z';
    const histProfile = demoMemoryClient.getCompanyProfile('COMP-XUYANG', cutoff);
    const histPuzzle = buildTopicPuzzleGrid(histProfile, cutoff);
    expect(histPuzzle.totalTopics).toBe(41);
    expect(histPuzzle.coveredTopics).toBeLessThan(latestPuzzle.coveredTopics);

    const allEvents = demoMemoryClient.listMemoryEvents('COMP-XUYANG', null);
    const swimlane = buildEvolutionSwimlaneModel(allEvents, cutoff);
    expect(swimlane.cutoffLabel).toBe('2026-03-20');
    expect(swimlane.cutoffX).not.toBeNull();
    expect(
      swimlane.actorCounts.human + swimlane.actorCounts.agent + swimlane.actorCounts.system,
    ).toBe(swimlane.actorCounts.total);
    for (const lane of swimlane.lanes) {
      for (const node of lane.nodes) {
        expect(Date.parse(node.event.changed_at)).toBeLessThanOrEqual(Date.parse(cutoff));
      }
    }
  });
});

describe('Workbench visualization UI interactions', () => {
  it('supports Level 1 overview strip quick filters and card mini coverage bars', async () => {
    const user = userEvent.setup();
    render(createElement(App));

    await user.click(screen.getByRole('button', { name: /企业记忆库.*6 家/ }));
    const library = screen.getByLabelText('企业记忆库工作台');
    const overviewStrip = within(library).getByLabelText('企业记忆库全局概览');
    expect(within(overviewStrip).getByText('6 家')).toBeTruthy();

    const wall = within(library).getByLabelText('企业卡片墙');
    expect(within(wall).getAllByRole('button')).toHaveLength(6);
    expect(within(wall).getAllByLabelText(/五类主题覆盖微条/)).toHaveLength(6);

    // Filter to disputed companies via strip chip
    const disputeBtn = within(overviewStrip).getByRole('button', { name: /含争议/ });
    await user.click(disputeBtn);
    expect(disputeBtn.getAttribute('aria-pressed')).toBe('true');
    expect(within(wall).getAllByRole('button').length).toBeLessThan(6);
    expect(within(wall).getByRole('button', { name: /旭阳新材/ })).toBeTruthy();

    // Toggle off restores all 6
    await user.click(disputeBtn);
    expect(within(wall).getAllByRole('button')).toHaveLength(6);
  });

  it('cross-filters Level 2 profile cards from the overview card including invalidated archive shortcut', async () => {
    const user = userEvent.setup();
    render(createElement(App));

    await user.click(screen.getByRole('button', { name: /企业记忆库.*6 家/ }));
    const library = screen.getByLabelText('企业记忆库工作台');
    await user.click(within(library).getByRole('button', { name: /旭阳新材/ }));

    const overview = await within(library).findByLabelText('单企业记忆覆盖与状态概览');
    // Click category bar "历史审查" -> only review_record memories remain
    await user.click(within(overview).getByRole('button', { name: /历史审查/ }));
    expect(within(overview).getByText(/分类：历史审查与工作记录/)).toBeTruthy();
    expect(within(library).queryByText('企业基础画像')).toBeNull();
    expect(within(library).getByText('历史审查与工作记录')).toBeTruthy();

    // Click invalidated archive shortcut -> displays invalidated M&A rumor
    await user.click(within(overview).getByRole('button', { name: /已失效归档/ }));
    expect(within(overview).getByText(/已失效归档记忆/)).toBeTruthy();
    expect(within(library).getByText(/华南特种树脂厂并购传闻已被公司澄清否认/)).toBeTruthy();

    // Reset filter restores all 5 categories
    await user.click(within(overview).getByRole('button', { name: '恢复全部' }));
    expect(within(library).getByText('企业基础画像')).toBeTruthy();
  });

  it('renders horizontal evolution timeline synced with diff pane and respects historical as_of cutoff', async () => {
    const user = userEvent.setup();
    render(createElement(App));

    await user.click(screen.getByRole('button', { name: /企业记忆库.*6 家/ }));
    const library = screen.getByLabelText('企业记忆库工作台');
    await user.click(within(library).getByRole('button', { name: /旭阳新材/ }));
    await user.click(await within(library).findByRole('tab', { name: /演进/ }));

    const timeline = within(library).getByLabelText('版本演进交互时间轴');
    const nodes = within(timeline).getAllByRole('button');
    expect(nodes.length).toBeGreaterThan(4);

    // Click earliest node on timeline and verify diff pane syncs to that event
    await user.click(nodes[0]!);
    expect(nodes[0]!.getAttribute('aria-pressed')).toBe('true');

    // Switch historical cutoff to 2026-03-20 -> cutoff marker appears and April events disappear
    await user.selectOptions(
      within(library).getByLabelText('记忆库历史时间点'),
      '2026-03-20T23:59:59.000Z',
    );
    const histTimeline = await within(library).findByLabelText('版本演进交互时间轴');
    expect(within(histTimeline).getByLabelText('历史回放截止 2026-03-20')).toBeTruthy();
    expect(within(histTimeline).queryByRole('button', { name: /2026-04-/ })).toBeNull();
  });

  it('renders 4th tab ProvenanceTraceGraph with scope/invalidated toggles and drawer related-memory jumps', async () => {
    const user = userEvent.setup();
    render(createElement(App));

    await user.click(screen.getByRole('button', { name: /企业记忆库.*6 家/ }));
    const library = screen.getByLabelText('企业记忆库工作台');
    await user.click(within(library).getByRole('button', { name: /旭阳新材/ }));

    await user.click(await within(library).findByRole('tab', { name: '溯源脉络' }));
    const traceView = within(library).getByLabelText('记忆溯源脉络视图');

    // Default does not show invalidated group
    expect(within(traceView).queryByLabelText('已失效归档记忆')).toBeNull();

    // Toggle "含已失效归档"
    await user.click(within(traceView).getByRole('checkbox', { name: /含已失效归档/ }));
    const invGroup = within(traceView).getByLabelText('已失效归档记忆');
    expect(within(invGroup).getByText(/华南特种树脂厂/)).toBeTruthy();

    // Click a memory node with related_memory_ids (集中度与依赖 -> MEM-008) to open detail drawer
    const memCol = within(traceView).getByLabelText('溯源列：正式长期记忆');
    await user.click(within(memCol).getByRole('button', { name: /集中度与依赖/ }));

    const drawer = await screen.findByRole('dialog');
    const relatedSection = within(drawer).getByLabelText('关联记忆');
    expect(within(relatedSection).getByRole('button', { name: /监管关注与问询/ })).toBeTruthy();

    // Click related memory chip to navigate directly inside the drawer
    await user.click(within(relatedSection).getByRole('button', { name: /监管关注与问询/ }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /年报问询函/, level: 3 })).toBeTruthy();
    });

    // Close drawer and click a source node in Trace Graph to jump to 原始出处
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '关闭记忆详情' }));
    const srcCol = within(traceView).getByLabelText('溯源列：原始出处');
    await user.click(within(srcCol).getAllByRole('button')[0]!);
    expect(within(library).getByRole('tab', { name: /原始出处/ }).getAttribute('aria-selected')).toBe(
      'true',
    );
  });

  it('handles production read-only mode with null synthesis cleanly inside ProvenanceTraceGraph', async () => {
    const user = userEvent.setup();
    const base = createDemoWorkbenchServices(demoMemoryClient);
    const onDemandServices: WorkbenchServices = {
      ...base,
      readOnlyResearch: true,
      query: {
        ...base.query,
        getCompanySynthesis: async () => ({ status: 'NO_MATCH' }),
      },
    };
    render(createElement(App, { services: onDemandServices }));

    await user.click(screen.getByRole('button', { name: /企业记忆库.*6 家/ }));
    const library = screen.getByLabelText('企业记忆库工作台');
    await user.click(within(library).getByRole('button', { name: /旭阳新材/ }));
    await user.click(await within(library).findByRole('tab', { name: '溯源脉络' }));

    const traceView = within(library).getByLabelText('记忆溯源脉络视图');
    const synthCol = within(traceView).getByLabelText('溯源列：第六类综合观察');
    expect(within(synthCol).getByText('综合观察尚未按需生成')).toBeTruthy();
  });

  it('shows live memory constellation in Right Panel activity, reuses charts across right tabs, and renders drawer micro-chain', async () => {
    const user = userEvent.setup();
    render(createElement(App));

    const input = screen.getByLabelText('向企业研审 Agent 提问或输入新调研信息');
    await user.type(input, '补充调研记录：旭阳新材 2026Q1 新增两家华东新能源主机厂复合结构件定点');
    await user.click(screen.getByRole('button', { name: '发送消息' }));

    const rightPanel = screen.getByLabelText('企业记忆面板');
    const liveMap = await within(rightPanel).findByLabelText('实时企业记忆脉络图');
    // Both Track 1 (Read) and Track 2 (Write: Converging 5-Action Router -> Version Chain Growth) coexist stably
    const readTrack = within(liveMap).getByLabelText('读轨道：记忆召回与溯源');
    const writeTrack = within(liveMap).getByLabelText('写轨道：记忆提取与更新判定');
    expect(within(readTrack).getByRole('button', { name: /记忆节点：主营业务 v3（本轮更新）/ })).toBeTruthy();
    expect(within(writeTrack).getByRole('button', { name: /提取候选：主营业务/ })).toBeTruthy();
    expect(within(writeTrack).getByRole('button', { name: /命中更新动作：更新演进 · 事实演进/ })).toBeTruthy();
    expect(within(writeTrack).getByRole('button', { name: /版本链生长：v2→v3/ })).toBeTruthy();

    // Right panel "印象" reuses compact profile overview card
    await user.click(within(rightPanel).getByRole('tab', { name: /^印象/ }));
    expect(within(rightPanel).getByLabelText('单企业记忆覆盖与状态概览')).toBeTruthy();

    // Right panel "演进" reuses horizontal evolution timeline
    await user.click(within(rightPanel).getByRole('tab', { name: /^演进/ }));
    expect(within(rightPanel).getByLabelText('版本演进交互时间轴')).toBeTruthy();

    // Right panel "出处" renders source trust layering & evidence contribution
    await user.click(within(rightPanel).getByRole('tab', { name: /^出处/ }));
    expect(within(rightPanel).getByLabelText('来源可信分层与证据贡献概览')).toBeTruthy();

    // Return to "动态" and click updated node to inspect MemoryMicroTraceChain in drawer
    await user.click(within(rightPanel).getByRole('tab', { name: /^动态/ }));
    const liveMapAgain = within(rightPanel).getByLabelText('实时企业记忆脉络图');
    await user.click(within(liveMapAgain).getByRole('button', { name: /记忆节点：主营业务 v3/ }));

    const dialog = await screen.findByRole('dialog');
    const microChain = within(dialog).getByLabelText('单条记忆版本演进与局部溯源微链');
    await user.click(within(microChain).getByRole('button', { name: /查看版本 v1/ }));
    expect(within(dialog).getByText(/公司以改性工程复合材料为核心/)).toBeTruthy();
  });

  it('renders Phase 2 full-library visualizations: heatmap drill-down, donut ring, 41-topic puzzle, evolution swimlanes, and sources trust bar', async () => {
    const user = userEvent.setup();
    render(createElement(App));

    await user.click(screen.getByRole('button', { name: /企业记忆库.*6 家/ }));
    const library = screen.getByLabelText('企业记忆库工作台');

    // 1. Level 1 Company x 5-Category Heatmap Matrix + category drill-down (6 companies + 1 summary row)
    const matrix = within(library).getByLabelText('多企业五类主题覆盖热力矩阵');
    expect(within(matrix).getAllByRole('rowheader')).toHaveLength(7);
    expect(within(matrix).getByText('全库均覆')).toBeTruthy();

    await user.click(within(matrix).getByRole('gridcell', { name: /旭阳新材 经营财务/ }));
    const overview = await within(library).findByLabelText('单企业记忆覆盖与状态概览');
    expect(within(overview).getByText(/分类：经营与财务特征/)).toBeTruthy();
    expect(within(overview).getByRole('img', { name: /核验状态环形分布/ })).toBeTruthy();

    // 2. Level 2 41-Topic Coverage Puzzle Grid -> click covered tile opens MemoryDetailDrawer
    const puzzle = within(library).getByLabelText('41 主题覆盖全景拼图');
    const tiles = within(puzzle).getAllByRole('button', { name: /^主题格：/ });
    expect(tiles).toHaveLength(41);
    await user.click(within(puzzle).getByRole('button', { name: /主题格：主营业务/ }));
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByRole('heading', { name: '改性工程复合材料与功能性树脂基材', level: 3 })).toBeTruthy();
    await user.click(within(drawer).getByRole('button', { name: '关闭记忆详情' }));

    // 3. Level 2 Evolution Swimlanes + Human/Agent Actor Bar + as_of cutoff isolation
    await user.click(within(library).getByRole('tab', { name: /演进/ }));
    const timeline = within(library).getByLabelText('版本演进交互时间轴');
    expect(within(timeline).getByLabelText('人机操作主体构成')).toBeTruthy();
    await user.click(within(timeline).getByRole('tab', { name: '记忆泳道' }));
    expect(within(timeline).getByRole('group', { name: '按记忆分轨演进泳道图' })).toBeTruthy();

    await user.selectOptions(
      within(library).getByLabelText('记忆库历史时间点'),
      '2026-03-20T23:59:59.000Z',
    );
    const histTimeline = await within(library).findByLabelText('版本演进交互时间轴');
    expect(within(histTimeline).getByRole('group', { name: '按记忆分轨演进泳道图' })).toBeTruthy();
    expect(within(histTimeline).getByLabelText('历史回放截止 2026-03-20')).toBeTruthy();
    expect(within(histTimeline).queryByRole('button', { name: /2026-04-/ })).toBeNull();

    // 4. Level 2 Sources full dual-column SourceTrustOverviewBar synced with kind filter
    await user.selectOptions(within(library).getByLabelText('记忆库历史时间点'), '');
    await user.click(await within(library).findByRole('tab', { name: /原始出处/ }));
    const trustBar = within(library).getByLabelText('来源可信分层与证据贡献概览');
    expect(within(trustBar).getByText('来源可信分层')).toBeTruthy();
    expect(within(trustBar).getByText('证据贡献度（支撑正式记忆）')).toBeTruthy();
  });
});
