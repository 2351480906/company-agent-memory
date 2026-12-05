// @vitest-environment jsdom
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import App, { TURN_ANIMATION_CONFIG } from './test-demo-app.js';
import { DemoMemoryClient } from '../../web/src/services/demo-memory-client.js';
import { parseSimulationBundleJson } from '../../web/src/services/simulation-loader.js';
import { buildCompanySynthesisFromProfile } from '../../web/src/services/synthesis-builder.js';
import {
  buildCompanyTopicRelationMap,
  buildCoreCausalChains,
} from '../../web/src/services/viz-metrics.js';
import { createDemoWorkbenchServices } from '../../web/src/services/workbench-services.js';
import { renderHighlightedSynthesisText } from '../../web/src/components/InlineSynthesisBlock.js';
import { IntegratedMemoryDossier } from '../../web/src/components/IntegratedMemoryDossier.js';
import { CompanyTopicRelationMap } from '../../web/src/components/viz/CompanyTopicRelationMap.js';
import type {
  CompanyProfileView,
  CuratedSynthesisRecord,
  MemoryRecordView,
  MemorySnapshotView,
  WorkbenchServices,
} from '../../web/src/services/memory-client.js';

function makeSnapshot(overrides: Partial<MemorySnapshotView>): MemorySnapshotView {
  return {
    memory_id: 'MEM-T1',
    company_id: 'SIM-RECT',
    version: 1,
    changed_at: '2026-03-10T10:00:00.000Z',
    created_at: '2026-03-10T10:00:00.000Z',
    updated_at: '2026-03-10T10:00:00.000Z',
    memory_category: 'company_profile',
    memory_type: 'company_fact',
    topic_key: 'main_business',
    title: '测试主营业务',
    impression: '主营测试材料',
    body: '主营测试材料[S1]。',
    lifecycle_status: 'active',
    verification_status: 'verified',
    tracking_status: null,
    status_as_of: null,
    risk_status: null,
    effective_from: null,
    effective_to: null,
    report_periods: ['2025'],
    event_time: null,
    work_time: null,
    related_memory_ids: [],
    source_refs: [
      {
        marker: '[S1]',
        anchor: 'A01',
        ref: { kind: 'document_chunk', document_id: 'DOC-R1', chunk_id: 'CHK-01' },
      },
    ],
    change_reason: '建档',
    keywords: ['测试'],
    ...overrides,
  };
}

function makeRecord(versionsDesc: MemorySnapshotView[]): MemoryRecordView {
  return {
    memory_id: versionsDesc[0]!.memory_id,
    company_id: versionsDesc[0]!.company_id,
    current: versionsDesc[0]!,
    versions: versionsDesc,
    is_as_of_historical: false,
  };
}

