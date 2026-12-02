import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import * as c from '../domain/contracts.js';
import type { ChatCompletionProvider } from '../providers/llm-chat.js';
import type { EmbeddingProvider } from '../providers/embedding.js';
import { DefaultMemoryExtraction } from '../extraction/index.js';
import { DefaultCompanyProfile, type CompanyNameResolver } from '../profile/index.js';
import { RetrievalService } from '../retrieval/service.js';
import { openStorageDatabase } from '../storage/database.js';
import type { StateApprover } from '../storage/memory-store.js';
import { SourceStorage } from '../storage/source-store.js';
import { DefaultMemoryUpdate } from '../update/index.js';
import {
  companyProfileRequestSchema,
  companySynthesisRequestSchema,
  type AgentProfileObservability,
  type CompanyProfileRequest,
  type CompanySynthesisRequest,
} from './profile-workflow.js';
import { researchRequestSchema, runResearchQuery, type ResearchRequest, type ResearchResult } from './query-workflow.js';

export type { AgentProfileObservability, CompanyProfileRequest, CompanySynthesisRequest } from './profile-workflow.js';

type Header = { request_id: string; subject: { type: 'company'; id: string }; auth: c.AuthContext };
type Commit = c.CommitMemoryInput;
type Candidate = c.CandidateMemory;
type Source = c.SourceRef;
type Failure = { status: string; code: string; message: string };

export interface AgentRuntimeOptions {
  root: string;
  auth: c.AuthContext;
  /** Only the trusted host may permit company data to reach these providers. */
  allowModelOutbound: boolean;
  chatProvider: ChatCompletionProvider | null;
  embeddingProvider?: EmbeddingProvider;
  approveStates?: StateApprover;
  /** Optional trusted business identity mapping; the model never chooses this identity. */
  resolveSubjectKey?: (candidate: Readonly<c.CandidateMemory>) => string | null;
  resolveTargetMemoryIds?: (candidate: Readonly<c.CandidateMemory>) => string[];
  now?: () => Date;
  allowHumanFeedbackExtraction?: boolean;
  maxResearchPromptBytes?: number;
  /** Optional trusted company display name map; never accepted per request. */
  companyNames?: Readonly<Record<string, string>>;
  /** Optional trusted company display name resolver; never accepted per request. */
  resolveCompanyName?: CompanyNameResolver;
  /** Optional structured observability sink for Profile / Synthesis calls. */
  onProfileObserve?: (event: AgentProfileObservability) => void;
}

export interface AgentRequest {
  request_id: string;
  subject: c.Subject;
  /** Host-stable identity for this source operation. Distinct from request_id. */
  source_operation_id: string;
}

export type DocumentRequest = AgentRequest & {
  file: c.IngestDocumentInput['file'];
  metadata: c.IngestDocumentInput['metadata'];
};
export type ContextRequest = AgentRequest & {
  session_id: string;
  context_id?: string;
  source_type: c.AppendContextInput['source_type'];
  messages: c.AppendContextInput['messages'];
};

export type ResearchSessionRequest = ResearchRequest & {
  source_operation_id: string;
  session_id: string;
  user_message_id: string;
  assistant_message_id: string;
  /** Host-persisted timestamp makes a Context append replay use the same canonical payload. */
  occurred_at: string;
  /** Trusted host opts in only for human feedback or work records with lasting value. */
  extract_human_feedback?: boolean;
  user_source_refs?: Source[];
  human_feedback?: { message_id: string; body: string; source_refs?: Source[] };
  /** Original trusted receipt retained by the host for replay; never accepted as a new answer. */
  recovery?: { answer: string; answer_kind: 'long_term_memory' | 'source_evidence'; citations: import('./query-workflow.js').ResearchCitation[] };
};

export type ResearchSessionResult = {
  research: ResearchResult;
  context_status: 'saved' | 'not_authorized' | 'not_saved' | 'failed' | 'recovery_required';
  context_result?: c.AppendContextResult;
  memory_report?: AgentReport;
};

export interface CandidateReceipt {
  candidate_id: string;
  status: 'committed' | 'skipped' | 'published_indexes_pending' | 'published_receipt_pending' | 'retry_required' | 'review_required' | 'failed';
  action?: c.UpdateProposal['action'];
  subtype?: string | null;
  memory_id?: string;
  version?: number;
  indexes_pending?: boolean;
  event_id?: string;
  operation_id?: string;
  conflict_retried?: boolean;
  outcome?: string;
  retrieval_status?: c.RetrievalResult['status'];
  retrieval_diagnostics?: { candidate_count: number; fallback_steps: string[]; warnings: string[] };
  failure?: Failure;
  /** Persist this exact input before retrying an uncertain commit after restart. */
  pending_commit?: Commit;
  /** Trusted host receipt; contains source text and must not be written to ordinary logs. */
  committed_input?: Commit;
}

export interface AgentReport {
  request_id: string;
  company_id: string;
  status: 'complete' | 'partial' | 'failed';
  source_operation_id: string;
  source_refs: Source[];
  source_result?: c.IngestDocumentResult | c.AppendContextResult;
  extracted_count: number;
  extraction_failures: c.ExtractCandidatesResult extends infer R ? R extends { data: { failures: infer F } } ? F : never : never;
  candidates: CandidateReceipt[];
  unprocessed_candidate_ids: string[];
  failure?: Failure;
}

const issue = (status: string, code: string, message: string): Failure => ({ status, code, message });
const fromResult = (result: { status: string; error?: { code: string; message: string } }): Failure =>
  issue(result.status, result.error?.code ?? 'INTERNAL_ERROR', result.error?.message ?? 'Operation incomplete');
const responseRequestId = (value: string) => c.idSchema.safeParse(value).success ? value : 'invalid_request';
const authCopy = (auth: c.AuthContext): c.AuthContext => ({ ...auth, authorized_company_ids: [...auth.authorized_company_ids], capabilities: [...auth.capabilities] });
const operationId = (header: Header, sourceOperation: string, candidateIndex: number, attempt: number) =>
  `agent_${createHash('sha256').update(JSON.stringify([header.subject.id, header.auth.principal_id, header.auth.actor_type, header.request_id, sourceOperation, candidateIndex, attempt])).digest('hex').slice(0, 40)}`;
