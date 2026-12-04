/**
 * Replaceable async WorkbenchServices factory.
 * Isolates DemoMemoryClient behind the formal async Query / Mutation / Agent service contracts
 * so a future HTTP / AgentRuntime adapter can replace demoWorkbenchServices at the composition root
 * without modifying App or UI component business logic.
 */

import { DemoMemoryClient, demoMemoryClient, WorkbenchDomainError } from './demo-memory-client.js';
import type {
  CompanyCardSummaryView,
  ResolvedAnchor,
  ServiceResult,
  SourceDocumentView,
  WorkbenchServices,
} from './memory-client.js';
import { parseSimulationBundleJson } from './simulation-loader.js';

function abortedResult<T>(): ServiceResult<T> {
  return {
    status: 'ERROR',
    error: { code: 'INTERNAL_ERROR', message: '请求已取消。', retryable: true },
  };
}

function wrapSync<T>(fn: () => T, signal?: AbortSignal): Promise<ServiceResult<T>> {
  if (signal?.aborted) return Promise.resolve(abortedResult<T>());
  try {
    return Promise.resolve({ status: 'OK', data: fn() });
  } catch (err) {
    if (err instanceof WorkbenchDomainError) {
      const status =
        err.code === 'INVALID_INPUT' ||
        err.code === 'FORBIDDEN' ||
        err.code === 'UNSUPPORTED_SUBJECT' ||
        err.code === 'NO_MATCH'
          ? err.code
          : 'ERROR';
      return Promise.resolve({ status, error: err.toWorkbenchError() });
    }
    return Promise.resolve({
      status: 'ERROR',
      error: {
        code: 'INTERNAL_ERROR',
        message: err instanceof Error ? err.message : '未知内部错误',
        retryable: false,
      },
    });
  }
}

/** Pure helper to resolve an anchor strictly within already as_of-filtered sources. */
export function resolveAnchorFromSources(
  sources: readonly SourceDocumentView[],
  anchor: string,
): ResolvedAnchor | undefined {
  for (const source of sources) {
    const segment = source.segments.find((item) => item.anchor === anchor);
    if (segment) return { source, segment };
  }
  return undefined;
}

export function createDemoWorkbenchServices(
  client: DemoMemoryClient = demoMemoryClient,
): WorkbenchServices {
  const buildCardSummaries = (): CompanyCardSummaryView[] =>
    client.listCompanies().map((company) => ({
      company,
      profile: client.getCompanyProfile(company.company_id, null),
      synthesis: client.getCompanySynthesis(company.company_id, null),
    }));

  return {
    mode: client.mode,
    localSimulation: {
      getStatus: () => client.getLocalSimulationStatus(),
      loadFromJsonText: (jsonText, sourceName) =>
        wrapSync(() => {
          const parsed = parseSimulationBundleJson(jsonText, sourceName);
          return client.loadCustomDatasets(parsed.datasets, {
            label: parsed.label,
            scope: parsed.scope,
            complianceNotice: parsed.complianceNotice,
            dataOrigin: parsed.dataOrigin,
            synthetic: parsed.synthetic,
          });
        }),
      resetToDefault: () =>
        wrapSync(() => {
          client.resetDemoState();
          return client.getLocalSimulationStatus();
        }),
    },
    getInitialSnapshot: () => ({
      companies: client.listCompanies(),
      companyCards: buildCardSummaries(),
      presetSessions: client.createPresetSessions(),
    }),
    query: {
      listCompanies: (signal) => wrapSync(() => client.listCompanies(), signal),
      listCompanyCardSummaries: (signal) => wrapSync(() => buildCardSummaries(), signal),
      getCompanyProfile: (companyId, asOf, signal) =>
        wrapSync(() => client.getCompanyProfile(companyId, asOf), signal),
      getCompanySynthesis: (companyId, asOf, queryText, signal) =>
        wrapSync(() => client.getCompanySynthesis(companyId, asOf, queryText), signal),
      searchMemories: (input, signal) => {
        if (signal?.aborted) {
          return Promise.resolve({
            company_id: input.company_id,
            query_text: input.query_text,
            as_of: input.as_of,
            status: 'ERROR',
            retrieval_status: 'ERROR',
            error: { code: 'INTERNAL_ERROR', message: '检索请求已取消。', retryable: true },
            hits: [],
            citations: [],
            diagnostics: ['检索请求已取消。'],
          });
        }
        return Promise.resolve(client.searchMemories(input));
      },
      listMemoryEvents: (companyId, asOf, signal) =>
        wrapSync(() => client.listMemoryEvents(companyId, asOf), signal),
      listSources: (companyId, asOf, signal) =>
        wrapSync(() => client.listSources(companyId, asOf), signal),
      getMemoryRecord: (companyId, memoryId, asOf, signal) => {
        if (signal?.aborted) return Promise.resolve(abortedResult());
        const rec = client.getMemoryRecord(companyId, memoryId, asOf);
        if (!rec) {
          return Promise.resolve({
            status: 'NO_MATCH',
            error: { code: 'NO_MATCH', message: `未找到记忆 ${memoryId}。`, retryable: false },
          });
        }
        return Promise.resolve({ status: 'OK', data: rec });
      },
      resolveAnchor: (companyId, anchor, asOf, signal) => {
        if (signal?.aborted) return Promise.resolve(abortedResult());
        const resolved = client.resolveAnchor(companyId, anchor, asOf);
        if (!resolved) {
          return Promise.resolve({
            status: 'NO_MATCH',
            error: {
              code: 'SOURCE_UNAVAILABLE',
              message: `当前时点下来源锚点 ${anchor} 不可用。`,
              retryable: false,
            },
          });
        }
        return Promise.resolve({ status: 'OK', data: resolved });
      },
      buildProfileMarkdown: (companyId, asOf, signal) =>
        wrapSync(() => client.buildProfileMarkdown(companyId, asOf), signal),
    },
    mutation: {
      editMemoryVersion: (input, signal) =>
        wrapSync(() => client.editMemoryVersion(input), signal),
      confirmMemoryVerification: (input, signal) =>
        wrapSync(() => client.confirmMemoryVerification(input), signal),
    },
    agent: {
      createPresetSessions: (signal) => wrapSync(() => client.createPresetSessions(), signal),
      runAgentTurn: (request, signal) =>
        wrapSync(() => {
          request.onStage?.('recalling');
          const result = client.runAgentTurn({
            text: request.text,
            sessionCompanyIds: request.sessionCompanyIds,
            asOf: request.asOf,
            attachment: request.attachment,
          });
          request.onStage?.('updating', result);
          request.onStage?.('done', result);
          return result;
        }, signal),
    },
  };
}

export const defaultWorkbenchServices: WorkbenchServices = createDemoWorkbenchServices(demoMemoryClient);
