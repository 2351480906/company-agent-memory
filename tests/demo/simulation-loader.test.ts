// @vitest-environment jsdom
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import App, { TURN_ANIMATION_CONFIG } from '../../web/src/App.js';
import { DemoMemoryClient } from '../../web/src/services/demo-memory-client.js';
import { createDemoWorkbenchServices } from '../../web/src/services/workbench-services.js';
import {
  isFictionalSourceNote,
  parseSimulationBundleJson,
} from '../../web/src/services/simulation-loader.js';

TURN_ANIMATION_CONFIG.recallDelayMs = 0;
TURN_ANIMATION_CONFIG.updateDelayMs = 0;

function makeFictionalSimulationBundleJson(): string {
  const bundle = {
    schema_version: '1.3.0',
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
          board_tag: '本地仿真',
          summary: '纯虚构测试企业 A，用于验证本地 JSON 运行时加载。',
          latest_cutoff_label: '2026-06-30',
          report_periods: ['2025', '2026Q1'],
          as_of_presets: [
            { value: null, label: '当前最新（2026-06-30）', description: '最新状态' },
            { value: '2026-01-31T23:59:59.000Z', label: '2026-01-31（初建底座）', description: '历史节点' },
          ],
        },
        sources: [
          {
            id: 'SIM-DOC-1',
            company_id: 'SIM-ALPHA',
            source_kind: 'document',
            document_type: 'annual_report',
            kind_label: '年度报告',
            title: '2025 年年度报告（本地测试样本）',
            published_at: '2026-01-20T00:00:00.000Z',
            available_at: '2026-01-20T00:00:00.000Z',
            report_period: '2025',
            synthetic_note: '本地真实解析文档：mock/path/alpha_2025.md',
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
          },
        ],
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
              memory_type: 'fact',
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
              memory_type: 'tracking_item',
              topic_key: 'capacity_or_project_progress',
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
              memory_type: 'tracking_item',
              topic_key: 'capacity_or_project_progress',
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
            topic_key: 'capacity_or_project_progress',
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
          board_tag: '本地仿真',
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
  return JSON.stringify(bundle);
}