const researchSessionSchema = researchRequestSchema.extend({
  source_operation_id: c.idSchema, session_id: c.idSchema, user_message_id: c.idSchema, assistant_message_id: c.idSchema,
  occurred_at: c.utcSchema, extract_human_feedback: z.boolean().optional(), user_source_refs: z.array(c.sourceRefSchema).optional(),
  human_feedback: z.object({ message_id: c.idSchema, body: z.string().trim().min(1), source_refs: z.array(c.sourceRefSchema).optional() }).strict().optional(),
  recovery: z.object({ answer: z.string().min(1), answer_kind: z.enum(['long_term_memory', 'source_evidence']), citations: z.array(z.object({ citation_id: c.idSchema, source_kind: z.enum(['long_term_memory', 'source_evidence']), memory_id: c.idSchema.optional(), version: z.number().int().positive().optional(), source_ref: c.sourceRefSchema, evidence: c.sourceEvidenceSchema }).strict()) }).strict().optional(),
}).strict();
type ParsedResearchSession = z.infer<typeof researchSessionSchema>;
const digest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 40);
const sessionIdentity = (request: ParsedResearchSession, header: Header): string =>
  digest([header.subject.id, header.auth.principal_id, header.auth.actor_type, request.source_operation_id, request.session_id, request.user_message_id, request.assistant_message_id, request.occurred_at, request.query_text, request.explicit_conditions, request.as_of, request.read_scope, request.max_context_chars ?? null, request.max_context_tokens ?? null, request.extract_human_feedback ?? false, request.user_source_refs ?? [], request.human_feedback ?? null]);
const researchReceiptDigest = (receipt: NonNullable<ParsedResearchSession['recovery']>): string => digest([
  receipt.answer_kind,
  receipt.citations.map(item => [item.citation_id, item.source_kind, item.memory_id ?? null, item.version ?? null, item.source_ref, item.evidence]),
]);
const sessionContextId = (identity: string, receipt: NonNullable<ParsedResearchSession['recovery']>): string =>
  `research_${identity}_${researchReceiptDigest(receipt)}`;

/** One trusted owner per Storage root. Requests cannot supply auth, model providers or RetrievalResult. */
export class AgentRuntime {
  private readonly extraction: DefaultMemoryExtraction;
  private readonly retrieval: RetrievalService;
  private readonly update: DefaultMemoryUpdate;
  private readonly profile: DefaultCompanyProfile;
  private readonly researchProvider: ChatCompletionProvider | null;
  private readonly now: () => Date;
  private readonly resolveSubjectKey: AgentRuntimeOptions['resolveSubjectKey'];
  private readonly resolveTargetMemoryIds: AgentRuntimeOptions['resolveTargetMemoryIds'];
  private readonly onProfileObserve: AgentRuntimeOptions['onProfileObserve'];
  private readonly decisionTails = new Map<string, Promise<void>>();
  private readonly sessionTails = new Map<string, Promise<void>>();
  private closed = false;

  private constructor(private readonly storage: SourceStorage, private readonly auth: c.AuthContext, options: AgentRuntimeOptions) {
    const chatProvider = options.allowModelOutbound ? options.chatProvider : null;
    const frozenCompanyNames = options.companyNames ? Object.freeze({ ...options.companyNames }) : undefined;
    this.researchProvider = chatProvider;
    this.extraction = new DefaultMemoryExtraction({ storage, chatProvider });
    this.retrieval = new RetrievalService(storage);
    this.update = new DefaultMemoryUpdate({ chatProvider });
    this.now = options.now ?? (() => new Date());
    this.profile = new DefaultCompanyProfile({
      retrieval: this.retrieval,
      chatProvider,
      ...(frozenCompanyNames ? { companyNames: frozenCompanyNames } : {}),
      ...(options.resolveCompanyName ? { resolveCompanyName: options.resolveCompanyName } : {}),
      now: this.now,
    });
    this.resolveSubjectKey = options.resolveSubjectKey;
    this.resolveTargetMemoryIds = options.resolveTargetMemoryIds;
    this.onProfileObserve = options.onProfileObserve;
    this.allowModelOutbound = options.allowModelOutbound;
    this.modelAvailable = chatProvider !== null;
    this.allowHumanFeedbackExtraction = options.allowHumanFeedbackExtraction === true;
    this.maxResearchPromptBytes = z.number().int().positive().parse(options.maxResearchPromptBytes ?? 32_000);
  }
  private readonly allowModelOutbound: boolean;
  private readonly modelAvailable: boolean;
  private readonly allowHumanFeedbackExtraction: boolean;
  private readonly maxResearchPromptBytes: number;

  static async open(options: AgentRuntimeOptions): Promise<AgentRuntime> {
    const auth = c.authContextSchema.parse(options.auth);
    z.number().int().positive().parse(options.maxResearchPromptBytes ?? 32_000);
    Object.freeze(auth.authorized_company_ids);
    Object.freeze(auth.capabilities);
    Object.freeze(auth);
    const db = openStorageDatabase(join(options.root, 'memory.db'));
    try {
      const storage = await SourceStorage.open(options.root, db, {
        ...(options.approveStates ? { approveStates: options.approveStates } : {}),
        ...(options.allowModelOutbound && options.embeddingProvider ? { embeddingProvider: options.embeddingProvider } : {}),
      });
      return new AgentRuntime(storage, auth, options);
    } catch (error) {
      try { db.close(); } catch { /* SourceStorage may already own and close it. */ }
      throw error;
    }
  }

  close(): void {
    if (!this.closed) { this.closed = true; this.storage.close(); }
  }

