import type {
  CompanyOverview,
  MemoryQueryService,
  ResearchQueryInput,
  ResearchQueryView,
  ServiceResult,
  WorkbenchError,
  WorkbenchServices,
} from './memory-client.js';
import type { AgentTurnRequest, TurnExecutionResult } from './chat-types.js';

type HttpCompany = { company_id: string; company_name: string; aliases: string[] };
type HttpResearch = {
  company_id: string;
  status: ResearchQueryView['status'];
  answer?: string;
  answer_kind?: 'long_term_memory' | 'source_evidence';
  citations: Array<{
    citation_id: string;
    source_kind: 'long_term_memory' | 'source_evidence';
    memory_id?: string;
    version?: number;
    source_ref: { type: string; [key: string]: string };
    evidence: { relative_path: string; text: string; page: number | null; section: string | null };
  }>;
  diagnostics: string[];
  error?: { code: string; message: string };
};

const errorResult = <T>(message: string): ServiceResult<T> => ({
  status: 'ERROR', error: { code: 'INTERNAL_ERROR', message, retryable: false },
});

export function createHttpWorkbenchServices(options: { fetch?: typeof fetch } = {}): WorkbenchServices {
  const fetcher = options.fetch ?? fetch;
  let sessionToken: string | undefined;
  const request = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
    if (!sessionToken) {
      const session = await fetcher('/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      if (!session.ok) throw new Error('无法建立本机工作台会话');
      const value = await session.json() as { token?: unknown };
      if (typeof value.token !== 'string' || !value.token) throw new Error('本机工作台会话响应无效');
      sessionToken = value.token;
    }
    const response = await fetcher(path, {
      ...init,
      headers: { ...(init.headers ?? {}), Authorization: `Bearer ${sessionToken}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    });
    const value = await response.json() as T;
    if (!response.ok) throw new Error(`本机工作台请求失败 (${response.status})`);
    return value;
  };
  const get = <T>(path: string, signal?: AbortSignal) => request<T>(path, { method: 'GET', ...(signal ? { signal } : {}) });
  const post = <T>(path: string, body: unknown, signal?: AbortSignal) => request<T>(path, { method: 'POST', body: JSON.stringify(body), ...(signal ? { signal } : {}) });
  const unsupported = <T>(): Promise<ServiceResult<T>> => Promise.resolve(errorResult('此工作台操作尚未接入可信后端能力。'));
  const explicitConditions = (input: ResearchQueryInput) => ({
    ...(input.category !== 'all' ? { memory_categories: [input.category] } : {}),
    ...(input.topic_key !== 'all' ? { topic_keys: [input.topic_key] } : {}),
    ...(input.verified_only ? { verification_status: ['verified'] } : input.verification_status !== 'all' ? { verification_status: [input.verification_status] } : {}),
    ...(input.lifecycle_status !== 'all' ? { lifecycle_status: [input.lifecycle_status] } : {}),
    ...(input.tracking_status !== 'all' ? { tracking_status: [input.tracking_status] } : {}),
    ...(input.risk_status !== 'all' ? { risk_status: [input.risk_status] } : {}),
    ...(input.report_period !== 'all' ? { report_periods: [input.report_period] } : {}),
  });

  const query: MemoryQueryService = {
    listCompanies: async (signal) => {
      try {
        const companies = await get<HttpCompany[]>('/api/companies', signal);
        return { status: 'OK', data: companies.map((item): CompanyOverview => ({
          company_id: item.company_id, code: item.company_id, name: item.company_name, short_name: item.company_name,
          sector: '', board_tag: '北交所', summary: '', latest_cutoff_label: '', report_periods: [], as_of_presets: [],
        })) };
      } catch { return errorResult('无法读取本机企业目录。'); }
    },
    listCompanyCardSummaries: () => unsupported(),
    getCompanyProfile: () => unsupported(),
    getCompanySynthesis: () => unsupported(),
    searchMemories: async (input: ResearchQueryInput, signal): Promise<ResearchQueryView> => {
      const base = { company_id: input.company_id, query_text: input.query_text, as_of: input.as_of, retrieval_status: 'ERROR' as const, hits: [], citations: [], diagnostics: [] };
      try {
        const raw = await post<HttpResearch>(`/api/companies/${encodeURIComponent(input.company_id)}/search`, {
          text: input.query_text, as_of: input.as_of, read_scope: input.as_of ? 'history' : 'focused', explicit_conditions: explicitConditions(input),
        }, signal);
        const citations = raw.citations.map((item) => ({
          citation_id: item.citation_id,
          source_kind: item.source_kind,
          ...(item.memory_id ? { memory_id: item.memory_id } : {}),
          ...(item.version ? { version: item.version } : {}),
          anchor: item.citation_id,
          source_id: JSON.stringify(item.source_ref),
          source_title: item.evidence.relative_path,
          segment_title: item.evidence.section ?? item.evidence.relative_path,
          excerpt: item.evidence.text,
        }));
        return { ...base, status: raw.status, retrieval_status: raw.status, ...(raw.answer ? { answer: raw.answer, answer_kind: raw.answer_kind ?? 'long_term_memory' } : {}), citations, diagnostics: raw.diagnostics, ...(raw.error ? { error: { code: raw.error.code as WorkbenchError['code'], message: raw.error.message, retryable: false } } : {}) };
      } catch {
        return { ...base, status: 'ERROR', error: { code: 'INTERNAL_ERROR', message: '本机检索服务不可用。', retryable: true } };
      }
    },
    listMemoryEvents: () => unsupported(),
    listSources: () => unsupported(),
    getMemoryRecord: () => unsupported(),
    resolveAnchor: () => unsupported(),
    buildProfileMarkdown: () => unsupported(),
  };

  return {
    mode: 'production',
    librarySupported: false,
    query,
    mutation: {
      editMemoryVersion: () => unsupported(),
      confirmMemoryVerification: () => unsupported(),
    },
    agent: {
      createPresetSessions: async () => ({ status: 'OK', data: [] }),
      runAgentTurn: async (turn: AgentTurnRequest, signal): Promise<ServiceResult<TurnExecutionResult>> => {
        if (turn.attachment) return errorResult('本机 Agent 暂不支持附件输入。');
        const timestamp = new Date().toISOString();
        turn.onStage?.('recalling');
        try {
          const response = await post<{ results: HttpResearch[] }>('/api/agent/turn', {
            company_ids: turn.sessionCompanyIds, text: turn.text, as_of: turn.asOf, read_scope: turn.asOf ? 'history' : 'focused',
          }, signal);
          const rejected = response.results.find((result) => ['FORBIDDEN', 'INVALID_INPUT', 'UNSUPPORTED_SUBJECT', 'ERROR'].includes(result.status));
          if (rejected) {
            turn.onStage?.('error');
            return {
              status: rejected.status,
              error: {
                code: rejected.error?.code as WorkbenchError['code'] ?? rejected.status as WorkbenchError['code'],
                message: rejected.error?.message ?? '本机 Agent 请求未获准。',
                retryable: rejected.status === 'ERROR',
              },
            };
          }
          const citations = response.results.flatMap((result) => result.citations.map((item) => ({
            citation_id: item.citation_id, source_kind: item.source_kind,
            ...(item.memory_id ? { memory_id: item.memory_id } : {}), ...(item.version ? { version: item.version } : {}),
            anchor: item.citation_id, source_id: JSON.stringify(item.source_ref), source_title: item.evidence.relative_path,
            segment_title: item.evidence.section ?? item.evidence.relative_path, excerpt: item.evidence.text, company_id: result.company_id,
          })));
          const answer = response.results.map((result) => result.answer ?? result.error?.message ?? '当前没有可用回答。').join('\n\n');
          const execution: TurnExecutionResult = {
            user_message: { id: `user_${Date.now()}`, role: 'user', timestamp, text: turn.text },
            assistant_message: { id: `assistant_${Date.now()}`, role: 'assistant', timestamp: new Date().toISOString(), text: answer, citations, diagnostics: response.results.flatMap((result) => result.diagnostics) },
            detected_company_ids: response.results.map((result) => result.company_id),
            focus_company_id: response.results[0]?.company_id ?? null,
            suggested_panel_tab: 'profile',
            highlighted_memory_ids: [...new Set(citations.flatMap((citation) => citation.memory_id ? [citation.memory_id] : []))],
          };
          turn.onStage?.('done', execution);
          return { status: 'OK', data: execution };
        } catch {
          turn.onStage?.('error');
          return errorResult('本机 Agent 服务不可用。');
        }
      },
    },
  };
}
