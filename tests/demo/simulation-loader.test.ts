// @vitest-environment jsdom
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import App, { TURN_ANIMATION_CONFIG } from '../../web/src/App.js';
import { DemoMemoryClient } from '../../web/src/services/demo-memory-client.js';
import { createDemoWorkbenchServices } from '../../web/src/services/workbench-services.js';
import {
  classifySourceProvenance,
  getSourceProvenancePrefix,
  parseSimulationBundleJson,
} from '../../web/src/services/simulation-loader.js';
import {
  compareUtcTimestamps,
  isValidUtcMillis,
  parseStrictUtcMillis,
} from '../../web/src/services/validation.js';
import type { CompanyDataset } from '../../web/src/services/demo-data.js';

TURN_ANIMATION_CONFIG.recallDelayMs = 0;
TURN_ANIMATION_CONFIG.updateDelayMs = 0;

function makeValidBundleObject(overrides?: {
  schema_version?: string;
  data_origin?: 'real_disclosure' | 'synthetic' | 'unknown';
  synthetic?: boolean;
  source_data_origin?: 'real_disclosure' | 'synthetic' | 'unknown';
  source_synthetic?: boolean;
  source_note?: string;
  board_tag?: string;
}) {
  const source: Record<string, unknown> = {
    id: 'SIM-DOC-1',
    company_id: 'SIM-ALPHA',
    source_kind: 'document',
    document_type: 'annual_report',
    kind_label: '年度报告',
    title: '2025 年年度报告（本地测试样本）',
    published_at: '2026-01-20T00:00:00.000Z',
    available_at: '2026-01-20T00:00:00.000Z',
    report_period: '2025',
    synthetic_note: overrides?.source_note ?? '本地真实解析文档：mock/path/alpha_2025.md',
    segments: [
      {
        anchor: 'A01',
        source_ref: { kind: 'document_chunk', document_id: 'SIM-DOC-1', chunk_id: 'C01' },
        title: '主营业务概览',
        page: 12,
        section: '第三节',
        available_at: '2026-01-20T00:00:00.000Z',
        text: '虚构测试样本：主营特种膜材与功能涂层，2025 年实现营收 8.20 亿元。',
      },
      {
        anchor: 'A02',
        source_ref: { kind: 'document_chunk', document_id: 'SIM-DOC-1', chunk_id: 'C02' },
        title: '产能扩建进展',
        page: 35,
        section: '第四节',
        available_at: '2026-06-15T00:00:00.000Z',
        text: '虚构测试样本：二期产线已于 2026 年 6 月完成调试并转固。',
      },
    ],
  };
  if (overrides?.source_data_origin !== undefined) {
    source.data_origin = overrides.source_data_origin;
  }
  if (overrides?.source_synthetic !== undefined) {
    source.synthetic = overrides.source_synthetic;
  }

  const bundle: Record<string, unknown> = {
    schema_version: overrides?.schema_version ?? '1.3.0',
    scope: 'FICTIONAL_UNIT_TEST_SIM_BUNDLE',
    compliance_notice: '纯单元测试虚构夹具，不代表任何真实企业。',
    companies: [
      {
        company: {
          company_id: 'SIM-ALPHA',
          code: '899001',
          name: '云帆虚构新材',
          short_name: '云帆新材',
          sector: '虚构特种材料',
          board_tag: overrides?.board_tag ?? '北交所（演示仿真）',
          summary: '纯虚构测试企业 A，用于验证本地 JSON 运行时加载。',
          latest_cutoff_label: '2026-06-30',
          report_periods: ['2025', '2026Q1'],
          as_of_presets: [
            { value: null, label: '当前最新（2026-06-30）', description: '最新状态' },
            { value: '2026-01-31T23:59:59.000Z', label: '2026-01-31（初建底座）', description: '历史节点' },
          ],
        },
        sources: [source],
        // Intentionally oldest-first to verify loader enforces newest-first sorting
        memory_histories: {
          'SIM-MEM-01': [
            {
              memory_id: 'SIM-MEM-01',
              company_id: 'SIM-ALPHA',
              version: 1,
              changed_at: '2026-01-20T12:00:00.000Z',
              created_at: '2026-01-20T12:00:00.000Z',
              updated_at: '2026-01-20T12:00:00.000Z',
              memory_category: 'company_profile',
              memory_type: 'company_fact',
              topic_key: 'main_business',
              title: '特种膜材主营业务',
              impression: '主营特种膜材与功能涂层，2025 年营收 8.20 亿元',
              body: '公司主营特种膜材与功能涂层，2025 年营收 8.20 亿元[S1]。',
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
              related_memory_ids: ['SIM-MEM-02'],
              source_refs: [
                {
                  marker: '[S1]',
                  anchor: 'A01',
                  ref: { kind: 'document_chunk', document_id: 'SIM-DOC-1', chunk_id: 'C01' },
                },
              ],
              change_reason: '初建主营业务记忆',
              keywords: ['膜材', '主营', '营收'],
            },
          ],
          'SIM-MEM-02': [
            {
              memory_id: 'SIM-MEM-02',
              company_id: 'SIM-ALPHA',
              version: 1,
              changed_at: '2026-01-20T12:00:00.000Z',
              created_at: '2026-01-20T12:00:00.000Z',
              updated_at: '2026-01-20T12:00:00.000Z',
              memory_category: 'tracking_issue',
              memory_type: 'regulatory_issue',
              topic_key: 'major_project_followup',
              title: '二期产线建设进度',
              impression: '二期产线处于在建调试阶段',
              body: '二期产线建设推进中[S1]。',
              lifecycle_status: 'active',
              verification_status: 'verified',
              tracking_status: 'in_progress',
              status_as_of: '2026-01-20',
              risk_status: null,
              effective_from: null,
              effective_to: null,
              report_periods: ['2025'],
              event_time: null,
              work_time: null,
              related_memory_ids: ['SIM-MEM-01'],
              source_refs: [
                {
                  marker: '[S1]',
                  anchor: 'A01',
                  ref: { kind: 'document_chunk', document_id: 'SIM-DOC-1', chunk_id: 'C01' },
                },
              ],
              change_reason: '立项跟踪',
              keywords: ['产线', '扩产', '进度'],
            },
            {
              memory_id: 'SIM-MEM-02',
              company_id: 'SIM-ALPHA',
              version: 2,
              changed_at: '2026-06-15T12:00:00.000Z',
              created_at: '2026-01-20T12:00:00.000Z',
              updated_at: '2026-06-15T12:00:00.000Z',
              memory_category: 'tracking_issue',
              memory_type: 'regulatory_issue',
              topic_key: 'major_project_followup',
              title: '二期产线建设进度',
              impression: '二期产线已完工转固',
              body: '二期产线已完成调试并转固[S1][S2]。',
              lifecycle_status: 'active',
              verification_status: 'verified',
              tracking_status: 'completed',
              status_as_of: '2026-06-15',
              risk_status: null,
              effective_from: null,
              effective_to: null,
              report_periods: ['2025', '2026Q1'],
              event_time: null,
              work_time: null,
              related_memory_ids: ['SIM-MEM-01'],
              source_refs: [
                {
                  marker: '[S1]',
                  anchor: 'A01',
                  ref: { kind: 'document_chunk', document_id: 'SIM-DOC-1', chunk_id: 'C01' },
                },
                {
                  marker: '[S2]',
                  anchor: 'A02',
                  ref: { kind: 'document_chunk', document_id: 'SIM-DOC-1', chunk_id: 'C02' },
                },
              ],
              change_reason: '项目转固完结',
              keywords: ['产线', '转固', '完成'],
            },
          ],
        },
        events: [
          {
            event_id: 'SIM-EVT-2',
            operation_id: 'SIM-OP-2',
            company_id: 'SIM-ALPHA',
            memory_id: 'SIM-MEM-02',
            memory_title: '二期产线建设进度',
            memory_category: 'tracking_issue',
            topic_key: 'major_project_followup',
            action: 'UPDATE',
            subtype: 'status_change',
            from_version: 1,
            to_version: 2,
            changed_at: '2026-06-15T12:00:00.000Z',
            actor: { type: 'system', id: 'sim-test', label: '测试管线' },
            change_reason: '项目转固完结',
            diff_summary: '跟踪状态由进行中更新为已完成。',
            diff_highlights: ['进行中 → 已完成'],
            evidence_anchors: ['A01', 'A02'],
          },
          {
            event_id: 'SIM-EVT-1',
            operation_id: 'SIM-OP-1',
            company_id: 'SIM-ALPHA',
            memory_id: 'SIM-MEM-01',
            memory_title: '特种膜材主营业务',
            memory_category: 'company_profile',
            topic_key: 'main_business',
            action: 'ADD',
            subtype: 'new',
            from_version: null,
            to_version: 1,
            changed_at: '2026-01-20T12:00:00.000Z',
            actor: { type: 'system', id: 'sim-test', label: '测试管线' },
            change_reason: '初建主营业务记忆',
            diff_summary: '新建主营业务画像记忆。',
            diff_highlights: ['新增主营业务'],
            evidence_anchors: ['A01'],
          },
        ],
      },
      {
        company: {
          company_id: 'SIM-BETA',
          code: '899002',
          name: '蓝鲸虚构精密',
          short_name: '蓝鲸精密',
          sector: '虚构精密装备',
          board_tag: '演示案例',
          summary: '纯虚构测试企业 B。',
          latest_cutoff_label: '2026-06-30',
          report_periods: ['2025'],
          as_of_presets: [{ value: null, label: '当前最新（2026-06-30）', description: '最新状态' }],
        },
        sources: [],
        memory_histories: {},
        events: [],
      },
    ],
  };

  if (overrides?.data_origin !== undefined) {
    bundle.data_origin = overrides.data_origin;
  }
  if (overrides?.synthetic !== undefined) {
    bundle.synthetic = overrides.synthetic;
  }
  return bundle;
}