  private async inCompanyDecision<T>(companyId: string, run: () => Promise<T>): Promise<T> {
    const previous = this.decisionTails.get(companyId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>(resolve => { release = resolve; });
    const tail = previous.then(() => current, () => current);
    this.decisionTails.set(companyId, tail);
    await previous.catch(() => undefined);
    try { return await run(); }
    finally {
      release();
      if (this.decisionTails.get(companyId) === tail) this.decisionTails.delete(companyId);
    }
  }

  private async inSession<T>(key: string, run: () => Promise<T>): Promise<T> {
    const previous = this.sessionTails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>(resolve => { release = resolve; });
    const tail = previous.then(() => current, () => current);
    this.sessionTails.set(key, tail);
    await previous.catch(() => undefined);
    try { return await run(); }
    finally { release(); if (this.sessionTails.get(key) === tail) this.sessionTails.delete(key); }
  }

  private gate(raw: unknown, capability: 'read' | 'write' | 'rebuild_indexes' = 'write'): { header: Header } | { failure: Failure } {
    const minimal = z.object({ request_id: c.idSchema, subject: c.subjectSchema }).safeParse(raw);
    if (!minimal.success) return { failure: issue('INVALID_INPUT', 'INVALID_INPUT', 'Invalid request header') };
    const { request_id, subject } = minimal.data;
    if (subject.type === 'user') return { failure: issue('UNSUPPORTED_SUBJECT', 'UNSUPPORTED_SUBJECT', 'User Memory is unsupported') };
    if (this.closed) return { failure: issue('ERROR', 'INTERNAL_ERROR', 'Agent runtime is closed') };
    if (!this.auth.authorized_company_ids.includes(subject.id) || !this.auth.capabilities.includes(capability))
      return { failure: issue('FORBIDDEN', 'FORBIDDEN', `Company ${capability} permission required`) };
    if (capability === 'write' && !this.auth.capabilities.includes('read'))
      return { failure: issue('FORBIDDEN', 'FORBIDDEN', 'Memory processing also requires company read permission') };
    return { header: { request_id, subject: { type: 'company', id: subject.id }, auth: authCopy(this.auth) } };
  }

  private modelGate(): Failure | null {
    if (!this.allowModelOutbound) return issue('FORBIDDEN', 'FORBIDDEN', 'Model outbound policy denies company data');
    if (!this.modelAvailable) return issue('ERROR', 'MODEL_UNAVAILABLE', 'Chat provider not configured');
    return null;
  }

  private empty(request: AgentRequest, failure: Failure): AgentReport {
    return { request_id: request?.request_id ?? 'invalid_request', company_id: request?.subject?.id ?? 'unknown', status: 'failed', source_operation_id: request?.source_operation_id ?? 'invalid_operation', source_refs: [], extracted_count: 0, extraction_failures: [], candidates: [], unprocessed_candidate_ids: [], failure };
  }

  private emitProfileObserve(event: AgentProfileObservability): void {
    if (!this.onProfileObserve) return;
    try { this.onProfileObserve(event); } catch { /* Observability callback must never alter formal results. */ }
  }

  async getCompanyProfile(request: CompanyProfileRequest): Promise<c.CompanyProfileResult> {
    const started = performance.now();
    const raw = request && typeof request === 'object' && !Array.isArray(request) ? request as Record<string, unknown> : {};
    const requestId = responseRequestId(typeof raw.request_id === 'string' ? raw.request_id : '');
    const subjectForObservation = c.subjectSchema.safeParse(raw.subject);
    const companyId = subjectForObservation.success && subjectForObservation.data.type === 'company'
      ? subjectForObservation.data.id
      : 'unknown';
    const fail = (
      status: 'INVALID_INPUT' | 'FORBIDDEN' | 'UNSUPPORTED_SUBJECT' | 'ERROR',
      code: z.infer<typeof c.errorCodeSchema>,
      message: string,
      asOf: string | null = null,
    ): c.CompanyProfileResult => {
      const result = c.companyProfileResultSchema.parse({
        request_id: requestId,
        status,
        error: { code, message, retryable: false },
      });
      this.emitProfileObserve({
        operation: 'getCompanyProfile',
        request_id: result.request_id,
        company_id: companyId,
        as_of: asOf,
        status: result.status,
        error_code: code,
        principal_id: this.auth.principal_id,
        actor_type: this.auth.actor_type,
        model: null,
        token_usage: null,
        elapsed_ms: Math.max(0, performance.now() - started),
      });
      return result;
    };
    const checked = this.gate(request, 'read');
    if ('failure' in checked) {
      return fail(
        checked.failure.status as 'INVALID_INPUT' | 'FORBIDDEN' | 'UNSUPPORTED_SUBJECT' | 'ERROR',
        checked.failure.code as z.infer<typeof c.errorCodeSchema>,
        checked.failure.message,
      );
    }
    const parsed = companyProfileRequestSchema.safeParse(request);
    if (!parsed.success) return fail('INVALID_INPUT', 'INVALID_INPUT', 'Invalid company profile request');
    let rawResult: c.CompanyProfileResult;
    try {
      rawResult = await this.profile.getCompanyProfile({ ...checked.header, as_of: parsed.data.as_of });
    } catch {
      return fail('ERROR', 'INTERNAL_ERROR', 'Company profile execution failed', parsed.data.as_of);
    }
    const verified = c.companyProfileResultSchema.safeParse(rawResult);
    if (!verified.success || verified.data.request_id !== checked.header.request_id) {
      return fail('ERROR', 'INCONSISTENT_STORAGE', 'Company profile returned an invalid contract envelope', parsed.data.as_of);
    }
    const result = verified.data;
    if (
      'data' in result &&
      result.data !== undefined &&
      (result.data.company_id !== checked.header.subject.id || result.data.as_of !== parsed.data.as_of)
    ) {
      return fail(
        'ERROR',
        'INCONSISTENT_STORAGE',
        'Company profile result does not match the requested company or as_of',
        parsed.data.as_of,
      );
    }
    this.emitProfileObserve({
      operation: 'getCompanyProfile',
      request_id: result.request_id,
      company_id: checked.header.subject.id,
      as_of: parsed.data.as_of,
      status: result.status,
      error_code: 'error' in result ? result.error.code : null,
      principal_id: checked.header.auth.principal_id,
      actor_type: checked.header.auth.actor_type,
      model: null,
      token_usage: null,
      elapsed_ms: Math.max(0, performance.now() - started),
    });
    return result;
  }

  async generateCompanySynthesis(request: CompanySynthesisRequest): Promise<c.CompanySynthesisResult> {
    const started = performance.now();
    const raw = request && typeof request === 'object' && !Array.isArray(request) ? request as Record<string, unknown> : {};
    const requestId = responseRequestId(typeof raw.request_id === 'string' ? raw.request_id : '');
    const subjectForObservation = c.subjectSchema.safeParse(raw.subject);
    const companyId = subjectForObservation.success && subjectForObservation.data.type === 'company'
      ? subjectForObservation.data.id
      : 'unknown';
    const fail = (
      status: 'INVALID_INPUT' | 'FORBIDDEN' | 'UNSUPPORTED_SUBJECT' | 'ERROR',
      code: z.infer<typeof c.errorCodeSchema>,
      message: string,
      asOf: string | null = null,
    ): c.CompanySynthesisResult => {
      const result = c.companySynthesisResultSchema.parse({
        request_id: requestId,
        status,
        error: { code, message, retryable: false },
      });
      this.emitProfileObserve({
        operation: 'generateCompanySynthesis',
        request_id: result.request_id,
        company_id: companyId,
        as_of: asOf,
        status: result.status,
        error_code: code,
        principal_id: this.auth.principal_id,
        actor_type: this.auth.actor_type,
        model: null,
        token_usage: null,
        elapsed_ms: Math.max(0, performance.now() - started),
      });
      return result;
    };
    const checked = this.gate(request, 'read');
    if ('failure' in checked) {
      return fail(
        checked.failure.status as 'INVALID_INPUT' | 'FORBIDDEN' | 'UNSUPPORTED_SUBJECT' | 'ERROR',
        checked.failure.code as z.infer<typeof c.errorCodeSchema>,
        checked.failure.message,
      );
    }
    const parsed = companySynthesisRequestSchema.safeParse(request);
    if (!parsed.success) return fail('INVALID_INPUT', 'INVALID_INPUT', 'Invalid company synthesis request');
    const modelFailure = this.modelGate();
    if (modelFailure) {
      return fail(
        modelFailure.status as 'FORBIDDEN' | 'ERROR',
        modelFailure.code as z.infer<typeof c.errorCodeSchema>,
        modelFailure.message,
        parsed.data.as_of,
      );
    }
    let rawResult: c.CompanySynthesisResult;
    try {
      rawResult = await this.profile.generateCompanySynthesis({
        ...checked.header,
        query_text: parsed.data.query_text,
        as_of: parsed.data.as_of,
      });
    } catch {
      return fail('ERROR', 'INTERNAL_ERROR', 'Company synthesis execution failed', parsed.data.as_of);
    }
    const verified = c.companySynthesisResultSchema.safeParse(rawResult);
    if (!verified.success || verified.data.request_id !== checked.header.request_id) {
      return fail('ERROR', 'INCONSISTENT_STORAGE', 'Company synthesis returned an invalid contract envelope', parsed.data.as_of);
    }
    const result = verified.data;
    if (
      'data' in result &&
      result.data !== undefined &&
      (result.data.company_id !== checked.header.subject.id || result.data.as_of !== parsed.data.as_of)
    ) {
      return fail(
        'ERROR',
        'INCONSISTENT_STORAGE',
        'Company synthesis result does not match the requested company or as_of',
        parsed.data.as_of,
      );
    }
    this.emitProfileObserve({
      operation: 'generateCompanySynthesis',
      request_id: result.request_id,
      company_id: checked.header.subject.id,
      as_of: parsed.data.as_of,
      status: result.status,
      error_code: 'error' in result ? result.error.code : null,
      principal_id: checked.header.auth.principal_id,
      actor_type: checked.header.auth.actor_type,
      model: this.researchProvider?.model ?? null,
      token_usage: null,
      elapsed_ms: Math.max(0, performance.now() - started),
    });
    return result;
  }

  async ask(request: ResearchRequest): Promise<ResearchResult> {
    const started = performance.now();
    const checked = this.gate(request, 'read');
    const base = { request_id: responseRequestId(request?.request_id), company_id: request?.subject?.id ?? 'unknown', citations: [], diagnostics: [] };
    if ('failure' in checked) return { ...base, status: checked.failure.status as ResearchResult['status'], error: checked.failure };
    const parsed = researchRequestSchema.safeParse(request);
    if (!parsed.success) return { ...base, status: 'INVALID_INPUT', error: issue('INVALID_INPUT', 'INVALID_INPUT', 'Invalid research query') };
    const modelFailure = this.modelGate();
    if (modelFailure) return { ...base, status: modelFailure.status as ResearchResult['status'], error: modelFailure };
    const result = await runResearchQuery(checked.header, parsed.data, this.retrieval, this.storage, this.researchProvider!, this.maxResearchPromptBytes);
    return { ...result, observability: { principal_id: checked.header.auth.principal_id, actor_type: checked.header.auth.actor_type, model: this.researchProvider!.model, token_usage: null, elapsed_ms: Math.max(0, performance.now() - started) } };
  }

  async researchSession(request: ResearchSessionRequest): Promise<ResearchSessionResult> {
    const base = { request_id: responseRequestId(request?.request_id), company_id: request?.subject?.id ?? 'unknown', citations: [], diagnostics: [] };
    const read = this.gate(request, 'read');
    if ('failure' in read) return { research: { ...base, status: read.failure.status as ResearchResult['status'], error: read.failure }, context_status: 'not_saved' };
    const parsed = researchSessionSchema.safeParse(request);
    if (!parsed.success || (parsed.success && parsed.data.extract_human_feedback === true && (!this.allowHumanFeedbackExtraction || !parsed.data.human_feedback)) || (parsed.success && parsed.data.human_feedback && parsed.data.extract_human_feedback !== true))
      return { research: { ...base, status: 'INVALID_INPUT', error: { code: 'INVALID_INPUT', message: 'Invalid or unauthorized research session input' } }, context_status: 'not_saved' };
    const checked = this.gate(request, 'write');
    if ('failure' in checked) {
      if (parsed.data.recovery) return { research: { ...base, status: checked.failure.status as ResearchResult['status'], error: checked.failure }, context_status: 'not_authorized' };
      const { source_operation_id: _, session_id: __, user_message_id: ___, assistant_message_id: ____, occurred_at: _____, extract_human_feedback: ______, user_source_refs: _______, human_feedback: ________, recovery: _________, ...query } = parsed.data;
      const research = await this.ask(query);
      return { research, context_status: 'not_authorized' };
    }
    const identity = sessionIdentity(parsed.data, checked.header);
    return this.inSession(`${checked.header.subject.id}:${checked.header.auth.principal_id}:${request.source_operation_id}`, async () => {
      const recorded = await this.storage.getRecordedResearchSession({ ...checked.header, operation_id: request.source_operation_id, context_identity: identity, ...(request.recovery ? { receipt_digest: researchReceiptDigest(request.recovery) } : {}), session_id: request.session_id, user_message_id: request.user_message_id, assistant_message_id: request.assistant_message_id, occurred_at: request.occurred_at, query_text: request.query_text, user_source_refs: request.user_source_refs ?? [], ...(request.human_feedback ? { human_feedback: request.human_feedback } : {}) });
      if (recorded.status === 'OK') {
        const recovery = request.recovery;
        const refs = recovery?.citations.map(item => item.source_ref) ?? [];
        const uniqueRefs = [...new Map(refs.map(ref => [JSON.stringify(ref), ref])).values()];
        if (!recovery)
          return { research: { ...base, status: 'PARTIAL', error: { code: 'SOURCE_UNAVAILABLE', message: 'Original research answer and citations required for replay' } }, context_status: 'recovery_required' };
        if (recovery.answer !== recorded.data.answer || JSON.stringify(uniqueRefs) !== JSON.stringify(recorded.data.assistant_source_refs) || recovery.citations.some(item => item.source_kind !== recovery.answer_kind))
          return { research: { ...base, status: 'ERROR', error: { code: 'IDEMPOTENCY_CONFLICT', message: 'Research recovery payload differs from recorded transcript' } }, context_status: 'failed' };
        const allowed = new Set(recovery.citations.map(item => item.citation_id));
        const used = [...recovery.answer.matchAll(/\[([^\]\n]{1,64})\]/g)].map(match => match[1]!);
        if (allowed.size !== recovery.citations.length || used.length === 0 || used.some(id => !allowed.has(id)))
          return { research: { ...base, status: 'ERROR', error: { code: 'IDEMPOTENCY_CONFLICT', message: 'Original citation table does not match the recorded answer' } }, context_status: 'failed' };
        const resolved = await this.storage.resolveSources({ ...checked.header, source_refs: uniqueRefs, as_of: request.as_of });
        if (resolved.status !== 'OK' || recovery.citations.some(item => {
          const actual = resolved.data.sources.find(source => source.status === 'FOUND' && JSON.stringify(source.evidence.ref) === JSON.stringify(item.source_ref));
          return !actual || actual.status !== 'FOUND' || JSON.stringify(actual.evidence) !== JSON.stringify(item.evidence);
        })) return { research: { ...base, status: 'ERROR', error: { code: 'SOURCE_UNAVAILABLE', message: 'Recorded research evidence could not be verified' } }, context_status: 'failed' };
        for (const item of recovery.citations) {
          if (item.source_kind === 'source_evidence') {
            if (item.memory_id !== undefined || item.version !== undefined) return { research: { ...base, status: 'ERROR', error: { code: 'IDEMPOTENCY_CONFLICT', message: 'Source citation has unexpected Memory identity' } }, context_status: 'failed' };
          } else {
            if (!item.memory_id || !item.version) return { research: { ...base, status: 'ERROR', error: { code: 'IDEMPOTENCY_CONFLICT', message: 'Memory citation identity missing' } }, context_status: 'failed' };
            const memory = await this.storage.getMemory({ ...checked.header, memory_id: item.memory_id, version: item.version });
            if (memory.status !== 'OK' || (request.as_of && memory.data.snapshot.changed_at > request.as_of) || !memory.data.snapshot.metadata.source_refs.some(ref => JSON.stringify(ref) === JSON.stringify(item.source_ref)))
              return { research: { ...base, status: 'ERROR', error: { code: 'SOURCE_UNAVAILABLE', message: 'Recorded Memory version could not be verified' } }, context_status: 'failed' };
          }
        }
        return { research: { ...base, status: 'OK', answer: recovery.answer, answer_kind: recovery.answer_kind, citations: recovery.citations, diagnostics: request.extract_human_feedback === true ? ['Feedback was not reprocessed; the host must retain its original memory report'] : [] }, context_status: 'saved', context_result: recorded.data.context_result };
      }
      if (recorded.status !== 'NO_MATCH') return { research: { ...base, status: recorded.status as ResearchResult['status'], error: recorded.error }, context_status: 'failed' };
      if (request.recovery) return { research: { ...base, status: 'INVALID_INPUT', error: { code: 'INVALID_INPUT', message: 'No recorded session for recovery payload' } }, context_status: 'failed' };
      const { source_operation_id: _, session_id: __, user_message_id: ___, assistant_message_id: ____, occurred_at: _____, extract_human_feedback: ______, user_source_refs: _______, human_feedback: ________, recovery: _________, ...query } = parsed.data;
      const research = await this.ask(query);
      if (research.status !== 'OK' || !research.answer) return { research, context_status: 'not_saved' };
      const assistantRefs = [...new Map(research.citations.map(citation => [JSON.stringify(citation.source_ref), citation.source_ref])).values()];
      const receipt = { answer: research.answer, answer_kind: research.answer_kind!, citations: research.citations };
      const input = c.appendContextInputSchema.safeParse({ ...checked.header, operation_id: request.source_operation_id, context_id: sessionContextId(identity, receipt), session_id: request.session_id, source_type: 'research_record', messages: [
        { message_id: request.user_message_id, role: 'user', body: request.query_text, occurred_at: request.occurred_at, source_refs: request.user_source_refs ?? [] },
        { message_id: request.assistant_message_id, role: 'assistant', body: research.answer, occurred_at: request.occurred_at, source_refs: assistantRefs },
        ...(request.human_feedback ? [{ message_id: request.human_feedback.message_id, role: 'user' as const, body: request.human_feedback.body, occurred_at: request.occurred_at, source_refs: request.human_feedback.source_refs ?? [] }] : []),
      ] });
      if (!input.success) return { research, context_status: 'failed' };
      const context_result = await this.storage.appendContext(input.data);
      if (context_result.status !== 'OK') return { research, context_status: 'failed', context_result };
      if (context_result.data.reused) return { research: { ...base, status: 'PARTIAL', error: { code: 'SOURCE_UNAVAILABLE', message: 'Recorded Context requires original research receipt' } }, context_status: 'recovery_required', context_result };
      if (!request.human_feedback) return { research, context_status: 'saved', context_result };
      const memory_report = await this.processExistingSources({ request_id: request.request_id, subject: request.subject, source_operation_id: `${request.source_operation_id}_feedback`, source_refs: [{ type: 'context_message', context_id: context_result.data.context_id, message_id: request.human_feedback.message_id }] });
      return { research, context_status: 'saved', context_result, memory_report };
    });
  }