function makeMinimalBundle(options?: {
  mem02V2Lifecycle?: 'active' | 'invalidated';
  curatedSyntheses?: unknown[];
}) {
  const v2Lifecycle = options?.mem02V2Lifecycle ?? 'active';
  return {
    schema_version: '1.3.0',
    data_origin: 'synthetic',
    synthetic: true,
    companies: [
      {
        company: {
          company_id: 'SIM-RECT',
          name: '清澜精密（虚构复审样本）',
          code: '899001',
          sector: '特种材料',
          board_tag: '北交所 · 复审样本',
          summary: '用于 PR #24 复审边界验证的虚构企业。',
          latest_cutoff_label: '2026-04-15',
          report_periods: ['2025'],
          as_of_presets: [
            { value: null, label: '当前最新', description: '最新视图' },
            { value: '2026-03-20T23:59:59.000Z', label: '2026-03-20', description: '历史切面' },
          ],
        },
        sources: [
          {
            id: 'DOC-R1',
            company_id: 'SIM-RECT',
            source_kind: 'document',
            document_type: 'periodic_report',
            kind_label: '年度报告',
            title: '2025 年报（虚构样本）',
            published_at: '2026-03-01T08:00:00.000Z',
            available_at: '2026-03-01T08:00:00.000Z',
            report_period: '2025',
            synthetic_note: '虚构样本',
            data_origin: 'synthetic',
            synthetic: true,
            segments: [
              {
                anchor: 'A01',
                source_ref: { kind: 'document_chunk', document_id: 'DOC-R1', chunk_id: 'CHK-01' },
                title: '主业与产线',
                page: 10,
                section: '经营情况',
                available_at: '2026-03-01T08:00:00.000Z',
                text: '虚构主业与产线信息。',
              },
              {
                anchor: 'A02',
                source_ref: { kind: 'document_chunk', document_id: 'DOC-R1', chunk_id: 'CHK-02' },
                title: '产线更新说明',
                page: 20,
                section: '重大事项',
                available_at: '2026-04-10T08:00:00.000Z',
                text: '虚构四月产线状态更新。',
              },
            ],
          },
        ],
        memory_histories: {
          'MEM-01': [
            makeSnapshot({
              memory_id: 'MEM-01',
              version: 1,
              changed_at: '2026-03-10T10:00:00.000Z',
              title: '特种膜材主营业务',
              impression: '主营特种膜材与涂层基材',
              related_memory_ids: ['MEM-02'],
            }),
          ],
          'MEM-02': [
            makeSnapshot({
              memory_id: 'MEM-02',
              version: 2,
              changed_at: '2026-04-10T10:00:00.000Z',
              created_at: '2026-03-10T10:00:00.000Z',
              updated_at: '2026-04-10T10:00:00.000Z',
              memory_category: 'tracking_issue',
              memory_type: 'regulatory_issue',
              topic_key: 'major_project_followup',
              title: '二期产线进展（4月更新）',
              impression: v2Lifecycle === 'invalidated' ? '原二期产线规划已失效' : '二期产线已完工转固',
              body: '四月更新二期产线状态[S1][S2]。',
              lifecycle_status: v2Lifecycle,
              tracking_status: v2Lifecycle === 'invalidated' ? null : 'completed',
              related_memory_ids: ['MEM-01'],
              source_refs: [
                {
                  marker: '[S1]',
                  anchor: 'A01',
                  ref: { kind: 'document_chunk', document_id: 'DOC-R1', chunk_id: 'CHK-01' },
                },
                {
                  marker: '[S2]',
                  anchor: 'A02',
                  ref: { kind: 'document_chunk', document_id: 'DOC-R1', chunk_id: 'CHK-02' },
                },
              ],
            }),
            makeSnapshot({
              memory_id: 'MEM-02',
              version: 1,
              changed_at: '2026-03-10T10:00:00.000Z',
              memory_category: 'tracking_issue',
              memory_type: 'regulatory_issue',
              topic_key: 'major_project_followup',
              title: '二期产线在建调试',
              impression: '二期产线尚处于调试阶段',
              body: '三月尚处调试阶段[S1]。',
              lifecycle_status: 'active',
              tracking_status: 'in_progress',
              related_memory_ids: ['MEM-01'],
            }),
          ],
        },
        events: [
          {
            event_id: 'EVT-R2',
            operation_id: 'OP-R2',
            company_id: 'SIM-RECT',
            memory_id: 'MEM-02',
            memory_title: '二期产线进展（4月更新）',
            memory_category: 'tracking_issue',
            topic_key: 'major_project_followup',
            action: v2Lifecycle === 'invalidated' ? 'INVALIDATE' : 'UPDATE',
            subtype: v2Lifecycle === 'invalidated' ? 'invalid' : 'status_change',
            from_version: 1,
            to_version: 2,
            changed_at: '2026-04-10T10:00:00.000Z',
            actor: { type: 'system', id: 'sim', label: '测试管线' },
            change_reason: '四月更新',
            diff_summary: '四月更新',
            diff_highlights: ['v1→v2'],
            evidence_anchors: ['A01', 'A02'],
          },
          {
            event_id: 'EVT-R1',
            operation_id: 'OP-R1',
            company_id: 'SIM-RECT',
            memory_id: 'MEM-01',
            memory_title: '特种膜材主营业务',
            memory_category: 'company_profile',
            topic_key: 'main_business',
            action: 'ADD',
            subtype: 'new',
            from_version: null,
            to_version: 1,
            changed_at: '2026-03-10T10:00:00.000Z',
            actor: { type: 'system', id: 'sim', label: '测试管线' },
            change_reason: '建档',
            diff_summary: '建档',
            diff_highlights: ['新建'],
            evidence_anchors: ['A01'],
          },
        ],
        ...(options?.curatedSyntheses ? { curated_syntheses: options.curatedSyntheses } : {}),
      },
    ],
  };
}

