import type {
  CompanyOverview,
  MemoryQueryService,
  ResearchQueryInput,
  ResearchQueryView,
  ServiceResult,
  WorkbenchError,
  WorkbenchResultStatus,
  SourceRefView,
  WorkbenchServices,
} from './memory-client.js';
import type { AgentTurnRequest, TurnExecutionResult } from './chat-types.js';

type HttpCompany = { company_id: string; company_name: string; aliases: string[] };
type HttpResearch = {
  company_id: string;
  status: ResearchQueryView['status'];
  retrieval_status?: WorkbenchResultStatus;
  answer?: string;
  answer_kind?: 'long_term_memory' | 'source_evidence';
  citations: Array<{
    citation_id: string;
    source_kind: 'long_term_memory' | 'source_evidence';
    memory_id?: string;
    version?: number;
    source_ref: { type: 'document_chunk'; document_id: string; chunk_id: string } | { type: 'context_message'; context_id: string; message_id: string };
    evidence: { ref: { type: string; [key: string]: string }; company_id: string; relative_path: string; text: string; page: number | null; section: string | null };
  }>;
  diagnostics: string[];
  error?: { code: string; message: string };
};

const errorResult = <T>(message: string): ServiceResult<T> => ({
  status: 'ERROR', error: { code: 'INTERNAL_ERROR', message, retryable: false },
});

const resultStatuses: WorkbenchResultStatus[] = ['OK', 'NO_MATCH', 'PARTIAL', 'ERROR', 'INVALID_INPUT', 'FORBIDDEN', 'UNSUPPORTED_SUBJECT'];

class WorkbenchHttpError extends Error {
  constructor(readonly statusCode: number, readonly payload: unknown) { super('Workbench HTTP request failed'); }
}

function serviceFailure<T>(error: unknown): ServiceResult<T> {
  if (error instanceof WorkbenchHttpError) {
    const payload = error.payload && typeof error.payload === 'object' ? error.payload as Record<string, unknown> : {};
    const apiError = payload.error && typeof payload.error === 'object' ? payload.error as Record<string, unknown> : {};
    const status = resultStatuses.includes(payload.status as WorkbenchResultStatus)
      ? payload.status as WorkbenchResultStatus
      : error.statusCode === 401 || error.statusCode === 403 ? 'FORBIDDEN' : error.statusCode === 400 || error.statusCode === 413 || error.statusCode === 415 ? 'INVALID_INPUT' : 'ERROR';
    const code = typeof apiError.code === 'string' ? apiError.code as WorkbenchError['code'] : status as WorkbenchError['code'];
    const message = typeof apiError.message === 'string' ? apiError.message : '本机工作台请求失败。';
    return { status, error: { code, message, retryable: status === 'ERROR' } };
  }
  return errorResult('本机工作台服务不可用。');
}

function mapSourceRef(ref: HttpResearch['citations'][number]['source_ref']): SourceRefView {
  return ref.type === 'document_chunk'
    ? { kind: 'document_chunk', document_id: ref.document_id, chunk_id: ref.chunk_id }
    : { kind: 'context_message', context_id: ref.context_id, message_id: ref.message_id };
}