  async inspectMemory(request: { request_id: string; subject: c.Subject; memory_id: string; version?: number; as_of?: string | null }): Promise<c.GetMemoryResult> {
    const checked = this.gate({ ...request, source_operation_id: 'read' }, 'read');
    if ('failure' in checked) return c.getMemoryResultSchema.parse({ request_id: responseRequestId(request.request_id), status: checked.failure.status, error: { code: checked.failure.code, message: checked.failure.message, retryable: false } });
    return this.storage.getMemory({ ...checked.header, memory_id: request.memory_id, ...(request.version !== undefined ? { version: request.version } : {}), ...(request.as_of !== undefined ? { as_of: request.as_of } : {}) });
  }

  async listCompanyEvents(request: { request_id: string; subject: c.Subject; as_of: string | null }): Promise<unknown> {
    const checked = this.gate({ request_id: request?.request_id, subject: request?.subject, source_operation_id: 'read' }, 'read');
    if ('failure' in checked) return { request_id: responseRequestId(request?.request_id), status: checked.failure.status, error: { code: checked.failure.code, message: checked.failure.message, retryable: false } };
    return this.storage.listCompanyEvents({ ...checked.header, as_of: request.as_of });
  }

  async listCompanySources(request: { request_id: string; subject: c.Subject; as_of: string | null }): Promise<unknown> {
    const checked = this.gate({ request_id: request?.request_id, subject: request?.subject, source_operation_id: 'read' }, 'read');
    if ('failure' in checked) return { request_id: responseRequestId(request?.request_id), status: checked.failure.status, error: { code: checked.failure.code, message: checked.failure.message, retryable: false } };
    return this.storage.listCompanySources({ ...checked.header, as_of: request.as_of });
  }

