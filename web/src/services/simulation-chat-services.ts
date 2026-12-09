import type { WorkbenchServices } from './memory-client.js';

const STRICT_HOST_GATE_MESSAGE =
  '未检测到本机 Agent 推理与向量模型宿主：在线研审对话须同时配置可信宿主（COMPANY_AGENT_HOST_CONFIG）、DEEPSEEK_API_KEY 与 Qwen/DashScope 向量服务并启动本地 Agent 服务（不支持无模型降级）。';

export function composeSimulationChatServices(
  showcase: WorkbenchServices,
  localAgent: WorkbenchServices,
): WorkbenchServices {
  return {
    ...showcase,
    agent: {
      ...showcase.agent,
      runAgentTurn: async (request, signal) => {
        const result = await localAgent.agent.runAgentTurn(request, signal);
        if (
          result.status === 'ERROR' &&
          result.error &&
          (result.error.message.includes('无法建立本机工作台会话') ||
            result.error.message.includes('Failed to fetch') ||
            result.error.message.includes('NetworkError'))
        ) {
          return {
            status: 'ERROR',
            error: {
              code: 'MODEL_UNAVAILABLE',
              message: STRICT_HOST_GATE_MESSAGE,
              retryable: true,
            },
          };
        }
        return result;
      },
    },
  };
}
