import type { WorkbenchServices } from './memory-client.js';

export function composeSimulationChatServices(showcase: WorkbenchServices, localAgent: WorkbenchServices): WorkbenchServices {
  return {
    ...showcase,
    agent: {
      ...showcase.agent,
      runAgentTurn: localAgent.agent.runAgentTurn,
    },
  };
}