  async resolveSources(request: { request_id: string; subject: c.Subject; source_refs: Source[]; as_of: string | null }): Promise<c.ResolveSourcesResult> {
    const checked = this.gate({ ...request, source_operation_id: 'read' }, 'read');
    if ('failure' in checked) return c.resolveSourcesResultSchema.parse({ request_id: responseRequestId(request.request_id), status: checked.failure.status, error: { code: checked.failure.code, message: checked.failure.message, retryable: false } });
    return this.storage.resolveSources({ ...checked.header, source_refs: request.source_refs, as_of: request.as_of });
  }

  async rebuildIndexes(request: { request_id: string; subject: c.Subject; scope: 'fts' | 'embeddings' | 'all' }): Promise<c.RebuildIndexesResult> {
    const checked = this.gate({ ...request, source_operation_id: 'rebuild' }, 'rebuild_indexes');
    if ('failure' in checked) return c.rebuildIndexesResultSchema.parse({ request_id: responseRequestId(request.request_id), status: checked.failure.status, error: { code: checked.failure.code, message: checked.failure.message, retryable: false } });
    const parsed = c.rebuildIndexesInputSchema.safeParse({ ...checked.header, scope: request.scope });
    if (!parsed.success) return c.rebuildIndexesResultSchema.parse({ request_id: request.request_id, status: 'INVALID_INPUT', error: { code: 'INVALID_INPUT', message: 'Invalid rebuild input', retryable: false } });
    if (request.scope !== 'fts' && !this.allowModelOutbound)
      return c.rebuildIndexesResultSchema.parse({ request_id: request.request_id, status: 'FORBIDDEN', error: { code: 'FORBIDDEN', message: 'Model outbound policy denies embedding rebuild', retryable: false } });
    return this.storage.rebuildIndexes(parsed.data);
  }

