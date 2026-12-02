import { Fragment, useEffect, useRef, useState } from 'react';
import type { ChatSessionView } from '../services/chat-types.js';
import type { CompanyOverview, MemoryRecordView } from '../services/memory-client.js';
import { EVENT_ACTION_LABELS, isActiveRisk, TOPIC_MAP } from '../services/taxonomy.js';
import {
  AttachIcon,
  BseEmblemIcon,
  ChevronRightIcon,
  CloseIcon,
  MenuIcon,
  PanelRightIcon,
  SendIcon,
  SparkleIcon,
} from './Icons.js';

const HOME_SUGGESTIONS: readonly { label: string; prompt: string }[] = [
  {
    label: '对比旭阳新材与清禾毛利率与风险',
    prompt: '对比旭阳新材和清禾精密材料的毛利率与风险',
  },
  {
    label: '追问旭阳并购传闻状态',
    prompt: '旭阳新材之前传闻要收购华南特种树脂厂，现在是什么状态？',
  },
  {
    label: '补充旭阳 2026Q1 调研记录',
    prompt: '补充调研记录：旭阳新材 2026Q1 新增两家华东新能源主机厂复合结构件定点',
  },
];

function renderInlineStatusTags(line: string) {
  const parts = line.split(/(\[(?:已失效|争议|风险|待复核|已闭环·未证实)\])/g);
  return parts.map((part, idx) => {
    if (part === '[已失效]') {
      return (
        <span key={idx} className="inline-msg-tag tone-invalidated">
          {part}
        </span>
      );
    }
    if (part === '[争议]') {
      return (
        <span key={idx} className="inline-msg-tag tone-disputed">
          {part}
        </span>
      );
    }
    if (part === '[风险]') {
      return (
        <span key={idx} className="inline-msg-tag tone-risk">
          {part}
        </span>
      );
    }
    if (part === '[待复核]') {
      return (
        <span key={idx} className="inline-msg-tag tone-pending">
          {part}
        </span>
      );
    }
    if (part === '[已闭环·未证实]') {
      return (
        <span key={idx} className="inline-msg-tag tone-unverified">
          {part}
        </span>
      );
    }
    return <Fragment key={idx}>{part}</Fragment>;
  });
}

function renderFormattedAssistantText(text: string) {
  const lines = text.split('\n');
  return lines.map((line, i) => {
    const trimmed = line.trim();
    if (!trimmed) {
      return <div key={i} className="msg-spacer" />;
    }
    if (/^【.+】$/.test(trimmed)) {
      return (
        <div key={i} className="msg-company-heading">
          {trimmed}
        </div>
      );
    }
    if (trimmed.startsWith('注：') || trimmed.startsWith('核验提示：')) {
      return (
        <div key={i} className="msg-footnote">
          {trimmed}
        </div>
      );
    }
    return (
      <div key={i} className="msg-line">
        {renderInlineStatusTags(line)}
      </div>
    );
  });
}