describe('PR #24 Round-1 Rectification Regression Suite', () => {
  beforeEach(() => {
    TURN_ANIMATION_CONFIG.recallDelayMs = 0;
    TURN_ANIMATION_CONFIG.updateDelayMs = 0;
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  // ============================================================================
  // Blocker 1 & Major 1: Exact Version Pinning, generated_at <= as_of, Invalidated Rejection
  // ============================================================================

  it('blocks historical v2 prose smuggling citing v1, enforces changed_at <= generated_at, and rejects empty basis_memories (Blocker 1)', () => {
    // 1. Exact Round-2 counterexample: MEM-02@v1 (Mar 10: 调试) + MEM-02@v2 (Apr 10: 完工转固).
    //    Historical curated entry at as_of=Mar 20 cites MEM-02@v1 but smuggles v2 fact ("二期产线已经完工转固。")
    const v2ProseSmuggleBundle = makeMinimalBundle({
      curatedSyntheses: [
        {
          as_of: '2026-03-20T23:59:59.000Z',
          generated_at: '2026-03-20T20:00:00.000Z',
          company_theme: '历史切面偷夹未来正文测试',
          overall_stance: '二期产线已经完工转固。',
          highlights: [],
          risks_and_concerns: [],
          follow_up_focus: [],
          basis_memories: [{ memory_id: 'MEM-02', version: 1 }],
        },
      ],
    });
    expect(() => parseSimulationBundleJson(JSON.stringify(v2ProseSmuggleBundle))).toThrow(/历史回放防剧透策略/);

    // Runtime defense-in-depth: even if buildCompanySynthesisFromProfile is invoked directly at historical as_of
    // with a curated record carrying v2 prose, it MUST ignore curated prose and synthesize live from MEM-02@v1!
    const cleanBundle = parseSimulationBundleJson(JSON.stringify(makeMinimalBundle()));
    const client = new DemoMemoryClient();
    client.loadCustomDatasets(cleanBundle.datasets, { dataOrigin: 'synthetic', synthetic: true });
    const histProfile = client.getCompanyProfile('SIM-RECT', '2026-03-20T23:59:59.000Z')!;
    const runtimeHistSyn = buildCompanySynthesisFromProfile({
      profile: histProfile,
      asOf: '2026-03-20T23:59:59.000Z',
      queryText: '',
      generatedAt: '2026-03-20T20:00:00.000Z',
      mode: 'demo',
      curated: {
        as_of: null,
        generated_at: '2026-03-20T20:00:00.000Z',
        company_theme: '不应出现的静态主题',
        overall_stance: '二期产线已经完工转固。',
        highlights: [],
        risks_and_concerns: [],
        follow_up_focus: [],
        basis_memories: [{ memory_id: 'MEM-02', version: 1 }],
      },
    });
    expect(runtimeHistSyn.overall_stance).not.toContain('完工转固');
    expect(runtimeHistSyn.source_memories).toContainEqual({ memory_id: 'MEM-02', version: 1 });
    expect(runtimeHistSyn.source_memories).not.toContainEqual({ memory_id: 'MEM-02', version: 2 });

    // 2. Empty basis_memories MUST throw
    const emptyBasisBundle = makeMinimalBundle({
      curatedSyntheses: [
        {
          as_of: null,
          generated_at: '2026-04-15T10:00:00.000Z',
          company_theme: '空来源测试',
          overall_stance: '缺少来源绑定。',
          highlights: [],
          risks_and_concerns: [],
          follow_up_focus: [],
          basis_memories: [],
        },
      ],
    });
    expect(() => parseSimulationBundleJson(JSON.stringify(emptyBasisBundle))).toThrow(/basis_memories/);

    // 3. Time lower-bound: generated_at earlier than ANY basis memory changed_at MUST throw at load time
    //    AND be bypassed at runtime (MEM-02@v2 changed_at=2026-04-10, generated_at=2026-03-05!)
    const earlyGenBundle = makeMinimalBundle({
      curatedSyntheses: [
        {
          as_of: null,
          generated_at: '2026-03-05T00:00:00.000Z',
          company_theme: '早产生成时间测试',
          overall_stance: '生成时间早于来源版本更新时间。',
          highlights: [],
          risks_and_concerns: [],
          follow_up_focus: [],
          basis_memories: [{ memory_id: 'MEM-01', version: 1 }],
        },
      ],
    });
    expect(() => parseSimulationBundleJson(JSON.stringify(earlyGenBundle))).toThrow(/时间一致性错误/);

    const latestProfile = client.getCompanyProfile('SIM-RECT', null)!;
    const runtimeEarlyGenSyn = buildCompanySynthesisFromProfile({
      profile: latestProfile,
      asOf: null,
      queryText: '',
      generatedAt: '2026-04-15T12:00:00.000Z',
      mode: 'demo',
      curated: {
        as_of: null,
        generated_at: '2026-03-05T00:00:00.000Z',
        company_theme: '早产静态主题',
        overall_stance: '不应采用的早产静态正文。',
        highlights: [],
        risks_and_concerns: [],
        follow_up_focus: [],
        basis_memories: [
          { memory_id: 'MEM-01', version: 1 },
          { memory_id: 'MEM-02', version: 2 },
        ],
      },
    });
    expect(runtimeEarlyGenSyn.overall_stance).not.toBe('不应采用的早产静态正文。');

    // 4. Stale version pin on latest view (claiming v1 when v2 is active) MUST throw
    const staleVerBundle = makeMinimalBundle({
      curatedSyntheses: [
        {
          as_of: null,
          generated_at: '2026-04-15T10:00:00.000Z',
          company_theme: '旧版本引用测试',
          overall_stance: '引用过期版本。',
          highlights: [],
          risks_and_concerns: [],
          follow_up_focus: [],
          basis_memories: [{ memory_id: 'MEM-02', version: 1 }],
        },
      ],
    });
    expect(() => parseSimulationBundleJson(JSON.stringify(staleVerBundle))).toThrow(/版本一致性错误/);
  });

  it('rejects invalidated basis memories at load time and falls back cleanly at runtime (Major 1)', () => {
    // 1. Latest as_of where MEM-02@v2 is invalidated MUST throw at load time
    const invLatestBundle = makeMinimalBundle({
      mem02V2Lifecycle: 'invalidated',
      curatedSyntheses: [
        {
          as_of: null,
          generated_at: '2026-04-15T10:00:00.000Z',
          company_theme: '引用失效记忆测试',
          overall_stance: '试图依赖已失效的MEM-02。',
          highlights: [],
          risks_and_concerns: [],
          follow_up_focus: [],
          basis_memories: [
            { memory_id: 'MEM-01', version: 1 },
            { memory_id: 'MEM-02', version: 2 },
          ],
        },
      ],
    });
    expect(() => parseSimulationBundleJson(JSON.stringify(invLatestBundle))).toThrow(/失效状态/);

    // 2. Historical as_of BEFORE invalidation (Mar 20) synthesizes live from active MEM-02@v1
    const cleanInvBundle = parseSimulationBundleJson(
      JSON.stringify(makeMinimalBundle({ mem02V2Lifecycle: 'invalidated' })),
    );
    const client = new DemoMemoryClient();
    client.loadCustomDatasets(cleanInvBundle.datasets, { dataOrigin: 'synthetic', synthetic: true });
    const histSyn = client.getCompanySynthesis('SIM-RECT', '2026-03-20T23:59:59.000Z');
    expect(histSyn.source_memories).toContainEqual({ memory_id: 'MEM-02', version: 1 });

    // 3. Runtime defense-in-depth: buildCompanySynthesisFromProfile refuses stale curated prose if a basis memory is no longer active
    const latestProfile = client.getCompanyProfile('SIM-RECT', null)!; // MEM-02@v2 is invalidated, absent from active memories
    const staleCurated: CuratedSynthesisRecord = {
      as_of: null,
      generated_at: '2026-04-15T10:00:00.000Z',
      company_theme: '过期精选',
      overall_stance: '不应返回的过期精选正文。',
      highlights: [],
      risks_and_concerns: [],
      follow_up_focus: [],
      basis_memories: [
        { memory_id: 'MEM-01', version: 1 },
        { memory_id: 'MEM-02', version: 1 },
      ],
    };
    const runtimeSyn = buildCompanySynthesisFromProfile({
      profile: latestProfile,
      asOf: null,
      queryText: '',
      generatedAt: '2026-04-15T12:00:00.000Z',
      mode: 'demo',
      curated: staleCurated,
    });
    expect(runtimeSyn.overall_stance).not.toBe('不应返回的过期精选正文。');
  });

  // ============================================================================
  // Major 2: Cache Invalidation across ALL 4 Mutation Paths (Auto UPDATE, Auto ADD, Manual Edit, Confirm)
  // ============================================================================

  it('invalidates curated_syntheses across auto-ADD, auto-UPDATE, manual edit, and manual verification (Major 2)', () => {
    const makeLoadedClient = () => {
      const bundle = makeMinimalBundle({
        curatedSyntheses: [
          {
            as_of: null,
            generated_at: '2026-04-15T10:00:00.000Z',
            company_theme: '精选主题标识',
            overall_stance: '原始精选综合观察正文。',
            highlights: ['特种膜材主业明确。'],
            risks_and_concerns: [],
            follow_up_focus: [],
            basis_memories: [
              { memory_id: 'MEM-01', version: 1 },
              { memory_id: 'MEM-02', version: 2 },
            ],
          },
        ],
      });
      const parsed = parseSimulationBundleJson(JSON.stringify(bundle));
      const client = new DemoMemoryClient();
      client.loadCustomDatasets(parsed.datasets, { dataOrigin: 'synthetic', synthetic: true });
      return client;
    };

    // Path A: Auto-capture ADD (brand-new unmatched memory -> MEM-LIVE-xx)
    const clientAdd = makeLoadedClient();
    expect(clientAdd.getCompanySynthesis('SIM-RECT', null).overall_stance).toBe('原始精选综合观察正文。');
    const addTurn = clientAdd.runAgentTurn({
      text: '补充调研记录：清澜精密近期开展独立实验室外部认证测试',
      sessionCompanyIds: ['SIM-RECT'],
      asOf: null,
    });
    expect((addTurn.assistant_message.auto_captures ?? []).some((c) => c.action === 'ADD')).toBe(true);
    expect(clientAdd.getCompanySynthesis('SIM-RECT', null).overall_stance).not.toBe('原始精选综合观察正文。');

    // Path B: Auto-capture UPDATE (matched existing topic on COMP-XUYANG -> MEM-001)
    const updBundle = makeMinimalBundle({
      curatedSyntheses: [
        {
          as_of: null,
          generated_at: '2026-04-15T10:00:00.000Z',
          company_theme: '自动更新测试精选',
          overall_stance: '自动更新前的精选综合观察正文。',
          highlights: [],
          risks_and_concerns: [],
          follow_up_focus: [],
          basis_memories: [{ memory_id: 'MEM-001', version: 1 }],
        },
      ],
    });
    const updComp = updBundle.companies[0]!;
    updComp.company.company_id = 'COMP-XUYANG';
    updComp.company.name = '旭阳新材';
    updComp.sources[0]!.company_id = 'COMP-XUYANG';
    (updComp as Record<string, unknown>).memory_histories = {
      'MEM-001': [
        makeSnapshot({
          memory_id: 'MEM-001',
          company_id: 'COMP-XUYANG',
          version: 1,
          title: '主营业务',
          impression: '主营复合新材',
        }),
      ],
    };
    updComp.events = [
      {
        ...updComp.events[1]!,
        company_id: 'COMP-XUYANG',
        memory_id: 'MEM-001',
      },
    ];
    const parsedUpd = parseSimulationBundleJson(JSON.stringify(updBundle));
    const clientUpd = new DemoMemoryClient();
    clientUpd.loadCustomDatasets(parsedUpd.datasets, { dataOrigin: 'synthetic', synthetic: true });
    expect(clientUpd.getCompanySynthesis('COMP-XUYANG', null).overall_stance).toBe(
      '自动更新前的精选综合观察正文。',
    );
    const updTurn = clientUpd.runAgentTurn({
      text: '补充调研记录：旭阳新材新增华东新能源主机厂复合结构件定点',
      sessionCompanyIds: ['COMP-XUYANG'],
      asOf: null,
    });
    expect((updTurn.assistant_message.auto_captures ?? []).some((c) => c.action === 'UPDATE')).toBe(true);
    expect(clientUpd.getCompanySynthesis('COMP-XUYANG', null).overall_stance).not.toBe(
      '自动更新前的精选综合观察正文。',
    );

    // Path C: Manual confirmMemoryVerification
    const clientConfirm = makeLoadedClient();
    // Create a pending version first via manual edit, reload curated on another client, or test directly
    const bundlePending = makeMinimalBundle({
      curatedSyntheses: [
        {
          as_of: null,
          generated_at: '2026-04-15T10:00:00.000Z',
          company_theme: '待复核精选',
          overall_stance: '待复核精选正文。',
          highlights: [],
          risks_and_concerns: [],
          follow_up_focus: [],
          basis_memories: [
            { memory_id: 'MEM-01', version: 1 },
            { memory_id: 'MEM-02', version: 2 },
          ],
        },
      ],
    });
    (bundlePending.companies[0]!.memory_histories['MEM-01']![0] as MemorySnapshotView).verification_status =
      'pending';
    const parsedPending = parseSimulationBundleJson(JSON.stringify(bundlePending));
    clientConfirm.loadCustomDatasets(parsedPending.datasets, { dataOrigin: 'synthetic', synthetic: true });
    expect(clientConfirm.getCompanySynthesis('SIM-RECT', null).overall_stance).toBe('待复核精选正文。');
    clientConfirm.confirmMemoryVerification({
      company_id: 'SIM-RECT',
      memory_id: 'MEM-01',
      expected_version: 1,
      review_note: '已核对原文确认',
    });
    expect(clientConfirm.getCompanySynthesis('SIM-RECT', null).overall_stance).not.toBe('待复核精选正文。');
  });

  // ============================================================================
  // Major 3: Structured follow_up_focus exact binding (NO array-index guessing)
  // ============================================================================

  it('binds follow_up_focus citations strictly from explicit basis_memories and never guesses by index (Major 3)', () => {
    const bundle = makeMinimalBundle({
      curatedSyntheses: [
        {
          as_of: null,
          generated_at: '2026-04-15T10:00:00.000Z',
          company_theme: '结构化关注项测试',
          overall_stance: '主业稳健且产线转固。',
          highlights: ['特种膜材主业明确。'],
          risks_and_concerns: [],
          follow_up_focus: [
            {
              text: '关注主营业务客户拓展进度',
              basis_memories: [{ memory_id: 'MEM-01', version: 1 }],
            },
            {
              text: '持续关注行业宏观价格波动',
            },
          ],
          basis_memories: [
            { memory_id: 'MEM-01', version: 1 },
            { memory_id: 'MEM-02', version: 2 },
          ],
        },
      ],
    });
    const parsed = parseSimulationBundleJson(JSON.stringify(bundle));
    const client = new DemoMemoryClient();
    client.loadCustomDatasets(parsed.datasets, { dataOrigin: 'synthetic', synthetic: true });
    const syn = client.getCompanySynthesis('SIM-RECT', null);

    expect(syn.followup_directions[0]).toBe('关注主营业务客户拓展进度（MEM-01@v1）。');
    // Second item has NO basis_memories -> MUST NOT fabricate MEM-02@v2 by array index!
    expect(syn.followup_directions[1]).toBe('持续关注行业宏观价格波动。');
    expect(syn.followup_directions[1]).not.toContain('MEM-02');
  });

  // ============================================================================
  // Major 4, Major 5 & Minor 1: Cross-Stage Validation, Historical Version Rollback, Dense Dedup
  // ============================================================================

  it('rolls back multi-version memories to <= as_of instead of dropping them (Major 5)', () => {
    const rec01 = makeRecord([
      makeSnapshot({
        memory_id: 'MEM-01',
        version: 1,
        changed_at: '2026-03-10T10:00:00.000Z',
        memory_category: 'company_profile',
        topic_key: 'main_business',
        title: '三月主业快照',
        related_memory_ids: ['MEM-02'],
      }),
    ]);
    const rec02 = makeRecord([
      makeSnapshot({
        memory_id: 'MEM-02',
        version: 2,
        changed_at: '2026-04-10T10:00:00.000Z',
        memory_category: 'tracking_issue',
        memory_type: 'regulatory_issue',
        topic_key: 'major_project_followup',
        title: '四月二期完工转固',
        tracking_status: 'completed',
        related_memory_ids: ['MEM-01'],
      }),
      makeSnapshot({
        memory_id: 'MEM-02',
        version: 1,
        changed_at: '2026-03-10T10:00:00.000Z',
        memory_category: 'tracking_issue',
        memory_type: 'regulatory_issue',
        topic_key: 'major_project_followup',
        title: '三月二期在建调试',
        tracking_status: 'in_progress',
        related_memory_ids: ['MEM-01'],
      }),
    ]);
    const fakeProfile = {
      company: { company_id: 'SIM-RECT', name: '清澜精密', sector: '特种材料' },
      categories_summary: [],
      core_topics_covered: 2,
      core_topics_total: 8,
      core_coverage_pct: 25,
      disputed_count: 0,
      risk_count: 0,
      data_incomplete: false,
    } as unknown as CompanyProfileView;

    const cutoff = '2026-03-20T23:59:59.000Z';
    const chains = buildCoreCausalChains({
      profile: fakeProfile,
      memories: [rec01, rec02],
      asOf: cutoff,
    });
    expect(chains.totalMemories).toBe(2);
    expect(chains.chains).toHaveLength(1);
    const mem02Node = chains.chains[0]!.stages
      .flatMap((s) => s.nodes)
      .find((n) => n.memoryId === 'MEM-02');
    expect(mem02Node).toBeTruthy();
    expect(mem02Node!.version).toBe(1);
    expect(mem02Node!.title).toBe('三月二期在建调试');

    const map = buildCompanyTopicRelationMap({
      profile: fakeProfile,
      memories: [rec01, rec02],
      asOf: cutoff,
    });
    expect(map.totalNodes).toBe(2);
    const mapMem02 = [...map.leftDomains, ...map.rightDomains]
      .flatMap((d) => d.nodes)
      .find((n) => n.memoryId === 'MEM-02');
    expect(mapMem02?.version).toBe(1);
  });

  it('rejects single-stage chains, prevents dense-graph duplicate risk chains, and separates isolated vs otherConnected counts (Major 4, Minor 1)', () => {
    const fakeProfile = {
      company: { company_id: 'SIM-RECT', name: '清澜精密', sector: '特种材料' },
      categories_summary: [],
    } as unknown as CompanyProfileView;

    // 1. Single-stage memories linked only within company_profile -> MUST produce 0 threads
    const p1 = makeRecord([
      makeSnapshot({ memory_id: 'P1', memory_category: 'company_profile', topic_key: 'main_business', related_memory_ids: ['P2'] }),
    ]);
    const p2 = makeRecord([
      makeSnapshot({ memory_id: 'P2', memory_category: 'company_profile', topic_key: 'business_model', related_memory_ids: ['P1'] }),
    ]);
    const singleStage = buildCoreCausalChains({
      profile: fakeProfile,
      memories: [p1, p2],
      asOf: null,
    });
    expect(singleStage.chains).toHaveLength(0);
    expect(singleStage.otherConnectedCount).toBe(2);
    expect(singleStage.isolatedMemoriesCount).toBe(0);

    // 2. Dense graph: two risk anchors sharing the exact same 5 neighbors -> MUST deduplicate via Jaccard guard
    const shared = ['F1', 'F2', 'E1', 'E2', 'E3'];
    const r1 = makeRecord([
      makeSnapshot({
        memory_id: 'R1',
        memory_category: 'tracking_issue',
        memory_type: 'risk',
        topic_key: 'legal_compliance_followup',
        risk_status: 'under_review',
        tracking_status: 'monitoring',
        related_memory_ids: shared,
      }),
    ]);
    const r2 = makeRecord([
      makeSnapshot({
        memory_id: 'R2',
        memory_category: 'tracking_issue',
        memory_type: 'risk',
        topic_key: 'commitment_rectification',
        risk_status: 'identified',
        tracking_status: 'monitoring',
        related_memory_ids: shared,
      }),
    ]);
    // Omnibus review hub linked to >=4 nodes + anchor R3 linked ONLY to omnibus review -> must NOT pull omnibus back via fallback
    const omni = makeRecord([
      makeSnapshot({
        memory_id: 'OMNI',
        memory_category: 'review_record',
        memory_type: 'review_record',
        topic_key: 'stage_review_conclusion',
        related_memory_ids: ['F1', 'F2', 'E1', 'E2', 'R3'],
      }),
    ]);
    const r3 = makeRecord([
      makeSnapshot({
        memory_id: 'R3',
        memory_category: 'tracking_issue',
        memory_type: 'regulatory_issue',
        topic_key: 'regulatory_inquiry',
        tracking_status: 'in_progress',
        related_memory_ids: ['OMNI'],
      }),
    ]);
    const iso = makeRecord([
      makeSnapshot({ memory_id: 'ISO', memory_category: 'company_profile', topic_key: 'org_governance', related_memory_ids: [] }),
    ]);
    const sharedRecs = [
      makeRecord([makeSnapshot({ memory_id: 'F1', memory_category: 'company_profile', topic_key: 'main_business', related_memory_ids: ['R1', 'R2', 'OMNI'] })]),
      makeRecord([makeSnapshot({ memory_id: 'F2', memory_category: 'company_profile', topic_key: 'ownership', related_memory_ids: ['R1', 'R2', 'OMNI'] })]),
      makeRecord([makeSnapshot({ memory_id: 'E1', memory_category: 'major_event', memory_type: 'event', topic_key: 'regulatory_legal_event', related_memory_ids: ['R1', 'R2', 'OMNI'] })]),
      makeRecord([makeSnapshot({ memory_id: 'E2', memory_category: 'financial_characteristics', topic_key: 'revenue', related_memory_ids: ['R1', 'R2', 'OMNI'] })]),
      makeRecord([makeSnapshot({ memory_id: 'E3', memory_category: 'financial_characteristics', topic_key: 'cash_flow', related_memory_ids: ['R1', 'R2'] })]),
    ];

    const dense = buildCoreCausalChains({
      profile: fakeProfile,
      memories: [r1, r2, r3, omni, iso, ...sharedRecs],
      asOf: null,
      maxChains: 3,
    });
    expect(dense.chains).toHaveLength(1);
    expect(dense.chains[0]!.anchorMemoryId).toBe('R1');
    expect(dense.chains[0]!.nodeIds).not.toContain('OMNI');
    expect(dense.isolatedMemoriesCount).toBe(1);
    expect(dense.otherConnectedCount).toBeGreaterThan(0);
  });

  // ============================================================================
  // Major 6, Minor 2, Minor 3, Minor 4: Right Panel data_incomplete, Closed States, Invalidated Pill, Switcher Reset
  // ============================================================================

  it('displays data_incomplete risk warning in Right Panel even when status=OK and partialWarning is absent (Major 6)', async () => {
    const user = userEvent.setup();
    const demoClient = new DemoMemoryClient();
    const base = createDemoWorkbenchServices(demoClient);
    const partialProfileServices: WorkbenchServices = {
      ...base,
      query: {
        ...base.query,
        getCompanyProfile: async (companyId, asOf, signal) => {
          const res = await base.query.getCompanyProfile(companyId, asOf, signal);
          if (res.data && companyId === 'COMP-XUYANG') {
            return {
              status: 'OK',
              data: {
                ...res.data,
                data_incomplete: true,
                risk_count: 0,
              },
            };
          }
          return res;
        },
      },
    };

    render(createElement(App, { services: partialProfileServices }));
    const rightPanel = screen.getByLabelText('企业记忆面板');
    const dirToggle = within(rightPanel).queryByRole('button', { name: /浏览已归档企业/ });
    if (dirToggle && dirToggle.getAttribute('aria-expanded') === 'false') {
      await user.click(dirToggle);
    }
    await user.click(within(rightPanel).getByRole('button', { name: /旭阳新材/ }));
    await user.click(await within(rightPanel).findByRole('tab', { name: /^印象/ }));

    expect(await within(rightPanel).findByText('风险信息不完整，不能据此判断无风险')).toBeTruthy();
  });

  it('resets memSearch on session switcher company change with proper ARIA and exposes invalidated filter in Right Panel (Minor 3, Minor 4)', async () => {
    const user = userEvent.setup();
    render(createElement(App));

    // Send a multi-company turn to populate session switcher with >= 2 companies
    const input = screen.getByLabelText('向企业研审 Agent 提问或输入新调研信息');
    await user.type(input, '对比一下旭阳新材和星澜光电装备的财务特征与风险');
    await user.click(screen.getByRole('button', { name: '发送消息' }));

    const rightPanel = screen.getByLabelText('企业记忆面板');
    const switcher = await within(rightPanel).findByRole('group', {
      name: '本会话涉及企业快捷切换',
    });
    const switcherBtns = within(switcher).getAllByRole('button');
    expect(switcherBtns.length).toBeGreaterThanOrEqual(2);
    expect(switcherBtns.some((b) => b.getAttribute('aria-pressed') === 'true')).toBe(true);

    // Go to 印象 tab and enter a company-specific search term
    await user.click(within(rightPanel).getByRole('tab', { name: /^印象/ }));
    const searchInput = within(rightPanel).getByLabelText('筛选记忆关键词') as HTMLInputElement;
    await user.type(searchInput, '不存在的冷门过滤词XYZ');
    expect(searchInput.value).toBe('不存在的冷门过滤词XYZ');
    expect(within(rightPanel).getByText('暂无匹配记忆')).toBeTruthy();

    // Switch company via session switcher -> memSearch MUST reset!
    const otherBtn = switcherBtns.find((b) => b.getAttribute('aria-pressed') === 'false')!;
    await user.click(otherBtn);
    await waitFor(() => {
      const updatedInput = within(rightPanel).getByLabelText('筛选记忆关键词') as HTMLInputElement;
      expect(updatedInput.value).toBe('');
      expect(within(rightPanel).queryByText('暂无匹配记忆')).toBeNull();
    });

    // Check invalidated pill in Right Panel on COMP-XUYANG (which has an invalidated rumor memory)
    const companySelect = within(rightPanel).getByLabelText('记忆面板切换企业');
    await user.selectOptions(companySelect, 'COMP-XUYANG');
    const invBtn = await within(rightPanel).findByRole('button', { name: /^已失效 \(\d+\)$/ });
    await user.click(invBtn);
    expect(invBtn.getAttribute('aria-pressed')).toBe('true');
    expect(within(rightPanel).getAllByText('已失效').length).toBeGreaterThan(0);
  });

  it('preserves closed semantic statuses (已完成 / 已化解 / 已终止) in prose mode (Minor 2)', () => {
    const records: MemoryRecordView[] = [
      makeRecord([
        makeSnapshot({
          memory_id: 'M-DONE',
          memory_category: 'tracking_issue',
          memory_type: 'regulatory_issue',
          topic_key: 'major_project_followup',
          impression: '双项目全额完工转固',
          tracking_status: 'completed',
        }),
      ]),
      makeRecord([
        makeSnapshot({
          memory_id: 'M-RES',
          memory_category: 'tracking_issue',
          memory_type: 'risk',
          topic_key: 'commitment_rectification',
          impression: '关联拆借已完成清偿整改',
          risk_status: 'resolved',
          tracking_status: 'completed',
        }),
      ]),
      makeRecord([
        makeSnapshot({
          memory_id: 'M-TERM',
          memory_category: 'tracking_issue',
          memory_type: 'regulatory_issue',
          topic_key: 'major_project_followup',
          impression: '二轮收购重组终止',
          tracking_status: 'terminated',
        }),
      ]),
    ];

    render(
      createElement(IntegratedMemoryDossier, {
        memories: records,
        asOf: null,
        showSpotlight: false,
        onOpenMemory: () => {},
      }),
    );

    expect(screen.getAllByText('已完成').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('已化解/闭环')).toBeTruthy();
    expect(screen.getByText('已终止')).toBeTruthy();
  });

  // ============================================================================
  // Minor 5: Deterministic Non-Overlapping Highlight Scanner, Metacharacters, Conflicts, XSS Safety
  // ============================================================================

  it('handles overlapping terms, regex metacharacters, XSS payloads, and conflicting tones deterministically (Minor 5)', () => {
    // 1. Overlapping terms (甲乙 risk + 乙丙 positive): earliest start wins without dropping 丙
    const { container: c1 } = render(
      createElement(
        'p',
        null,
        renderHighlightedSynthesisText('甲乙丙丁', [
          { text: '乙丙', tone: 'positive' },
          { text: '甲乙', tone: 'risk' },
        ]),
      ),
    );
    expect(c1.textContent).toBe('甲乙丙丁');
    const strongs1 = c1.querySelectorAll('strong');
    expect(strongs1).toHaveLength(1);
    expect(strongs1[0]!.textContent).toBe('甲乙');
    expect(strongs1[0]!.className).toContain('synth-hl-risk');

    // 2. Regex metacharacters & HTML/script payload render strictly as escaped text (zero injected DOM elements)
    const xssText = '增速(+18.6%)[$100]与<img src=x onerror=alert(1)>测试';
    const { container: c2 } = render(
      createElement(
        'p',
        null,
        renderHighlightedSynthesisText(xssText, [
          { text: '(+18.6%)[$100]', tone: 'positive' },
          { text: '<img src=x onerror=alert(1)>', tone: 'risk' },
        ]),
      ),
    );
    expect(c2.textContent).toBe(xssText);
    expect(c2.querySelectorAll('img')).toHaveLength(0);
    expect(c2.querySelectorAll('strong')).toHaveLength(2);

    // 3. Conflicting duplicate highlight_terms tones rejected at load time
    const conflictBundle = makeMinimalBundle({
      curatedSyntheses: [
        {
          as_of: null,
          generated_at: '2026-04-15T10:00:00.000Z',
          company_theme: '冲突高亮测试',
          overall_stance: '测试重复词冲突色标。',
          highlights: [],
          risks_and_concerns: [],
          follow_up_focus: [],
          highlight_terms: [
            { text: '重复词', tone: 'positive' },
            { text: '重复词', tone: 'risk' },
          ],
          basis_memories: [{ memory_id: 'MEM-01', version: 1 }],
        },
      ],
    });
    expect(() => parseSimulationBundleJson(JSON.stringify(conflictBundle))).toThrow(/同名冲突色标/);
  });

  // ============================================================================
  // Round-2 Minor & Test Gaps: Adjacent Stage Connectors, Empty Graph Fallback, Keyboard Access
  // ============================================================================

  it('renders adjacent stage connector ONLY when real edge connects those adjacent stages, distinguishes cross-topic edge count, supports keyboard Enter, and falls back on empty graph', async () => {
    const user = userEvent.setup();
    const fakeProfile = {
      company: { company_id: 'SIM-RECT', name: '清澜精密', sector: '特种材料' },
      categories_summary: [],
      core_topics_covered: 3,
      core_topics_total: 8,
      core_coverage_pct: 38,
      disputed_count: 0,
      risk_count: 1,
      data_incomplete: false,
    } as unknown as CompanyProfileView;

    // 1. 3-stage graph: A (foundation) -- B (impact) AND A (foundation) -- C (outcome), with NO B--C edge!
    const nodeA = makeRecord([
      makeSnapshot({
        memory_id: 'A',
        memory_category: 'company_profile',
        topic_key: 'main_business',
        title: '核心主营材料',
        related_memory_ids: ['B', 'C'],
      }),
    ]);
    const nodeB = makeRecord([
      makeSnapshot({
        memory_id: 'B',
        memory_category: 'major_event',
        memory_type: 'event',
        topic_key: 'regulatory_legal_event',
        title: '关键监管事件',
        related_memory_ids: ['A'],
      }),
    ]);
    const nodeC = makeRecord([
      makeSnapshot({
        memory_id: 'C',
        memory_category: 'tracking_issue',
        memory_type: 'risk',
        topic_key: 'legal_compliance_followup',
        risk_status: 'under_review',
        tracking_status: 'monitoring',
        title: '合规风险持续跟踪',
        related_memory_ids: ['A'],
      }),
    ]);

    const chainsModel = buildCoreCausalChains({
      profile: fakeProfile,
      memories: [nodeA, nodeB, nodeC],
      asOf: null,
    });
    expect(chainsModel.chains).toHaveLength(1);
    const ch = chainsModel.chains[0]!;
    expect(ch.stages).toHaveLength(3);
    // Stage 0 -> Stage 1 has edge A-B (1), Stage 1 -> Stage 2 has NO direct edge B-C (0)!
    expect(ch.adjacentStageEdgeCounts).toEqual([1, 0]);
    expect(ch.crossTopicEdgeCount).toBe(2);

    const onOpen = vi.fn();
    const { container, unmount } = render(
      createElement(CompanyTopicRelationMap, {
        profile: fakeProfile,
        memories: [nodeA, nodeB, nodeC],
        asOf: null,
        onOpenMemory: onOpen,
      }),
    );

    // Strictly ONE "关联" connector chip rendered (between Stage 0 and Stage 1), zero false connector between Stage 1 and Stage 2
    expect(container.querySelectorAll('.viz-chain-link-chip')).toHaveLength(1);
    expect(container.querySelectorAll('.viz-chain-stage-gap')).toHaveLength(1);

    // Keyboard Tab / Focus + Enter activates the node card cleanly
    const targetBtn = screen.getByRole('button', { name: /图谱节点：主营业务/ });
    targetBtn.focus();
    expect(document.activeElement).toBe(targetBtn);
    await user.keyboard('{Enter}');
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen.mock.calls[0]?.[0]?.memory_id).toBe('A');
    unmount();

    // 2. Empty relation graph (zero related_memory_ids) cleanly falls back to 全量主题胶囊总览
    const iso1 = makeRecord([
      makeSnapshot({ memory_id: 'ISO1', memory_category: 'company_profile', topic_key: 'main_business', related_memory_ids: [] }),
    ]);
    const iso2 = makeRecord([
      makeSnapshot({ memory_id: 'ISO2', memory_category: 'financial_characteristics', topic_key: 'revenue', related_memory_ids: [] }),
    ]);
    render(
      createElement(CompanyTopicRelationMap, {
        profile: fakeProfile,
        memories: [iso1, iso2],
        asOf: null,
        onOpenMemory: vi.fn(),
      }),
    );
    expect(screen.getByText('全量主题胶囊总览')).toBeTruthy();
    expect(screen.getByText('企业记忆中枢')).toBeTruthy();
  });
});