  async ingestDocument(request: DocumentRequest): Promise<AgentReport> {
    const checked = this.gate(request);
    if ('failure' in checked) return this.empty(request, checked.failure);
    const parsed = c.ingestDocumentInputSchema.safeParse({ ...checked.header, operation_id: request.source_operation_id, file: request.file, metadata: request.metadata });
    if (!parsed.success) return this.empty(request, issue('INVALID_INPUT', 'INVALID_INPUT', 'Invalid document input'));
    const modelFailure = this.modelGate();
    if (modelFailure) return this.empty(request, modelFailure);
    const source = await this.storage.ingestDocument(parsed.data);
    if (source.status !== 'OK' || source.data.parse_status !== 'completed' || source.data.chunk_ids.length === 0)
      return { ...this.empty(request, source.status === 'OK' ? issue('ERROR', 'SOURCE_UNAVAILABLE', 'Completed document has no usable chunks') : fromResult(source)), status: source.status === 'PARTIAL' ? 'partial' : 'failed', source_result: source };
    if (source.data.reused) return { ...this.empty(request, issue('ERROR', 'IDEMPOTENCY_CONFLICT', 'Source already exists; recover prior candidate receipts or explicitly reprocess its SourceRefs under a new request')), status: 'partial', source_result: source, source_refs: source.data.chunk_ids.map(chunk_id => ({ type: 'document_chunk', document_id: source.data.document_id, chunk_id })) };
    const refs: Source[] = source.data.chunk_ids.map(chunk_id => ({ type: 'document_chunk', document_id: source.data.document_id, chunk_id }));
    return this.processSources(request, checked.header, refs, source);
  }