describe('Local-only simulation JSON loader', () => {
  afterEach(() => {
    cleanup();
  });

  it('normalizes missing quick_questions/profile_quick_asks, enforces newest-first versions, and rejects invalid JSON', () => {
    const parsed = parseSimulationBundleJson(makeFictionalSimulationBundleJson(), 'test-sim.json');
    expect(parsed.datasets).toHaveLength(2);
    expect(parsed.label).toBe('test-sim.json');
    expect(parsed.datasets[0]!.quick_questions.length).toBeGreaterThan(0);
    expect(parsed.datasets[0]!.profile_quick_asks.length).toBeGreaterThan(0);
    // Version ordering normalized newest-first
    expect(parsed.datasets[0]!.memory_histories['SIM-MEM-02']!.map((v) => v.version)).toEqual([2, 1]);

    expect(() => parseSimulationBundleJson('{invalid')).toThrow(/JSON 解析失败/);
    expect(() => parseSimulationBundleJson(JSON.stringify({ companies: [] }))).toThrow(/companies/);
    expect(() =>
      parseSimulationBundleJson(
        JSON.stringify({
          companies: [parsed.datasets[0], parsed.datasets[0]],
        }),
      ),
    ).toThrow(/重复企业 ID/);
  });

  it('distinguishes real local parsed document notes from fictional synthetic notes', () => {
    expect(isFictionalSourceNote('')).toBe(false);
    expect(isFictionalSourceNote(null)).toBe(false);
    expect(isFictionalSourceNote('虚构演示资料，不代表真实企业')).toBe(true);
    expect(isFictionalSourceNote('该来源为合成会话内容，不代表真实研究记录。')).toBe(true);
    expect(isFictionalSourceNote('本地真实解析文档：dataset_files/C001/combined.md')).toBe(false);
  });

  it('loads custom datasets into DemoMemoryClient without leaking hardcoded fictional IDs and resets cleanly', () => {
    const client = new DemoMemoryClient();
    const parsed = parseSimulationBundleJson(makeFictionalSimulationBundleJson(), 'fictional-sim.json');

    const status = client.loadCustomDatasets(parsed.datasets, {
      label: parsed.label,
      scope: parsed.scope,
      complianceNotice: parsed.complianceNotice,
    });
    expect(status.active).toBe(true);
    expect(status.companyCount).toBe(2);
    expect(client.listCompanies().map((c) => c.company_id)).toEqual(['SIM-ALPHA', 'SIM-BETA']);

    // Historical as_of slicing works after newest-first normalization
    const latestRec = client.getMemoryRecord('SIM-ALPHA', 'SIM-MEM-02', null);
    const janRec = client.getMemoryRecord('SIM-ALPHA', 'SIM-MEM-02', '2026-01-31T23:59:59.000Z');
    expect(latestRec?.current.version).toBe(2);
    expect(latestRec?.current.tracking_status).toBe('completed');
    expect(janRec?.current.version).toBe(1);
    expect(janRec?.current.tracking_status).toBe('in_progress');

    // Fictional aliases should NOT resolve to nonexistent COMP-XUYANG when custom bundle is active
    expect(client.detectCompaniesFromText('旭阳特种树脂厂')).toEqual([]);
    expect(client.detectCompaniesFromText('云帆新材 899001 营收情况')).toEqual(['SIM-ALPHA']);

    // Synthesis and preset sessions work strictly against loaded companies
    const presetSessions = client.createPresetSessions();
    expect(presetSessions).toHaveLength(1);
    expect(presetSessions[0]!.mentioned_company_ids).toEqual(['SIM-ALPHA', 'SIM-BETA']);

    const turn = client.runAgentTurn({
      text: '请生成综合观察',
      sessionCompanyIds: [],
      asOf: null,
    });
    expect(turn.focus_company_id).toBe('SIM-ALPHA');
    expect(turn.assistant_message.answer_kind).toBe('company_synthesis');

    // Reset restores the 6 default fictional companies
    client.resetDemoState();
    expect(client.getLocalSimulationStatus().active).toBe(false);
    expect(client.listCompanies()).toHaveLength(6);
  });

  it('renders loaded external bundle cleanly in Library UI without simulation banners or fictional source prefixes', async () => {
    const user = userEvent.setup();
    const freshClient = new DemoMemoryClient();
    const services = createDemoWorkbenchServices(freshClient);
    const loadRes = await services.localSimulation!.loadFromJsonText(
      makeFictionalSimulationBundleJson(),
      'local-bundle.json',
    );
    expect(loadRes.status).toBe('OK');

    render(createElement(App, { services }));

    // Enter Enterprise Memory Library — clean product UI with zero simulation banners or buttons
    await user.click(screen.getByRole('button', { name: /企业记忆库/ }));
    const library = screen.getByLabelText('企业记忆库工作台');
    expect(within(library).queryByText(/本地仿真/)).toBeNull();
    expect(within(library).queryByRole('button', { name: /导入本地仿真/ })).toBeNull();

    const wall = within(library).getByLabelText('企业卡片墙');
    expect(within(wall).getAllByRole('button')).toHaveLength(2);

    // Drill into SIM-ALPHA and confirm real-style synthetic_note is NOT prefixed with 【虚构材料】
    await user.click(within(wall).getByRole('button', { name: /云帆虚构新材/ }));
    await waitFor(() => {
      expect(within(library).getByRole('heading', { name: '云帆虚构新材' })).toBeTruthy();
    });
    await user.click(within(library).getByRole('tab', { name: /原始出处/ }));
    await waitFor(() => {
      const titles = within(library).getAllByText(/2025 年年度报告（本地测试样本）/);
      expect(titles.length).toBeGreaterThan(0);
      expect(within(library).queryByText(/【虚构材料】2025 年年度报告（本地测试样本）/)).toBeNull();
    });

    // Service reset cleanly restores default 6 fictional companies
    const resetRes = await services.localSimulation!.resetToDefault();
    expect(resetRes.status).toBe('OK');
    expect(freshClient.listCompanies()).toHaveLength(6);
  });
});
