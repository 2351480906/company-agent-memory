// @vitest-environment jsdom
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import App, { TURN_ANIMATION_CONFIG } from '../../web/src/App.js';
import { demoMemoryClient } from '../../web/src/services/demo-memory-client.js';
import { createDemoWorkbenchServices } from '../../web/src/services/workbench-services.js';
import type {
  CompanyProfileView,
  CompanySynthesisView,
  MemoryEventView,
  MemoryRecordView,
  SourceDocumentView,
  WorkbenchServices,
} from '../../web/src/services/memory-client.js';
import { V13_TOPICS } from '../../web/src/services/taxonomy.js';
import { computeClampedPopoverPosition } from '../../web/src/components/viz/VizHoverPopover.js';
import { EvolutionTimelineRail } from '../../web/src/components/viz/EvolutionTimelineRail.js';
import { TopicCoverageGrid } from '../../web/src/components/viz/TopicCoverageGrid.js';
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

  it('excludes data_incomplete (PARTIAL) companies from formal coverage averages in wall & matrix metrics (Major-01)', () => {
    const companies = demoMemoryClient.listCompanies();
    const xuyang = companies.find((c) => c.company_id === 'COMP-XUYANG')!;
    const qinghe = companies.find((c) => c.company_id === 'COMP-QINGHE')!;
    const completeProfile = demoMemoryClient.getCompanyProfile(xuyang.company_id, null);
    const partialBase = demoMemoryClient.getCompanyProfile(qinghe.company_id, null);
    const partialProfile: CompanyProfileView = {
      ...partialBase,
      data_incomplete: true,
      risk_count: 2,
      core_coverage_pct: 12,
    };

    const mixedCards = [
      {
        company: xuyang,
        profile: completeProfile,
        synthesis: demoMemoryClient.getCompanySynthesis(xuyang.company_id, null),
      },
      {
        company: qinghe,
        profile: partialProfile,
        synthesis: demoMemoryClient.getCompanySynthesis(qinghe.company_id, null),
      },
    ];

    const wall = computeLibraryWallMetrics(mixedCards);
    expect(wall.companyCount).toBe(2);
    expect(wall.completeCompanyCount).toBe(1);
    expect(wall.companiesWithIncompleteData).toBe(1);
    expect(wall.hasIncompleteData).toBe(true);
    expect(wall.completeActiveMemories).toBe(completeProfile.memories.length);
    expect(wall.incompleteActiveMemories).toBe(partialProfile.memories.length);
    expect(wall.totalActiveMemories).toBe(
      completeProfile.memories.length + partialProfile.memories.length,
    );
    // Formal P0 average MUST equal complete company's P0%, never diluted by partial company's 12%
    expect(wall.completeAvgCoreCoveragePct).toBe(completeProfile.core_coverage_pct);
    expect(wall.avgCoreCoveragePct).toBe(completeProfile.core_coverage_pct);

    const matrix = computeCompanyCoverageMatrix(mixedCards);
    expect(matrix.completeCompanyCount).toBe(1);
    expect(matrix.incompleteCompanyCount).toBe(1);
    expect(matrix.avgCorePct).toBe(completeProfile.core_coverage_pct);
    // Category averages strictly match complete row 0 (sampleCompanyCount = 1)
    for (let i = 0; i < matrix.categoryAverages.length; i += 1) {
      expect(matrix.categoryAverages[i]!.sampleCompanyCount).toBe(1);
      expect(matrix.categoryAverages[i]!.avgCoveragePct).toBe(
        matrix.rows[0]!.cells[i]!.coveragePct,
      );
    }

    // All-incomplete edge case: formal averages become null (never misleading 0%)
    const allIncompleteCards = [
      {
        company: qinghe,
        profile: partialProfile,
        synthesis: null,
      },
    ];
    const allIncWall = computeLibraryWallMetrics(allIncompleteCards);
    expect(allIncWall.completeAvgCoreCoveragePct).toBeNull();
    const allIncMatrix = computeCompanyCoverageMatrix(allIncompleteCards);
    expect(allIncMatrix.avgCorePct).toBeNull();
    expect(allIncMatrix.categoryAverages.every((a) => a.avgCoveragePct === null)).toBe(true);
  });

  it('enforces exact (memory_id, version) matching for 6th-category synthesis citations (Major-02)', () => {
    const profile = demoMemoryClient.getCompanyProfile('COMP-XUYANG', null);
    const sources = demoMemoryClient.listSources('COMP-XUYANG', null);
    const baseSynth = demoMemoryClient.getCompanySynthesis('COMP-XUYANG', null);
    const mem001 = profile.memories.find((m) => m.memory_id === 'MEM-001')!;
    const mem008 = profile.memories.find((m) => m.memory_id === 'MEM-008')!;
    expect(mem001.current.version).toBeGreaterThanOrEqual(2);

    const staleSynth: CompanySynthesisView = {
      ...baseSynth,
      dimensions: [
        {
          key: 'dim_mixed',
          title: '含旧版引用的业务维度',
          summary: '引用了 MEM-001 旧版 v1 与 MEM-008 当前版本。',
          highlights: [],
          citations: [
            {
              memory_id: mem001.memory_id,
              version: mem001.current.version - 1, // STALE version!
              title: mem001.current.title,
              category: mem001.current.memory_category,
              topic_key: mem001.current.topic_key,
              verification_status: mem001.current.verification_status,
              risk_status: mem001.current.risk_status,
            },
            {
              memory_id: mem008.memory_id,
              version: mem008.current.version, // EXACT current version
              title: mem008.current.title,
              category: mem008.current.memory_category,
              topic_key: mem008.current.topic_key,
              verification_status: mem008.current.verification_status,
              risk_status: mem008.current.risk_status,
            },
          ],
        },
        {
          key: 'dim_stale_only',
          title: '纯旧版失效引用维度',
          summary: '仅引用旧版 v1，当前无可验证同版记忆。',
          highlights: [],
          citations: [
            {
              memory_id: mem001.memory_id,
              version: mem001.current.version - 1,
              title: mem001.current.title,
              category: mem001.current.memory_category,
              topic_key: mem001.current.topic_key,
              verification_status: mem001.current.verification_status,
              risk_status: mem001.current.risk_status,
            },
          ],
        },
      ],
    };

    const graph = buildProvenanceTraceGraph({
      profile,
      synthesis: staleSynth,
      sources,
      asOf: null,
      scope: 'all',
      includeInvalidated: false,
    });

    // MEM-001 active v2 MUST NEVER be wired to synthesis citing v1!
    expect(graph.synthesisEdges.some((e) => e.memoryId === mem001.memory_id)).toBe(false);
    // MEM-008 exact-version match IS wired cleanly
    expect(
      graph.synthesisEdges.some(
        (e) => e.memoryId === mem008.memory_id && e.version === mem008.current.version,
      ),
    ).toBe(true);
    expect(graph.staleSynthesisCitationCount).toBe(2);

    const mixedNode = graph.synthesisNodes.find((n) => n.key === 'dim_mixed')!;
    expect(mixedNode.citedMemoryIds).toEqual([mem008.memory_id]);
    expect(mixedNode.staleVersionCitations).toHaveLength(1);
    expect(mixedNode.staleVersionCitations[0]!.citedVersion).toBe(mem001.current.version - 1);
    expect(mixedNode.staleVersionCitations[0]!.currentVersion).toBe(mem001.current.version);
    expect(mixedNode.hasVerifiableCitations).toBe(true);

    const staleOnlyNode = graph.synthesisNodes.find((n) => n.key === 'dim_stale_only')!;
    expect(staleOnlyNode.citedMemoryIds).toHaveLength(0);
    expect(staleOnlyNode.hasVerifiableCitations).toBe(false);

    // Mixed valid active + invalidated citation (Major-03): ONLY valid edge is wired, unverifiable is transparently tracked
    const invalidatedRec = profile.library_memories.find(
      (m) => m.current.lifecycle_status === 'invalidated',
    )!;
    const mixedInvalidSynth: CompanySynthesisView = {
      ...baseSynth,
      dimensions: [
        {
          key: 'dim_valid_plus_invalidated',
          title: '混合有效与失效引用维度',
          summary: '同时引用有效记忆与已失效记忆。',
          highlights: [],
          citations: [
            {
              memory_id: mem008.memory_id,
              version: mem008.current.version,
              title: mem008.current.title,
              category: mem008.current.memory_category,
              topic_key: mem008.current.topic_key,
              verification_status: mem008.current.verification_status,
              risk_status: mem008.current.risk_status,
            },
            {
              memory_id: invalidatedRec.memory_id,
              version: invalidatedRec.current.version,
              title: invalidatedRec.current.title,
              category: invalidatedRec.current.memory_category,
              topic_key: invalidatedRec.current.topic_key,
              verification_status: invalidatedRec.current.verification_status,
              risk_status: invalidatedRec.current.risk_status,
            },
          ],
        },
      ],
    };

    const mixedGraph = buildProvenanceTraceGraph({
      profile,
      synthesis: mixedInvalidSynth,
      sources,
      asOf: null,
      scope: 'all',
      includeInvalidated: true,
    });
    expect(mixedGraph.synthesisEdges).toHaveLength(1);
    expect(mixedGraph.synthesisEdges[0]!.memoryId).toBe(mem008.memory_id);
    expect(mixedGraph.synthesisEdges.some((e) => e.memoryId === invalidatedRec.memory_id)).toBe(
      false,
    );
    expect(mixedGraph.unverifiableSynthesisCitationCount).toBe(1);
    const mixedInvNode = mixedGraph.synthesisNodes[0]!;
    expect(mixedInvNode.hasVerifiableCitations).toBe(true);
    expect(mixedInvNode.citedMemoryIds).toEqual([mem008.memory_id]);
    expect(mixedInvNode.unverifiableCitationCount).toBe(1);
    expect(mixedInvNode.unverifiableCitations[0]!.reason).toBe('invalidated');
  });

  it('clamps tall popover vertically & horizontally inside viewport bounds (Minor-03)', () => {
    // Near bottom of small 1024x600 viewport with tall 720px content -> flips above & caps maxHeight
    const bottomPos = computeClampedPopoverPosition(
      { left: 950, right: 1010, top: 540, bottom: 572, width: 60, height: 32 },
      { width: 1024, height: 600 },
      720,
    );
    expect(bottomPos.placement).toBe('above');
    expect(bottomPos.left).toBeGreaterThanOrEqual(12);
    expect(bottomPos.left + bottomPos.width).toBeLessThanOrEqual(1024 - 12);
    expect(bottomPos.top).toBeGreaterThanOrEqual(12);
    expect(bottomPos.maxHeight).toBeLessThanOrEqual(360);
    expect(bottomPos.top + Math.min(720, bottomPos.maxHeight)).toBeLessThanOrEqual(600 - 12);

    // Near top of viewport -> flips below cleanly without going negative
    const topPos = computeClampedPopoverPosition(
      { left: 4, right: 64, top: 18, bottom: 48, width: 60, height: 30 },
      { width: 1024, height: 600 },
      280,
    );
    expect(topPos.placement).toBe('below');
    expect(topPos.left).toBe(12);
    expect(topPos.top).toBeGreaterThanOrEqual(48);
    expect(topPos.top + Math.min(280, topPos.maxHeight)).toBeLessThanOrEqual(600 - 12);

    // Ultra-narrow viewport 280x200 (Minor-04): NEVER exceeds real viewport width or height
    const narrowPos = computeClampedPopoverPosition(
      { left: 220, right: 270, top: 150, bottom: 185, width: 50, height: 35 },
      { width: 280, height: 200 },
      320,
    );
    expect(narrowPos.left).toBeGreaterThanOrEqual(0);
    expect(narrowPos.width).toBeLessThanOrEqual(280);
    expect(narrowPos.left + narrowPos.width).toBeLessThanOrEqual(280);
    expect(narrowPos.top).toBeGreaterThanOrEqual(0);
    expect(narrowPos.top + Math.min(320, narrowPos.maxHeight)).toBeLessThanOrEqual(200);
  });

  it('handles large-scale 41-memory / 20-source / 60-event SVG layout stress deterministically', () => {
    const baseProfile = demoMemoryClient.getCompanyProfile('COMP-XUYANG', null);
    const templateRec = baseProfile.memories[0]!;
    const syntheticSources: SourceDocumentView[] = Array.from({ length: 20 }, (_, sIdx) => ({
      id: `SRC-STRESS-${sIdx + 1}`,
      company_id: 'COMP-STRESS',
      source_kind: sIdx % 4 === 0 ? 'context' : 'document',
      document_type: 'annual_report',
      kind_label: sIdx % 4 === 0 ? '工作底稿' : '年度报告',
      title: `压力测试材料 ${sIdx + 1}`,
      published_at: '2026-03-01T00:00:00.000Z',
      available_at: '2026-03-01T00:00:00.000Z',
      report_period: '2025',
      synthetic_note: '压力测试',
      segments: Array.from({ length: 4 }, (_, segIdx) => ({
        anchor: `ST-${sIdx + 1}-${segIdx + 1}`,
        source_ref: {
          kind: 'document_chunk',
          document_id: `SRC-STRESS-${sIdx + 1}`,
          chunk_id: `C-${segIdx + 1}`,
        },
        title: `段落 ${segIdx + 1}`,
        page: segIdx + 1,
        section: '正文',
        available_at: '2026-03-01T00:00:00.000Z',
        text: '测试片段正文。',
      })),
    }));

    const syntheticMemories: MemoryRecordView[] = V13_TOPICS.map((topic, idx) => {
      const memId = `MEM-ST-${idx + 1}`;
      const srcIdx = idx % 20;
      const snap = {
        ...templateRec.current,
        memory_id: memId,
        company_id: 'COMP-STRESS',
        version: (idx % 3) + 1,
        changed_at: `2026-03-${String((idx % 20) + 1).padStart(2, '0')}T10:00:00.000Z`,
        memory_category: topic.category,
        topic_key: topic.key,
        title: `${topic.label}压力记录`,
        impression: `${topic.label}摘要`,
        related_memory_ids: idx > 0 ? [`MEM-ST-${idx}`] : [],
        source_refs: [
          {
            marker: '[S1]',
            anchor: `ST-${srcIdx + 1}-1`,
            ref: {
              kind: 'document_chunk' as const,
              document_id: `SRC-STRESS-${srcIdx + 1}`,
              chunk_id: 'C-1',
            },
          },
        ],
      };
      return {
        memory_id: memId,
        company_id: 'COMP-STRESS',
        current: snap,
        versions: [snap],
        is_as_of_historical: false,
      };
    });

    const stressProfile: CompanyProfileView = {
      ...baseProfile,
      memories: syntheticMemories,
      library_memories: syntheticMemories,
      all_memories_count: 41,
    };

    const stressEvents: MemoryEventView[] = Array.from({ length: 60 }, (_, idx) => {
      const target = syntheticMemories[idx % 20]!;
      const day = String((idx % 20) + 1).padStart(2, '0');
      return {
        event_id: `EVT-ST-${idx + 1}`,
        operation_id: `OP-ST-${idx + 1}`,
        company_id: 'COMP-STRESS',
        memory_id: target.memory_id,
        memory_title: target.current.title,
        memory_category: target.current.memory_category,
        topic_key: target.current.topic_key,
        action: idx % 5 === 0 ? 'ADD' : 'UPDATE',
        subtype: idx % 5 === 0 ? 'new' : 'refine',
        from_version: idx % 5 === 0 ? null : 1,
        to_version: (idx % 3) + 1,
        changed_at: `2026-03-${day}T12:00:00.000Z`,
        actor: {
          type: idx % 3 === 0 ? 'human' : idx % 3 === 1 ? 'agent' : 'system',
          id: 'actor-1',
          label: '测试主体',
        },
        change_reason: '压力演进',
        diff_summary: '测试变更摘要',
        diff_highlights: [],
        evidence_anchors: [],
        before_snapshot: null,
        after_snapshot: target.current,
      };
    });

    const puzzle = buildTopicPuzzleGrid(stressProfile, null);
    expect(puzzle.totalTopics).toBe(41);
    expect(puzzle.coveredTopics).toBe(41);

    const trace = buildProvenanceTraceGraph({
      profile: stressProfile,
      synthesis: null,
      sources: syntheticSources,
      asOf: null,
      scope: 'all',
      includeInvalidated: false,
    });
    expect(trace.activeMemories).toHaveLength(41);
    expect(trace.sources).toHaveLength(20);
    expect(trace.relationEdges).toHaveLength(40);

    const rail = buildEvolutionTimelineLayout(stressEvents, null);
    expect(rail.nodes).toHaveLength(60);
    expect(Number.isFinite(rail.totalWidth)).toBe(true);
    for (let i = 1; i < rail.nodes.length; i += 1) {
      expect(rail.nodes[i]!.x).toBeGreaterThan(rail.nodes[i - 1]!.x);
    }

    const swim = buildEvolutionSwimlaneModel(stressEvents, null);
    expect(swim.lanes).toHaveLength(20);
    expect(Number.isFinite(swim.totalWidth)).toBe(true);
    expect(Number.isFinite(swim.totalHeight)).toBe(true);
    expect(swim.actorCounts.total).toBe(60);

    // Verify actual React SVG component mounting at 41 memories / 60 events scale
    const mounted = render(
      createElement(
        'div',
        null,
        createElement(TopicCoverageGrid, {
          profile: stressProfile,
          asOf: null,
          onOpenMemory: () => {},
          onClickGap: () => {},
        }),
        createElement(EvolutionTimelineRail, {
          events: stressEvents,
          activeEventId: stressEvents[0]!.event_id,
          asOf: null,
          allowSwimlane: true,
          viewMode: 'swimlane',
          onSelectEvent: () => {},
        }),
      ),
    );
    expect(within(mounted.container).getAllByRole('button', { name: /^主题格：/ })).toHaveLength(41);
    const swimSvg = within(mounted.container).getByRole('group', { name: '按记忆分轨演进泳道图' });
    expect(within(swimSvg).getAllByRole('button')).toHaveLength(60);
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

  it('displays data_incomplete independently of risk_count and separates PARTIAL companies in UI (Major-01, Minor-01)', async () => {
    const user = userEvent.setup();
    const base = createDemoWorkbenchServices(demoMemoryClient);
    const { getInitialSnapshot: _omitSnapshot, ...baseWithoutSnapshot } = base;
    const partialServices: WorkbenchServices = {
      ...baseWithoutSnapshot,
      query: {
        ...base.query,
        listCompanyCardSummaries: async (signal) => {
          const res = await base.query.listCompanyCardSummaries(signal);
          if (!res.data) return res;
          return {
            ...res,
            data: res.data.map((card) =>
              card.company.company_id === 'COMP-XUYANG'
                ? {
                    ...card,
                    profile: { ...card.profile, data_incomplete: true },
                  }
                : card,
            ),
          };
        },
        getCompanyProfile: async (companyId, asOf) => {
          const res = await base.query.getCompanyProfile(companyId, asOf);
          if (companyId === 'COMP-XUYANG' && res.data) {
            return {
              ...res,
              data: { ...res.data, data_incomplete: true },
            };
          }
          return res;
        },
      },
    };

    render(createElement(App, { services: partialServices }));
    await user.click(await screen.findByRole('button', { name: /企业记忆库.*6 家/ }));
    const library = screen.getByLabelText('企业记忆库工作台');

    // Strip distinguishes partial reads from complete-only P0 average (5/6)
    const strip = await within(library).findByLabelText('企业记忆库全局概览');
    expect(await within(strip).findByText('已读取有效记忆')).toBeTruthy();
    expect(within(strip).getByText('完整企业 P0 均覆（5/6）')).toBeTruthy();
    expect(within(strip).getByText('数据不完整 1 家')).toBeTruthy();

    // Matrix shows complete-only footer (5/6) AND renders BOTH 风险1 and 数据不完整 for 旭阳新材
    const matrix = within(library).getByLabelText('多企业五类主题覆盖热力矩阵');
    expect(within(matrix).getByText('完整均覆 (5/6)')).toBeTruthy();
    const xuyangRow = within(matrix)
      .getByRole('rowheader', { name: /旭阳新材/ })
      .closest('tr')!;
    expect(within(xuyangRow).getByText('风险1')).toBeTruthy();
    expect(within(xuyangRow).getByText('数据不完整')).toBeTruthy();

    // Level 1 card renders BOTH 风险 1 and 数据不完整
    const wall = within(library).getByLabelText('企业卡片墙');
    const xuyangCard = within(wall).getByRole('button', { name: /旭阳新材/ });
    expect(within(xuyangCard).getByText('风险 1')).toBeTruthy();
    expect(within(xuyangCard).getByText('数据不完整')).toBeTruthy();

    // Level 2 profile overview renders BOTH 活跃风险 1 and 数据不完整 note
    await user.click(xuyangCard);
    const overview = await within(library).findByLabelText('单企业记忆覆盖与状态概览');
    expect(within(overview).getByRole('button', { name: /活跃风险 1/ })).toBeTruthy();
    expect(within(overview).getByText('数据不完整（仅统计已读）')).toBeTruthy();
  });

  it('resets evolution actionFilter when switching companies (Minor-02) and supports keyboard focus tooltips with aria-describedby (Minor-03)', async () => {
    const user = userEvent.setup();
    render(createElement(App));

    await user.click(screen.getByRole('button', { name: /企业记忆库.*6 家/ }));
    const library = screen.getByLabelText('企业记忆库工作台');
    await user.click(within(library).getByRole('button', { name: /旭阳新材/ }));

    // 1. Set evolution filter to INVALIDATE on 旭阳新材, then switch to 星澜光电装备
    await user.click(await within(library).findByRole('tab', { name: /演进/ }));
    await user.click(within(library).getByRole('button', { name: '失效' }));
    expect(within(library).getAllByText(/收购华南某特种树脂厂/).length).toBeGreaterThan(0);

    await user.click(within(library).getByRole('button', { name: '全部企业' }));
    await user.click(within(library).getByRole('button', { name: /星澜光电装备/ }));
    await user.click(await within(library).findByRole('tab', { name: /演进/ }));
    // Filter reset to ALL -> 星澜光电装备's non-invalidated events render cleanly
    expect(within(library).queryByText('暂无演进记录')).toBeNull();
    expect(within(library).getByLabelText('版本演进交互时间轴')).toBeTruthy();

    // 2. Keyboard focus in ProvenanceTraceGraph shows full tooltip linked via aria-describedby
    await user.click(within(library).getByRole('tab', { name: '溯源脉络' }));
    const traceView = within(library).getByLabelText('记忆溯源脉络视图');
    const synthCol = within(traceView).getByLabelText('溯源列：第六类综合观察');
    const firstSynthBtn = within(synthCol).getAllByRole('button')[0]!;
    fireEvent.focus(firstSynthBtn);
    const tooltip = screen.getByRole('tooltip');
    expect(firstSynthBtn.getAttribute('aria-describedby')).toBe(tooltip.getAttribute('id'));
    expect(tooltip.textContent).toContain('第六类综合观察');
    fireEvent.blur(firstSynthBtn);
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(firstSynthBtn.getAttribute('aria-describedby')).toBeNull();
  });

  it('surfaces stale synthesis citations without false linking in ProvenanceTraceGraph UI (Major-02)', async () => {
    const user = userEvent.setup();
    const base = createDemoWorkbenchServices(demoMemoryClient);
    const staleSynthServices: WorkbenchServices = {
      ...base,
      query: {
        ...base.query,
        getCompanySynthesis: async (companyId, asOf) => {
          const res = await base.query.getCompanySynthesis(companyId, asOf);
          if (companyId === 'COMP-XUYANG' && res.data) {
            return {
              ...res,
              data: {
                ...res.data,
                dimensions: [
                  {
                    key: 'stale_dim',
                    title: '过期主营业务观察',
                    summary: '仅引用主营业务旧版 v1。',
                    highlights: [],
                    citations: [
                      {
                        memory_id: 'MEM-001',
                        version: 1, // MEM-001 current is v2
                        title: '主营业务',
                        category: 'company_profile',
                        topic_key: 'main_business',
                        verification_status: 'verified',
                        risk_status: null,
                      },
                    ],
                  },
                ],
              },
            };
          }
          return res;
        },
      },
    };

    render(createElement(App, { services: staleSynthServices }));
    await user.click(screen.getByRole('button', { name: /企业记忆库.*6 家/ }));
    const library = screen.getByLabelText('企业记忆库工作台');
    await user.click(within(library).getByRole('button', { name: /旭阳新材/ }));
    await user.click(await within(library).findByRole('tab', { name: '溯源脉络' }));

    const traceView = within(library).getByLabelText('记忆溯源脉络视图');
    expect(within(traceView).getByText(/检测到综合观察包含 1 处历史版本引用/)).toBeTruthy();
    expect(within(traceView).getByText('无可验证引用')).toBeTruthy();
    expect(within(traceView).getByText('综合观察引用 (0)')).toBeTruthy();
  });

  it('transparently surfaces mixed valid + invalidated synthesis citations in UI & tooltip without wiring invalidated edge (Major-03)', async () => {
    const user = userEvent.setup();
    const base = createDemoWorkbenchServices(demoMemoryClient);
    const xuyangProfile = demoMemoryClient.getCompanyProfile('COMP-XUYANG', null);
    const validRec = xuyangProfile.memories.find((m) => m.memory_id === 'MEM-008')!;
    const invalidatedRec = xuyangProfile.library_memories.find(
      (m) => m.current.lifecycle_status === 'invalidated',
    )!;

    const mixedSynthServices: WorkbenchServices = {
      ...base,
      query: {
        ...base.query,
        getCompanySynthesis: async (companyId, asOf) => {
          const res = await base.query.getCompanySynthesis(companyId, asOf);
          if (companyId === 'COMP-XUYANG' && res.data) {
            return {
              ...res,
              data: {
                ...res.data,
                dimensions: [
                  {
                    key: 'mixed_valid_invalidated',
                    title: '混合引用风险维度',
                    summary: '同时引用有效集中度记忆与已失效并购传闻。',
                    highlights: [],
                    citations: [
                      {
                        memory_id: validRec.memory_id,
                        version: validRec.current.version,
                        title: validRec.current.title,
                        category: validRec.current.memory_category,
                        topic_key: validRec.current.topic_key,
                        verification_status: validRec.current.verification_status,
                        risk_status: validRec.current.risk_status,
                      },
                      {
                        memory_id: invalidatedRec.memory_id,
                        version: invalidatedRec.current.version,
                        title: invalidatedRec.current.title,
                        category: invalidatedRec.current.memory_category,
                        topic_key: invalidatedRec.current.topic_key,
                        verification_status: invalidatedRec.current.verification_status,
                        risk_status: invalidatedRec.current.risk_status,
                      },
                    ],
                  },
                ],
              },
            };
          }
          return res;
        },
      },
    };

    render(createElement(App, { services: mixedSynthServices }));
    await user.click(screen.getByRole('button', { name: /企业记忆库.*6 家/ }));
    const library = screen.getByLabelText('企业记忆库工作台');
    await user.click(within(library).getByRole('button', { name: /旭阳新材/ }));
    await user.click(await within(library).findByRole('tab', { name: '溯源脉络' }));

    const traceView = within(library).getByLabelText('记忆溯源脉络视图');
    // Only the 1 valid edge is wired; the 1 invalidated citation is explicitly disclosed
    expect(within(traceView).getByText('综合观察引用 (1)')).toBeTruthy();
    expect(within(traceView).getByText(/检测到综合观察包含 1 处不可验证引用/)).toBeTruthy();

    const synthCol = within(traceView).getByLabelText('溯源列：第六类综合观察');
    const mixedBtn = within(synthCol).getByRole('button', { name: /混合引用风险维度/ });
    expect(within(mixedBtn).getByText('不可验证 1')).toBeTruthy();
    expect(within(mixedBtn).getByText('1 条')).toBeTruthy();

    // Tooltip on focus transparently reports BOTH valid and unverifiable counts
    fireEvent.focus(mixedBtn);
    const tooltip = screen.getByRole('tooltip');
    expect(tooltip.textContent).toContain('同版引用 1 条');
    expect(tooltip.textContent).toContain('不可验证 1');
    expect(tooltip.textContent).toContain('已失效');
    fireEvent.blur(mixedBtn);
  });

  it('supports keyboard focus tooltips & Enter activation on LiveMemoryActivityVisual write-track SVG nodes', async () => {
    const user = userEvent.setup();
    render(createElement(App));

    const input = screen.getByLabelText('向企业研审 Agent 提问或输入新调研信息');
    await user.type(input, '补充调研记录：旭阳新材 2026Q1 新增两家华东新能源主机厂复合结构件定点');
    await user.click(screen.getByRole('button', { name: '发送消息' }));

    const rightPanel = screen.getByLabelText('企业记忆面板');
    const writeTrack = await within(rightPanel).findByLabelText('写轨道：记忆提取与更新判定');
    const extractNode = within(writeTrack).getByRole('button', { name: /提取候选：主营业务/ });

    // Focus reveals tooltip wired via aria-describedby
    fireEvent.focus(extractNode);
    const tooltip = screen.getByRole('tooltip');
    expect(extractNode.getAttribute('aria-describedby')).toBe(tooltip.getAttribute('id'));
    expect(tooltip.textContent).toContain('记忆提取');

    // Pressing Enter on the SVG <g role="button"> opens MemoryDetailDrawer
    fireEvent.keyDown(extractNode, { key: 'Enter' });
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('单条记忆版本演进与局部溯源微链')).toBeTruthy();
  });
});
