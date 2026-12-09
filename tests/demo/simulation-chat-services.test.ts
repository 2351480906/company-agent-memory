import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { composeSimulationChatServices } from '../../web/src/services/simulation-chat-services.js';
import { parseSimulationBundleJson } from '../../web/src/services/simulation-loader.js';
import type { WorkbenchServices } from '../../web/src/services/memory-client.js';

describe('simulation chat service composition', () => {
  it('keeps showcase data services while routing turns strictly to the local Agent without fallback', async () => {
    const demoTurn = vi.fn();
    const httpTurn = vi.fn().mockResolvedValue({
      status: 'OK',
      data: {
        user_message: { id: 'u1', role: 'user', timestamp: '2026-12-01T00:00:00.000Z', text: '测试' },
        assistant_message: { id: 'a1', role: 'assistant', timestamp: '2026-12-01T00:00:01.000Z', text: '回答' },
        detected_company_ids: ['C001'],
        focus_company_id: 'C001',
        suggested_panel_tab: 'profile',
        highlighted_memory_ids: [],
      },
    });
    const demo = {
      mode: 'demo',
      query: { id: 'demo-query' },
      mutation: { id: 'demo-mutation' },
      agent: { createPresetSessions: vi.fn(), runAgentTurn: demoTurn },
      localSimulation: { id: 'demo-simulation' },
      getInitialSnapshot: vi.fn(),
    } as unknown as WorkbenchServices;
    const remote = { agent: { runAgentTurn: httpTurn } } as unknown as WorkbenchServices;

    const combined = composeSimulationChatServices(demo, remote);

    expect(combined.query).toBe(demo.query);
    expect(combined.mutation).toBe(demo.mutation);
    expect(combined.localSimulation).toBe(demo.localSimulation);
    expect(combined.getInitialSnapshot).toBe(demo.getInitialSnapshot);
    expect(combined.agent.createPresetSessions).toBe(demo.agent.createPresetSessions);

    const res = await combined.agent.runAgentTurn({
      text: '测试',
      sessionCompanyIds: ['C001'],
      asOf: null,
      conversationHistory: [{ role: 'user', text: '前序问题' }],
    });
    expect(res.status).toBe('OK');
    expect(httpTurn).toHaveBeenCalledTimes(1);
    expect(demoTurn).not.toHaveBeenCalled();
  });

  it('surfaces explicit strict model and host configuration notice when local Agent host is offline', async () => {
    const demoTurn = vi.fn();
    const httpTurn = vi.fn().mockResolvedValue({
      status: 'ERROR',
      error: { code: 'SOURCE_UNAVAILABLE', message: '无法建立本机工作台会话', retryable: true },
    });
    const demo = {
      mode: 'demo',
      query: {},
      mutation: {},
      agent: { createPresetSessions: vi.fn(), runAgentTurn: demoTurn },
    } as unknown as WorkbenchServices;
    const remote = { agent: { runAgentTurn: httpTurn } } as unknown as WorkbenchServices;

    const combined = composeSimulationChatServices(demo, remote);
    const res = await combined.agent.runAgentTurn({
      text: '广道数字近期营收怎么样',
      sessionCompanyIds: ['C002'],
      asOf: null,
    });

    expect(res.status).toBe('ERROR');
    expect(res.error?.code).toBe('MODEL_UNAVAILABLE');
    expect(res.error?.message).toContain('DEEPSEEK_API_KEY');
    expect(res.error?.message).toContain('不支持无模型降级');
    expect(demoTurn).not.toHaveBeenCalled();
  });

  it('validates the built-in 4-company showcase bundle against V1.3 1.3.0 ViewModel rules', () => {
    const bundlePath = path.resolve(
      import.meta.dirname,
      '..',
      '..',
      'showcase-data',
      'enterprise-viewmodel.json',
    );
    const rawText = fs.readFileSync(bundlePath, 'utf-8');
    const parsed = parseSimulationBundleJson(rawText, 'enterprise-viewmodel.json');
    expect(parsed.datasets.map((d) => d.company.company_id)).toEqual([
      'C001',
      'C002',
      'C003',
      'C004',
    ]);
  });
});