  async appendContext(request: ContextRequest): Promise<AgentReport> {
    const checked = this.gate(request);
    if ('failure' in checked) return this.empty(request, checked.failure);
    const parsed = c.appendContextInputSchema.safeParse({ ...checked.header, operation_id: request.source_operation_id, session_id: request.session_id, ...(request.context_id ? { context_id: request.context_id } : {}), source_type: request.source_type, messages: request.messages });
    if (!parsed.success) return this.empty(request, issue('INVALID_INPUT', 'INVALID_INPUT', 'Invalid Context input'));
    const modelFailure = this.modelGate();
    if (modelFailure) return this.empty(request, modelFailure);
    const source = await this.storage.appendContext(parsed.data);
    if (source.status !== 'OK') return { ...this.empty(request, fromResult(source)), source_result: source };
    if (source.data.reused) return { ...this.empty(request, issue('ERROR', 'IDEMPOTENCY_CONFLICT', 'Context already exists; recover prior candidate receipts or explicitly reprocess its SourceRefs under a new request')), status: 'partial', source_result: source, source_refs: source.data.message_ids.map(message_id => ({ type: 'context_message', context_id: source.data.context_id, message_id })) };
    const refs: Source[] = source.data.message_ids.map(message_id => ({ type: 'context_message', context_id: source.data.context_id, message_id }));
    return this.processSources(request, checked.header, refs, source);
  }

  async processExistingSources(request: AgentRequest & { source_refs: Source[] }): Promise<AgentReport> {
    const checked = this.gate(request);
    if ('failure' in checked) return this.empty(request, checked.failure);
    if (!c.idSchema.safeParse(request.source_operation_id).success)
      return this.empty(request, issue('INVALID_INPUT', 'INVALID_INPUT', 'Invalid source operation ID'));
    const parsed = c.resolveSourcesInputSchema.safeParse({ ...checked.header, source_refs: request.source_refs, as_of: null });
    if (!parsed.success) return this.empty(request, issue('INVALID_INPUT', 'INVALID_INPUT', 'Invalid SourceRef selection'));
    const modelFailure = this.modelGate();
    if (modelFailure) return this.empty(request, modelFailure);
    const resolved = await this.storage.resolveSources(parsed.data);
    if (resolved.status !== 'OK') return this.empty(request, fromResult(resolved));
    return this.processSources(request, checked.header, request.source_refs);
  }

  private async processSources(request: AgentRequest, header: Header, refs: Source[], source_result?: c.IngestDocumentResult | c.AppendContextResult): Promise<AgentReport> {
    const report: AgentReport = { request_id: request.request_id, company_id: header.subject.id, status: 'complete', source_operation_id: request.source_operation_id, source_refs: refs, ...(source_result ? { source_result } : {}), extracted_count: 0, extraction_failures: [], candidates: [], unprocessed_candidate_ids: [] };
    const extracted = await this.extraction.extractCandidates({ ...header, source_refs: refs });
    if (extracted.status !== 'OK' && extracted.status !== 'PARTIAL') return { ...report, status: 'failed', failure: fromResult(extracted) };
    report.extracted_count = extracted.data.candidates.length;
    report.extraction_failures = extracted.data.failures;
    if (extracted.status === 'PARTIAL') report.status = 'partial';
    for (const [index, rawCandidate] of extracted.data.candidates.entries()) {
      let candidate = rawCandidate;
      if (this.resolveSubjectKey) {
        try {
          candidate = c.candidateMemorySchema.parse({ ...rawCandidate, subject_key: this.resolveSubjectKey(rawCandidate) });
        } catch {
          report.candidates.push({ candidate_id: rawCandidate.candidate_id, status: 'review_required', failure: issue('INVALID_INPUT', 'INVALID_INPUT', 'Trusted subject identity mapping failed') });
          report.status = 'partial';
          continue;
        }
      }
      const receipt = await this.inCompanyDecision(header.subject.id, () => this.processCandidate(header, candidate, request.source_operation_id, index));
      report.candidates.push(receipt);
      if (receipt.status !== 'committed' && receipt.status !== 'skipped') report.status = 'partial';
      // An uncertain publication must be resolved before another candidate sees a trustworthy head.
      if (receipt.pending_commit || receipt.status === 'published_indexes_pending' || receipt.status === 'published_receipt_pending' || receipt.failure?.status === 'FORBIDDEN' || receipt.failure?.code === 'INCONSISTENT_STORAGE') {
        report.unprocessed_candidate_ids = extracted.data.candidates.slice(index + 1).map(item => item.candidate_id);
        break;
      }
    }
    return report;
  }