export function ChatWorkspace({
  session,
  companies,
  panelOpen,
  isGenerating = false,
  pdfUploading,
  attachmentsSupported = true,
  readOnlyResearch = false,
  notice,
  onClearNotice,
  onOpenMobileNav,
  onTogglePanel,
  onSendMessage,
  onUploadFileFromChat,
  onCancelPdfUpload,
  onOpenMemoryRecord,
  onOpenMemoryVersion,
  onFocusCaptureEvent,
}: {
  session: ChatSessionView;
  companies: CompanyOverview[];
  panelOpen: boolean;
  isGenerating?: boolean;
  pdfUploading: boolean;
  attachmentsSupported?: boolean;
  readOnlyResearch?: boolean;
  notice: string;
  onClearNotice: () => void;
  onOpenMobileNav: () => void;
  onTogglePanel: () => void;
  onSendMessage: (text: string) => void;
  onUploadFileFromChat: (file: File) => Promise<void>;
  onCancelPdfUpload: () => void;
  onOpenMemoryRecord: (record: MemoryRecordView) => void;
  onOpenMemoryVersion: (companyId: string, memoryId: string, version: number) => void;
  onFocusCaptureEvent: (companyId: string, eventId: string) => void;
}) {
  const [draft, setDraft] = useState('');
  const chatFileRef = useRef<HTMLInputElement>(null);
  const threadEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView?.({ behavior: 'smooth' });
  }, [session.messages.length, session.id]);

  const submitDraft = () => {
    const trimmed = draft.trim();
    if (!trimmed || isGenerating) return;
    onSendMessage(trimmed);
    setDraft('');
  };

  const companyShortOf = (cid: string) => companies.find((c) => c.company_id === cid)?.short_name ?? cid;
  const boundCompanyId = session.mentioned_company_ids.length === 1 ? session.mentioned_company_ids[0] : null;

  const renderInputBox = () => (
    <div className="chat-input-shell">
      <textarea
        className="chat-textarea"
        aria-label="向企业研审 Agent 提问或输入新调研信息"
        placeholder={readOnlyResearch
          ? boundCompanyId ? '继续提问；跨企业查询请新建对话并写明企业名称…' : '首次提问请写出企业目录中的一个企业名称…'
          : '输入企业问题，或直接补充调研信息（自动沉淀记忆）…'}
        rows={2}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            submitDraft();
          }
        }}
      />
      <div className="chat-input-bar">
        {attachmentsSupported && <div className="chat-input-tools">
          <button
            type="button"
            className="attach-btn"
            disabled={pdfUploading}
            onClick={() => chatFileRef.current?.click()}
          >
            <AttachIcon size={14} />
            <span>{pdfUploading ? '解析中…' : '上传文档'}</span>
          </button>
          {pdfUploading && (
            <button type="button" className="link-button" onClick={onCancelPdfUpload}>
              取消上传
            </button>
          )}
          <input
            ref={chatFileRef}
            className="visually-hidden"
            type="file"
            accept=".pdf,.txt,.md"
            disabled={pdfUploading}
            aria-label="在对话中上传 PDF 或本地文本"
            onChange={async (event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (!file) return;
              await onUploadFileFromChat(file);
            }}
          />
        </div>}

        <button
          type="button"
          className="send-btn"
          aria-label="发送消息"
          disabled={!draft.trim() || isGenerating}
          onClick={submitDraft}
        >
          <SendIcon size={15} />
        </button>
      </div>
    </div>
  );

  const isEmpty = session.messages.length === 0 && !isGenerating;

  return (
    <main className="chat-main">
      <header className="chat-topbar">
        <div className="chat-topbar-left">
          <button
            type="button"
            className="mobile-menu-btn"
            aria-label="打开导航菜…3453 tokens truncated…Schema = z.enum(resultStatuses);
const answerKindSchema = z.enum(['long_term_memory', 'source_evidence']);
const companySchema = z.object({ company_id: idSchema, company_name: z.string().trim().min(1), aliases: z.array(z.string()) }).strict();
const companyDirectorySchema = z.array(companySchema).superRefine((companies, context) => {
  if (new Set(companies.map((company) => company.company_id)).size !== companies.length) context.addIssue({ code: 'custom', message: 'Duplicate company IDs' });
});
const httpCitationSchema = z.discriminatedUnion('source_kind', [
  z.object({
    citation_id: z.string().regex(/^C[1-9][0-9]*$/), source_kind: z.literal('long_term_memory'), memory_id: idSchema,
    version: z.number().int().positive(), source_ref: sourceRefSchema, evidence: sourceEvidenceSchema,
  }).strict(),
  z.object({
    citation_id: z.string().regex(/^C[1-9][0-9]*$/), source_kind: z.literal('source_evidence'),
    source_ref: sourceRefSchema, evidence: sourceEvidenceSchema,
  }).strict(),
]);
const researchErrorSchema = z.object({ code: errorCodeSchema, message: z.string().min(1) }).strict();
const httpResearchSchema = z.object({
  request_id: idSchema,
  company_id: idSchema,
  status: workbenchStatusSchema,
  retrieval_status: workbenchStatusSchema.optional(),
  answer_kind: answerKindSchema.optional(),
  answer: z.string().trim().min(1).optional(),
  citations: z.array(httpCitationSchema),
  diagnostics: z.array(z.string()),
  error: researchErrorSchema.optional(),
  observability: z.object({ principal_id: idSchema, actor_type: z.enum(['system', 'human']), model: z.string().min(1), token_usage: z.null(), elapsed_ms: z.number().nonnegative() }).strict().optional(),
  stage_timings_ms: z.object({ filter: z.number().nonnegative().optional(), retrieval: z.number().nonnegative().optional(), source_lookup: z.number().nonnegative().optional(), model: z.number().nonnegative().optional() }).strict().optional(),
}).strict().superRefine((result, context) => {
  const ids = result.citations.map((citation) => citation.citation_id);
  if (new Set(ids).size !== ids.length) context.addIssue({ code: 'custom', path: ['citations'], message: 'Citation IDs must be unique' });
  for (const citation of result.citations) {
    if (citation.evidence.company_id !== result.company_id || JSON.stringify(citation.evidence.ref) !== JSON.stringify(citation.source_ref)) {
      context.addIssue({ code: 'custom', path: ['citations'], message: 'Citation identity mismatch' });
    }
  }
  if (result.answer_kind !== undefined && result.answer === undefined) context.addIssue({ code: 'custom', path: ['answer_kind'], message: 'Answer kind requires an answer' });
  if (result.answer !== undefined) {
    if (!result.answer_kind || result.citations.length === 0) context.addIssue({ code: 'custom', path: ['answer'], message: 'Answer requires a kind and evidence citations' });
    const answerIds = [...result.answer.matchAll(/\[([^\]\n]{1,64})\]/g)].map((match) => match[1]!);
    const allowed = new Set(ids);
    if (answerIds.length === 0 || answerIds.some((id) => !allowed.has(id)) || ids.some((id) => !answerIds.includes(id))) {
      context.addIssue({ code: 'custom', path: ['answer'], message: 'Answer citations must bind exactly to the response citations' });
    }
    if (result.answer_kind && result.citations.some((citation) => citation.source_kind !== result.answer_kind)) {
      context.addIssue({ code: 'custom', path: ['citations'], message: 'Answer kind and source kinds disagree' });
    }
  }
  if (result.status === 'OK' && result.answer === undefined) context.addIssue({ code: 'custom', path: ['answer'], message: 'Successful research response requires an answer' });
  if (result.status === 'NO_MATCH' && (result.answer !== undefined || result.answer_kind !== undefined || result.citations.length > 0 || (result.retrieval_status !== undefined && result.retrieval_status !== 'NO_MATCH'))) {
    context.addIssue({ code: 'custom', message: 'NO_MATCH response contains contradictory research data' });
  }
  if (result.status === 'PARTIAL' && !result.error) context.addIssue({ code: 'custom', path: ['error'], message: 'PARTIAL response requires an error explanation' });
  if (['ERROR', 'INVALID_INPUT', 'FORBIDDEN', 'UNSUPPORTED_SUBJECT'].includes(result.status)) {
    if (!result.error || result.answer !== undefined || result.answer_kind !== undefined || result.citations.length > 0) {
      context.addIssue({ code: 'custom', message: 'Failure response contains inconsistent data' });
    }
    if (result.error && ['INVALID_INPUT', 'FORBIDDEN', 'UNSUPPORTED_SUBJECT'].includes(result.status) && result.error.code !== result.status) {
      context.addIssue({ code: 'custom', path: ['error', 'code'], message: 'Failure status and error code disagree' });
    }
  }
});
const agentResponseSchema = z.object({ results: z.array(httpResearchSchema).length(1) }).strict();
type HttpCompany = z.infer<typeof companySchema>;
type HttpResearch = z.infer<typeof httpResearchSchema>;