describe('Local-only simulation JSON loader & strict V1.3 contract validation', () => {
  afterEach(() => {
    cleanup();
  });

  it('validates V1.3 frozen schema, enforces newest-first versions, and preserves board_tag intact', () => {
    const parsed = parseSimulationBundleJson(
      JSON.stringify(
        makeValidBundleObject({
          data_origin: 'synthetic',
          synthetic: true,
          board_tag: '北交所（演示仿真）',
        }),
      ),
      'test-sim.json',
    );
    expect(parsed.datasets).toHaveLength(2);
    expect(parsed.label).toBe('test-sim.json');
    expect(parsed.dataOrigin).toBe('synthetic');
    expect(parsed.synthetic).toBe(true);
    expect(parsed.datasets[0]!.company.board_tag).toBe('北交所（演示仿真）');
    expect(parsed.datasets[0]!.quick_questions.length).toBeGreaterThan(0);
    expect(parsed.datasets[0]!.profile_quick_asks.length).toBeGreaterThan(0);
    expect(parsed.datasets[0]!.memory_histories['SIM-MEM-02']!.map((v) => v.version)).toEqual([2, 1]);
  });

  it('never lets free-text synthetic_note bypass synthetic or unknown provenance labeling (Blocker-1)', () => {
    // 1. Synthetic bundle with spoofed real-looking free-text note MUST stay synthetic -> 【虚构材料】
    const syntheticParsed = parseSimulationBundleJson(
      JSON.stringify(
        makeValidBundleObject({
          data_origin: 'synthetic',
          synthetic: true,
          source_note: '本地真实解析文档：spoofed_path.md',
        }),
      ),
    );
    const synSource = syntheticParsed.datasets[0]!.sources[0]!;
    expect(synSource.data_origin).toBe('synthetic');
    expect(synSource.synthetic).toBe(true);
    expect(classifySourceProvenance(synSource)).toBe('synthetic');
    expect(getSourceProvenancePrefix(synSource)).toBe('【虚构材料】');

    // 2. External bundle omitting data_origin/synthetic MUST default conservatively to unknown -> 【来源待核验】
    const unknownParsed = parseSimulationBundleJson(
      JSON.stringify(
        makeValidBundleObject({
          source_note: '本地真实解析文档：undeclared_origin.md',
        }),
      ),
    );
    const unkSource = unknownParsed.datasets[0]!.sources[0]!;
    expect(unknownParsed.dataOrigin).toBe('unknown');
    expect(unkSource.data_origin).toBe('unknown');
    expect(getSourceProvenancePrefix(unkSource)).toBe('【来源待核验】');

    // 3. Only explicit structured data_origin="real_disclosure" + synthetic=false omits fictional prefix
    const realParsed = parseSimulationBundleJson(
      JSON.stringify(
        makeValidBundleObject({
          data_origin: 'real_disclosure',
          synthetic: false,
          source_note: '公开披露文档',
        }),
      ),
    );
    expect(getSourceProvenancePrefix(realParsed.datasets[0]!.sources[0]!)).toBe('');

    // 4. Synthetic bundle rejecting child source attempting downgrade to real_disclosure / synthetic=false
    expect(() =>
      parseSimulationBundleJson(
        JSON.stringify(
          makeValidBundleObject({
            data_origin: 'synthetic',
            synthetic: true,
            source_data_origin: 'real_disclosure',
            source_synthetic: false,
          }),
        ),
      ),
    ).toThrow(/合规校验失败/);
  });

  it('rejects unsupported schema_version, illegal frozen enums, broken refs, and temporal/version inconsistencies (Major-2)', () => {
    expect(() => parseSimulationBundleJson('{invalid')).toThrow(/JSON 解析失败/);
    expect(() => parseSimulationBundleJson(JSON.stringify({ schema_version: '1.3.0', companies: [] }))).toThrow(
      /companies/,
    );

    // Unsupported schema_version
    expect(() =>
      parseSimulationBundleJson(
        JSON.stringify(makeValidBundleObject({ schema_version: '9.9.9' })),
      ),
    ).toThrow(/schema_version/);

    // Duplicate company_id
    const dupBundle = makeValidBundleObject({ data_origin: 'synthetic', synthetic: true });
    (dupBundle.companies as unknown[]).push((dupBundle.companies as unknown[])[0]);
    expect(() => parseSimulationBundleJson(JSON.stringify(dupBundle))).toThrow(/重复企业 ID/);

    // Illegal memory_type ('fact' / 'tracking_item' outside frozen 1.3.0 taxonomy)
    const badType = makeValidBundleObject({ data_origin: 'synthetic', synthetic: true }) as any;
    badType.companies[0].memory_histories['SIM-MEM-01'][0].memory_type = 'fact';
    expect(() => parseSimulationBundleJson(JSON.stringify(badType))).toThrow(/memory_category, memory_type/);

    const badTrackingType = makeValidBundleObject({ data_origin: 'synthetic', synthetic: true }) as any;
    badTrackingType.companies[0].memory_histories['SIM-MEM-02'][0].memory_type = 'tracking_item';
    expect(() => parseSimulationBundleJson(JSON.stringify(badTrackingType))).toThrow(/memory_category, memory_type/);

    // Illegal (category, topic_key) pair
    const badTopic = makeValidBundleObject({ data_origin: 'synthetic', synthetic: true }) as any;
    badTopic.companies[0].memory_histories['SIM-MEM-02'][0].topic_key = 'capacity_or_project_progress';
    expect(() => parseSimulationBundleJson(JSON.stringify(badTopic))).toThrow(/memory_category, topic_key/);

    // Version timestamp inversion (v2 changed_at earlier than v1)
    const invertedVer = makeValidBundleObject({ data_origin: 'synthetic', synthetic: true }) as any;
    invertedVer.companies[0].memory_histories['SIM-MEM-02'][1].changed_at = '2026-01-10T00:00:00.000Z';
    invertedVer.companies[0].events[0].changed_at = '2026-01-10T00:00:00.000Z';
    expect(() => parseSimulationBundleJson(JSON.stringify(invertedVer))).toThrow(/版本时间倒挂|晚于快照时间/);

    // Event changed_at mismatched with target snapshot changed_at (future snapshot leak vector)
    const mismatchedEvt = makeValidBundleObject({ data_origin: 'synthetic', synthetic: true }) as any;
    mismatchedEvt.companies[0].events[0].changed_at = '2026-03-10T12:00:00.000Z';
    expect(() => parseSimulationBundleJson(JSON.stringify(mismatchedEvt))).toThrow(/事件与目标快照时间不一致/);

    // Non-existent source anchor
    const brokenRef = makeValidBundleObject({ data_origin: 'synthetic', synthetic: true }) as any;
    brokenRef.companies[0].memory_histories['SIM-MEM-01'][0].source_refs[0].anchor = 'MISSING-99';
    expect(() => parseSimulationBundleJson(JSON.stringify(brokenRef))).toThrow(/不存在的来源锚点/);

    // V1.3 strict UTC millisecond precision & calendar validity (Round-2 Major-1)
    expect(isValidUtcMillis('2026-03-10T12:00:00.000Z')).toBe(true);
    expect(isValidUtcMillis('2024-02-29T23:59:59.999Z')).toBe(true);
    expect(isValidUtcMillis('2026-03-10T12:00:00Z')).toBe(false);
    expect(isValidUtcMillis('2026-02-31T00:00:00.000Z')).toBe(false);
    expect(isValidUtcMillis('2026-02-29T00:00:00.000Z')).toBe(false);
    expect(parseStrictUtcMillis('2026-02-31T00:00:00.000Z')).toBeNull();
    // Numeric millisecond comparison prevents mixed-precision lexicographical inversion
    expect(compareUtcTimestamps('2026-03-10T12:00:00Z', '2026-03-10T12:00:00.500Z')).toBeLessThan(0);

    // Loader rejects timestamps lacking .SSS millisecond precision
    const noMillis = makeValidBundleObject({ data_origin: 'synthetic', synthetic: true }) as any;
    noMillis.companies[0].memory_histories['SIM-MEM-01'][0].changed_at = '2026-01-20T12:00:00Z';
    noMillis.companies[0].events[1].changed_at = '2026-01-20T12:00:00Z';
    expect(() => parseSimulationBundleJson(JSON.stringify(noMillis))).toThrow(/UTC 毫秒时间戳契约/);

    // Loader rejects rolled-over invalid calendar date (2026-02-31)
    const badCalendar = makeValidBundleObject({ data_origin: 'synthetic', synthetic: true }) as any;
    badCalendar.companies[0].sources[0].available_at = '2026-02-31T00:00:00.000Z';
    expect(() => parseSimulationBundleJson(JSON.stringify(badCalendar))).toThrow(/有效日历日期/);

    // Loader rejects historical snapshot referencing a source segment arriving 500ms later
    const futureSource = makeValidBundleObject({ data_origin: 'synthetic', synthetic: true }) as any;
    futureSource.companies[0].sources[0].segments[0].available_at = '2026-01-20T12:00:00.500Z';
    futureSource.companies[0].memory_histories['SIM-MEM-01'][0].changed_at = '2026-01-20T12:00:00.000Z';
    futureSource.companies[0].events[1].changed_at = '2026-01-20T12:00:00.000Z';
    expect(() => parseSimulationBundleJson(JSON.stringify(futureSource))).toThrow(/时间一致性错误/);
  });

  it('blocks future after_snapshot leakage in DemoMemoryClient.listMemoryEvents even on tampered in-memory datasets', () => {
    const parsed = parseSimulationBundleJson(
      JSON.stringify(makeValidBundleObject({ data_origin: 'synthetic', synthetic: true })),
    );
    const tampered = structuredClone(parsed.datasets) as CompanyDataset[];
    // Simulate a tampered event whose changed_at is March 2026 while target v2 snapshot is June 2026
    tampered[0]!.events[0]!.changed_at = '2026-03-10T12:00:00.000Z';

    const client = new DemoMemoryClient();
    client.loadCustomDatasets(tampered, { dataOrigin: 'synthetic', synthetic: true });

    const marchEvents = client.listMemoryEvents('SIM-ALPHA', '2026-03-20T23:59:59.000Z');
    expect(marchEvents.some((e) => e.event_id === 'SIM-EVT-2')).toBe(false);
    expect(marchEvents.every((e) => e.after_snapshot.changed_at <= '2026-03-20T23:59:59.000Z')).toBe(true);
  });

  it('enforces 【虚构材料】 prefix in Library UI and Markdown export for synthetic companies even with spoofed real source_note (Blocker-1)', async () => {
    const user = userEvent.setup();
    const freshClient = new DemoMemoryClient();
    const services = createDemoWorkbenchServices(freshClient);
    const loadRes = await services.localSimulation!.loadFromJsonText(
      JSON.stringify(
        makeValidBundleObject({
          data_origin: 'synthetic',
          synthetic: true,
          source_note: '本地真实解析文档：spoofed_real_note.md',
        }),
      ),
      'synthetic-bundle.json',
    );
    expect(loadRes.status).toBe('OK');

    // Markdown export preserves synthetic disclosure & source prefix
    const md = freshClient.buildProfileMarkdown('SIM-ALPHA', null);
    expect(md.content).toContain('【虚构材料】');
    expect(md.content).toContain('【虚构材料】2025 年年度报告（本地测试样本）');

    render(createElement(App, { services }));

    await user.click(screen.getByRole('button', { name: /企业记忆库/ }));
    const library = screen.getByLabelText('企业记忆库工作台');
    const wall = within(library).getByLabelText('企业卡片墙');
    expect(within(wall).getAllByRole('button')).toHaveLength(2);

    // Drill into SIM-ALPHA and confirm synthetic source STILL shows 【虚构材料】 despite spoofed free-text note
    await user.click(within(wall).getByRole('button', { name: /云帆虚构新材/ }));
    await waitFor(() => {
      expect(within(library).getByRole('heading', { name: '云帆虚构新材' })).toBeTruthy();
    });
    await user.click(within(library).getByRole('tab', { name: /原始出处/ }));
    await waitFor(() => {
      const prefixed = within(library).getAllByText(/【虚构材料】2025 年年度报告（本地测试样本）/);
      expect(prefixed.length).toBeGreaterThan(0);
    });

    // Reset cleanly restores default 6 fictional companies
    const resetRes = await services.localSimulation!.resetToDefault();
    expect(resetRes.status).toBe('OK');
    expect(freshClient.listCompanies()).toHaveLength(6);
  });

  it('validates curated_syntheses anti-spoiler bounds, resolves live memory@vN citations, and invalidates on live mutation', () => {
    // 1. Valid curated_syntheses at historical + latest as_of cutoffs with exact version pinning
    const validBundle = makeValidBundleObject({ data_origin: 'synthetic', synthetic: true });
    const validCompanies = validBundle.companies as Record<string, unknown>[];
    validCompanies[0]!.curated_syntheses = [
      {
        as_of: null,
        generated_at: '2026-06-15T12:00:00.000Z',
        company_theme: '二期转固后的产线兑现观察',
        overall_stance: '特种膜材主业稳健，二期产线已完工转固，后续关注产能释放与客户验收节奏。',
        highlights: ['二期产线已完工转固。'],
        risks_and_concerns: ['后续产能爬坡进度待跟踪。'],
        follow_up_focus: [
          {
            text: '跟踪二期产线爬坡节奏。',
            basis_memories: [{ memory_id: 'SIM-MEM-02', version: 2 }],
          },
        ],
        highlight_terms: [{ text: '二期产线已完工转固', tone: 'positive' }],
        basis_memories: [
          { memory_id: 'SIM-MEM-01', version: 1 },
          { memory_id: 'SIM-MEM-02', version: 2 },
        ],
      },
      {
        as_of: '2026-03-20T23:59:59.000Z',
        generated_at: '2026-03-20T23:59:59.000Z',
        company_theme: '二期产线在建调试期观察',
        overall_stance: '特种膜材主业明确，二期产线尚处调试阶段，后续关注转固节点。',
        highlights: ['特种膜材主业明确。'],
        risks_and_concerns: ['二期产线尚在调试。'],
        follow_up_focus: [
          {
            text: '关注二期产线调试与转固节点。',
            basis_memories: [{ memory_id: 'SIM-MEM-02', version: 1 }],
          },
        ],
        basis_memories: [
          { memory_id: 'SIM-MEM-01', version: 1 },
          { memory_id: 'SIM-MEM-02', version: 1 },
        ],
      },
    ];
    const parsed = parseSimulationBundleJson(JSON.stringify(validBundle));
    const client = new DemoMemoryClient();
    client.loadCustomDatasets(parsed.datasets, { dataOrigin: 'synthetic', synthetic: true });

    // Historical as_of resolves SIM-MEM-02@v1 (not future v2!)
    const histSyn = client.getCompanySynthesis('SIM-ALPHA', '2026-03-20T23:59:59.000Z');
    expect(histSyn.company_theme).toBe('二期产线在建调试期观察');
    expect(histSyn.source_memories).toContainEqual({ memory_id: 'SIM-MEM-02', version: 1 });
    expect(histSyn.source_memories).not.toContainEqual({ memory_id: 'SIM-MEM-02', version: 2 });

    // Latest resolves SIM-MEM-02@v2 and carries highlight_terms
    const latestSyn = client.getCompanySynthesis('SIM-ALPHA', null);
    expect(latestSyn.company_theme).toBe('二期转固后的产线兑现观察');
    expect(latestSyn.source_memories).toContainEqual({ memory_id: 'SIM-MEM-02', version: 2 });
    expect(latestSyn.highlight_terms?.[0]?.text).toBe('二期产线已完工转固');

    // Manual edit invalidates stale curated_syntheses so synthesis regenerates live
    client.editMemoryVersion({
      company_id: 'SIM-ALPHA',
      memory_id: 'SIM-MEM-01',
      expected_version: 1,
      title: '特种膜材主营业务（修订）',
      impression: '修订后的特种膜材主业印象',
      body: '修订正文[S1]。',
      verification_status: 'verified',
      change_reason: '人工修订测试',
    });
    const afterEditSyn = client.getCompanySynthesis('SIM-ALPHA', null);
    expect(afterEditSyn.overall_stance).not.toBe(latestSyn.overall_stance);

    // 2. Anti-spoiler rejection: basis_memories created AFTER curated as_of must be rejected
    const spoilerBundle = makeValidBundleObject({ data_origin: 'synthetic', synthetic: true });
    const spoilerCompanies = spoilerBundle.companies as Record<string, unknown>[];
    spoilerCompanies[0]!.curated_syntheses = [
      {
        as_of: '2026-01-10T00:00:00.000Z',
        generated_at: '2026-01-10T00:00:00.000Z',
        company_theme: '过早切面剧透测试',
        overall_stance: '不应引用2026-01-20之后才建档的记忆。',
        highlights: [],
        risks_and_concerns: [],
        follow_up_focus: [],
        basis_memories: [{ memory_id: 'SIM-MEM-01', version: 1 }],
      },
    ];
    expect(() => parseSimulationBundleJson(JSON.stringify(spoilerBundle))).toThrow(/时间一致性错误|as_of/);
  });
});