  private async processCandidate(header: Header, candidate: Candidate, sourceOperation: string, candidateIndex: number): Promise<CandidateReceipt> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const prepared = await this.storage.prepareCurrentDecision(header);
      if (prepared.status !== 'OK')
        return { candidate_id: candidate.candidate_id, status: 'failed', failure: fromResult(prepared) };
      const as_of = this.now().toISOString();
      if (prepared.data.latest_changed_at && as_of < prepared.data.latest_changed_at)
        return { candidate_id: candidate.candidate_id, status: 'failed', failure: issue('ERROR', 'INCONSISTENT_STORAGE', 'Current Update cutoff precedes the published Memory head') };
      let target_memory_ids: string[];
      try { target_memory_ids = z.array(c.idSchema).parse(this.resolveTargetMemoryIds?.(candidate) ?? []); }
      catch { return { candidate_id: candidate.candidate_id, status: 'review_required', failure: issue('INVALID_INPUT', 'INVALID_INPUT', 'Trusted target selection failed') }; }
      const retrieval = await this.retrieval.retrieveForUpdate({ ...header, candidate, target_memory_ids, as_of });
      const retrievalInfo = { retrieval_status: retrieval.status, ...('data' in retrieval && retrieval.data ? { retrieval_diagnostics: retrieval.data.diagnostics } : {}) };
      if (retrieval.status !== 'OK' && retrieval.status !== 'NO_MATCH')
        return { candidate_id: candidate.candidate_id, status: retrieval.status === 'PARTIAL' ? 'review_required' : 'failed', failure: fromResult(retrieval), ...retrievalInfo };
      const proposed = await this.update.proposeUpdate({ ...header, candidate, retrieval });
      if (proposed.status !== 'OK') return { candidate_id: candidate.candidate_id, status: 'review_required', failure: fromResult(proposed), ...retrievalInfo };
      const proposal = proposed.data.proposal;
      const commit: Commit = { ...header, operation_id: operationId(header, sourceOperation, candidateIndex, attempt), proposal, retrieval_status: retrieval.status };
      const result = await this.storage.commitMemory(commit);
      if (result.status === 'ERROR' && result.error.code === 'VERSION_CONFLICT' && attempt === 0) continue;
      if (result.status === 'OK' || result.status === 'PARTIAL') {
        if (result.data.outcome === 'skipped') return { candidate_id: candidate.candidate_id, status: 'skipped', action: proposal.action, subtype: proposal.subtype, operation_id: commit.operation_id, outcome: result.data.outcome, committed_input: structuredClone(commit), conflict_retried: attempt > 0, ...retrievalInfo };
        const event = await this.storage.getPublishedEvent({ ...header, operation_id: commit.operation_id }).catch(() => null);
        const published = { candidate_id: candidate.candidate_id, action: proposal.action, subtype: proposal.subtype, operation_id: commit.operation_id, outcome: result.data.outcome, memory_id: result.data.memory_id, version: result.data.version, indexes_pending: result.status === 'PARTIAL', committed_input: structuredClone(commit), conflict_retried: attempt > 0, ...retrievalInfo };
        if (!event || event.status !== 'OK')
          return { ...published, status: 'published_receipt_pending', failure: issue('ERROR', event?.status === 'ERROR' ? event.error.code : 'INCONSISTENT_STORAGE', 'Published event receipt could not be verified') };
        return { ...published, status: result.status === 'PARTIAL' ? 'published_indexes_pending' : 'committed', event_id: event.data.event_id };
      }
      if (result.status === 'ERROR' && (result.error.code === 'INCONSISTENT_STORAGE' || result.error.code === 'INTERNAL_ERROR'))
        return { candidate_id: candidate.candidate_id, status: 'retry_required', action: proposal.action, subtype: proposal.subtype, operation_id: commit.operation_id, failure: fromResult(result), pending_commit: structuredClone(commit), ...retrievalInfo };
      return { candidate_id: candidate.candidate_id, status: 'review_required', action: proposal.action, subtype: proposal.subtype, operation_id: commit.operation_id, failure: fromResult(result), ...retrievalInfo };
    }
    return { candidate_id: candidate.candidate_id, status: 'review_required', failure: issue('ERROR', 'VERSION_CONFLICT', 'Memory head changed after renewed comparison') };
  }

  /** Retry only the original canonical payload; never regenerate an ADD after uncertain publication. */
  async retryCommit(input: unknown): Promise<c.CommitMemoryResult> {
    const fail = (request_id: string, status: 'INVALID_INPUT' | 'FORBIDDEN' | 'UNSUPPORTED_SUBJECT' | 'NO_MATCH' | 'ERROR', code: z.infer<typeof c.errorCodeSchema>, message: string): c.CommitMemoryResult =>
      c.commitMemoryResultSchema.parse({ request_id: responseRequestId(request_id), status, error: { code, message, retryable: false } });
    const raw = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
    const requestId = typeof raw.request_id === 'string' ? raw.request_id : 'invalid_request';
    const checked = this.gate(raw, 'write');
    if ('failure' in checked) return fail(requestId, checked.failure.status as 'INVALID_INPUT' | 'FORBIDDEN' | 'UNSUPPORTED_SUBJECT' | 'ERROR', checked.failure.code as z.infer<typeof c.errorCodeSchema>, checked.failure.message);
    const originalAuth = c.authContextSchema.safeParse(raw.auth);
    if (!originalAuth.success) return fail(requestId, 'INVALID_INPUT', 'INVALID_INPUT', 'Invalid original commit auth');
    if (originalAuth.data.principal_id !== this.auth.principal_id || originalAuth.data.actor_type !== this.auth.actor_type)
      return fail(requestId, 'FORBIDDEN', 'FORBIDDEN', 'Commit actor differs from trusted runtime');
    const normalized = c.commitMemoryInputSchema.safeParse({ ...raw, auth: checked.header.auth });
    if (!normalized.success) return fail(requestId, 'INVALID_INPUT', 'INVALID_INPUT', 'Invalid original commit payload');
    return this.inCompanyDecision(checked.header.subject.id, async () => {
      const recorded = await this.storage.hasRecordedMemoryOperation({ ...checked.header, operation_id: normalized.data.operation_id });
      if (recorded.status === 'PARTIAL') return fail(requestId, 'ERROR', 'INCONSISTENT_STORAGE', 'Recorded operation lookup was incomplete');
      if (recorded.status !== 'OK') return fail(requestId, recorded.status, recorded.error.code, recorded.error.message);
      return this.storage.commitMemory(normalized.data);
    });
  }
}
