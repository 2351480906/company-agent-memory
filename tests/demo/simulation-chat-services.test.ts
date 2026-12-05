import { describe, expect, it, vi } from 'vitest';
import { composeSimulationChatServices } from '../../web/src/services/simulation-chat-services.js';
import type { WorkbenchServices } from '../../web/src/services/memory-client.js';

describe('simulation chat service composition', () => {
  it('keeps showcase data services and preset sessions while routing turns to the local Agent', () => {
    const demoTurn = vi.fn();
    const httpTurn = vi.fn();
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
    expect(combined.agent.runAgentTurn).toBe(httpTurn);
  });
});