const errorResult = <T>(message: string): ServiceResult<T> => ({
  status: 'ERROR', error: { code: 'INTERNAL_ERROR', message, retryable: false },
});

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

function companiesMentionedIn(text: string, companies: HttpCompany[]): HttpCompany[] {
  const normalizedText = text.toLocaleLowerCase();
  return companies.filter((company) => [company.company_name, ...company.aliases]
    .some((label) => label.trim() && normalizedText.includes(label.trim().toLocaleLowerCase())));
}

function mapCitations(raw: HttpResearch, expectedCompanyId: string) {
  if (raw.company_id !== expectedCompanyId) throw new Error('Workbench response company identity mismatch');
  return raw.citations.map((item) => {
    if (item.evidence.company_id !== expectedCompanyId || JSON.stringify(item.evidence.ref) !== JSON.stringify(item.source_ref)) {
      throw new Error('Workbench response citation source identity mismatch');
    }
    const memoryIdentity = item.source_kind === 'long_term_memory'
      ? { memory_id: item.memory_id, version: item.version }
      : {};
    return {
      citation_id: item.citation_id,
      source_kind: item.source_kind,
      ...memoryIdentity,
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
        const companies = companyDirectorySchema.parse(await get<unknown>('/api/companies', signal));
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
        const raw = httpResearchSchema.parse(await post<unknown>(`/api/companies/${encodeURIComponent(input.company_id)}/search`, {
          text: input.query_text, as_of: input.as_of, read_scope: input.as_of ? 'history' : 'focused', explicit_conditions: explicitConditions(input),
        }, signal));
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
          const directory = companyDirectorySchema.parse(await get<unknown>('/api/companies', signal));
          const contextCompanyId = turn.sessionCompanyIds[0];
          if (contextCompanyId && !directory.some((company) => company.company_id === contextCompanyId)) {
            turn.onStage?.('error');
            return { status: 'FORBIDDEN', error: { code: 'FORBIDDEN', message: '当前会话企业不在可信授权目录中，请新建对话重新选择。', retryable: false } };
          }
          const expectedCompanyId = contextCompanyId ?? (() => {
            const matches = companiesMentionedIn(turn.text, directory);
            return matches.length === 1 ? matches[0]!.company_id : null;
          })();
          if (!expectedCompanyId) {
            turn.onStage?.('error');
            return { status: 'INVALID_INPUT', error: { code: 'INVALID_INPUT', message: '请在问题中明确写出一个受管企业名称；涉及多家企业时请分开提问。', retryable: false } };
          }
          const response = agentResponseSchema.parse(await post<unknown>('/api/agent/turn', {
            company_ids: turn.sessionCompanyIds, text: turn.text, as_of: turn.asOf, read_scope: turn.asOf ? 'history' : 'focused',
          }, signal));
          const result = response.results[0]!;
          if (result.company_id !== expectedCompanyId || !directory.some((company) => company.company_id === result.company_id)) throw new Error('Workbench response company identity mismatch');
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