function mapCitations(raw: HttpResearch, expectedCompanyId: string) {
  if (raw.company_id !== expectedCompanyId) throw new Error('Workbench response company identity mismatch');
  return raw.citations.map((item) => {
    if (item.evidence.company_id !== expectedCompanyId || JSON.stringify(item.evidence.ref) !== JSON.stringify(item.source_ref)) {
      throw new Error('Workbench response citation source identity mismatch');
    }
    if (item.source_kind === 'long_term_memory' ? !item.memory_id || !item.version : item.memory_id !== undefined || item.version !== undefined) {
      throw new Error('Workbench response citation Memory identity mismatch');
    }
    return {
      citation_id: item.citation_id,
      source_kind: item.source_kind,
      ...(item.memory_id ? { memory_id: item.memory_id } : {}),
      ...(item.version ? { version: item.version } : {}),
      source_ref: mapSourceRef(item.source_ref),
      anchor: item.citation_id,
      source_id: JSON.stringify(item.source_ref),
      source_title: item.evidence.relative_path,
      segment_title: item.evidence.section ?? item.evidence.relative_path,
      excerpt: item.evidence.text,
    };
  });
}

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
    let value: T;
    try { value = await response.json() as T; }
    catch { throw new Error('本机工作台响应格式无效。'); }
    if (!response.ok) throw new WorkbenchHttpError(response.status, value);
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
      } catch (error) { return serviceFailure<CompanyOverview[]>(error); }
    },
    listCompanyCardSummaries: () => unsupported(),
    getCompanyProfile: () => unsupported(),
    getCompanySynthesis: () => unsupported(),
    searchMemories: async (input: ResearchQueryInput, signal): Promise<ResearchQueryView> => {
      const base = { company_id: input.company_id, query_text: input.query_text, as_of: input.as_of, retrieval_status: null, hits: [], citations: [], diagnostics: [] };
      try {
        const raw = await post<HttpResearch>(`/api/companies/${encodeURIComponent(input.company_id)}/search`, {
          text: input.query_text, as_of: input.as_of, read_scope: input.as_of ? 'history' : 'focused', explicit_conditions: explicitConditions(input),
        }, signal);
        const citations = mapCitations(raw, input.company_id);
        return { ...base, status: raw.status, retrieval_status: raw.retrieval_status ?? null, ...(raw.answer ? { answer: raw.answer, ...(raw.answer_kind ? { answer_kind: raw.answer_kind } : {}) } : {}), citations, diagnostics: raw.diagnostics, ...(raw.error ? { error: { code: raw.error.code as WorkbenchError['code'], message: raw.error.message, retryable: raw.status === 'ERROR' } } : {}) };
      } catch (error) {
        const failure = serviceFailure(error);
        return { ...base, status: failure.status, error: failure.error };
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
    attachmentsSupported: false,
    readOnlyResearch: true,
    query,
    mutation: {
      editMemoryVersion: () => unsupported(),
      confirmMemoryVerification: () => unsupported(),
    },
    agent: {
      createPresetSessions: async () => ({ status: 'OK', data: [] }),
      runAgentTurn: async (turn: AgentTurnRequest, signal): Promise<ServiceResult<TurnExecutionResult>> => {
        if (turn.attachment) return errorResult('本机 Agent 暂不支持附件输入。');
        if (turn.sessionCompanyIds.length > 1) return { status: 'INVALID_INPUT', error: { code: 'INVALID_INPUT', message: '本机联调目前每轮只支持一家企业，请分开提问。', retryable: false } };
        const timestamp = new Date().toISOString();
        turn.onStage?.('recalling');
        try {
          const response = await post<{ results: HttpResearch[] }>('/api/agent/turn', {
            company_ids: turn.sessionCompanyIds, text: turn.text, as_of: turn.asOf, read_scope: turn.asOf ? 'history' : 'focused',
          }, signal);
          if (response.results.length !== 1) throw new Error('Workbench response must contain exactly one company result');
          const result = response.results[0]!;
          if (turn.sessionCompanyIds[0] && result.company_id !== turn.sessionCompanyIds[0]) throw new Error('Workbench response company identity mismatch');
          const rejected = ['FORBIDDEN', 'INVALID_INPUT', 'UNSUPPORTED_SUBJECT', 'ERROR'].includes(result.status);
          if (rejected) {
            turn.onStage?.('error');
            return {
              status: result.status,
              error: {
                code: result.error?.code as WorkbenchError['code'] ?? result.status as WorkbenchError['code'],
                message: result.error?.message ?? '本机 Agent 请求未获准。',
                retryable: result.status === 'ERROR',
              },
            };
          }
          const citations = mapCitations(result, result.company_id).map((item) => ({ ...item, company_id: result.company_id }));
          const answer = result.answer ?? (result.status === 'NO_MATCH' ? '没有找到匹配的长期记忆或来源资料。' : result.error?.message ?? '当前没有可用回答。');
          const execution: TurnExecutionResult = {
            user_message: { id: `user_${Date.now()}`, role: 'user', timestamp, text: turn.text },
            assistant_message: { id: `assistant_${Date.now()}`, role: 'assistant', timestamp: new Date().toISOString(), text: answer, citations, ...(result.answer_kind ? { answer_kind: result.answer_kind } : {}), result_status: result.status, retrieval_status: result.retrieval_status ?? null, diagnostics: result.diagnostics, ...(result.error ? { error: { code: result.error.code as WorkbenchError['code'], message: result.error.message, retryable: result.status === 'ERROR' } } : {}), ...(result.status === 'PARTIAL' ? { partial_warnings: result.diagnostics } : {}) },
            detected_company_ids: [result.company_id],
            focus_company_id: result.company_id,
            suggested_panel_tab: 'profile',
            highlighted_memory_ids: [...new Set(citations.flatMap((citation) => citation.memory_id ? [citation.memory_id] : []))],
          };
          turn.onStage?.('done', execution);
          return { status: result.status, data: execution, ...(result.error ? { error: { code: result.error.code as WorkbenchError['code'], message: result.error.message, retryable: result.status === 'ERROR' } } : {}) };
        } catch (error) {
          turn.onStage?.('error');
          return serviceFailure<TurnExecutionResult>(error);
        }
      },
    },
  };
}
