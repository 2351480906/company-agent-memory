/**
 * CompanyProfile 正式实现（getCompanyProfile + generateCompanySynthesis）。
 * - 入口顺序：最小请求头 → User 拒绝 (UNSUPPORTED_SUBJECT) → 可信授权 (FORBIDDEN) → 完整 Schema (INVALID_INPUT)。
 * - getCompanyProfile：默认纯确定性模板渲染前五类有效记忆总览（profile.md），不调用 LLM。
 * - generateCompanySynthesis：基于前五类正式记忆按需调用 LLM 生成第六类企业综合观察，严格校验引用白名单。
 * - 两个方法均严格只读，绝不写入 memories / memory_events，不修改风险或核验状态。
 */
import { z } from 'zod';
import {
  companyProfileResultSchema,
  companySynthesisResultSchema,
  generateCompanySynthesisInputSchema,
  getCompanyProfileInputSchema,
  retrievalResultSchema,
  type CompanyProfileResult,
  type CompanySynthesisResult,
  type GenerateCompanySynthesisInput,
  type GetCompanyProfileInput,
  type RetrievalFilter,
  type RetrievalResult,
} from '../domain/operations.js';
import type { CompanyProfile, MemoryRetrieval } from '../domain/ports.js';
import {
  authContextSchema,
  errorCodeSchema,
  idSchema,
  subjectSchema,
} from '../domain/primitives.js';
import {
  ChatProviderUnavailableError,
  type ChatCompletionProvider,
} from '../providers/llm-chat.js';
import { renderCompanyProfile } from './profile-renderer.js';
import { SynthesisValidationError, parseAndAdaptSynthesis } from './synthesis-adapter.js';
import {
  buildSynthesisUserPrompt,
  loadSynthesisSystemPromptFromFile,
} from './synthesis-prompt-builder.js';

export type CompanyNameResolver = (
  companyId: string,
) => string | undefined | Promise<string | undefined>;

export interface CompanyProfileServiceOptions {
  retrieval: Pick<MemoryRetrieval, 'retrieveForRead'>;
  chatProvider?: ChatCompletionProvider | null;
  synthesisSystemPrompt?: string;
  /** 按 company_id 绑定的企业名称映射，杜绝多企业实例名称错配。 */
  companyNames?: Readonly<Record<string, string>>;
  /** 可选可信企业名称查询器（优先于 companyNames）。 */
  resolveCompanyName?: CompanyNameResolver;
  maxRetries?: number;
  now?: () => Date;
}

const requestHeaderSchema = z
  .object({
    request_id: idSchema,
    subject: subjectSchema,
  })
  .passthrough();

function buildReadFilter(
  companyId: string,
  asOf: string | null,
  readScope: 'profile' | 'synthesis',
): RetrievalFilter {
  return {
    mode: 'read',
    company_id: companyId,
    query_text: '',
    hard_filters: { company_id: companyId },
    conditional_filters: { lifecycle_status: ['active'] },
    soft_filters: {},
    condition_origins: [{ field: 'lifecycle_status', origin: 'rule', explicit: false }],
    as_of: asOf,
    read_scope: readScope,
  };
}

export class DefaultCompanyProfile implements CompanyProfile {
  private readonly retrieval: Pick<MemoryRetrieval, 'retrieveForRead'>;
  private readonly chatProvider: ChatCompletionProvider | null;
  private readonly synthesisSystemPrompt: string | undefined;
  private readonly companyNames: Readonly<Record<string, string>> | undefined;
  private readonly resolveCompanyName: CompanyNameResolver | undefined;
  private readonly maxRetries: number;
  private readonly now: () => Date;

  constructor(options: CompanyProfileServiceOptions) {
    const maxRetries = options.maxRetries ?? 1;
    if (!Number.isInteger(maxRetries) || maxRetries < 0) {
      throw new Error('maxRetries must be a non-negative integer');
    }
    if (options.synthesisSystemPrompt !== undefined && !options.synthesisSystemPrompt.trim()) {
      throw new Error('synthesisSystemPrompt cannot be empty');
    }
    this.retrieval = options.retrieval;
    this.chatProvider = options.chatProvider ?? null;
    this.synthesisSystemPrompt = options.synthesisSystemPrompt;
    this.companyNames = options.companyNames;
    this.resolveCompanyName = options.resolveCompanyName;
    this.maxRetries = maxRetries;
    this.now = options.now ?? (() => new Date());
  }

  private async lookupCompanyName(companyId: string): Promise<string | undefined> {
    if (this.resolveCompanyName) {
      try {
        const resolved = await this.resolveCompanyName(companyId);
        if (typeof resolved === 'string' && resolved.trim()) return resolved.trim();
      } catch {
        // 企业展示名称解析失败不影响主流程，回退到静态映射或 companyId
      }
    }
    if (this.companyNames && Object.prototype.hasOwnProperty.call(this.companyNames, companyId)) {
      const mapped = this.companyNames[companyId];
      if (typeof mapped === 'string' && mapped.trim()) return mapped.trim();
    }
    return undefined;
  }

  private checkEntrance<T extends z.ZodType>(
    raw: unknown,
    fullSchema: T,
  ):
    | { ok: true; input: z.infer<T>; requestId: string; companyId: string }
    | {
        ok: false;
        requestId: string;
        status: 'INVALID_INPUT' | 'UNSUPPORTED_SUBJECT' | 'FORBIDDEN';
        message: string;
      } {
    const headerCheck = requestHeaderSchema.safeParse(raw);
    if (!headerCheck.success) {
      const fallbackReqId =
        raw && typeof raw === 'object' && !Array.isArray(raw)
          ? idSchema.safeParse((raw as Record<string, unknown>).request_id)
          : { success: false as const };
      return {
        ok: false,
        requestId: fallbackReqId.success ? fallbackReqId.data : 'invalid_request',
        status: 'INVALID_INPUT',
        message: 'Invalid request_id or subject header',
      };
    }

    const header = headerCheck.data;
    const requestId = header.request_id;
    if (header.subject.type === 'user') {
      return {
        ok: false,
        requestId,
        status: 'UNSUPPORTED_SUBJECT',
        message: 'User subject is not supported in current version',
      };
    }

    const authCheck = authContextSchema.safeParse((header as Record<string, unknown>).auth);
    if (
      !authCheck.success ||
      !authCheck.data.authorized_company_ids.includes(header.subject.id) ||
      !authCheck.data.capabilities.includes('read')
    ) {
      return {
        ok: false,
        requestId,
        status: 'FORBIDDEN',
        message: 'Principal lacks read authorization for target company',
      };
    }

    const parsed = fullSchema.safeParse(raw);
    if (!parsed.success) {
      return {
        ok: false,
        requestId,
        status: 'INVALID_INPUT',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      };
    }

    return { ok: true, input: parsed.data, requestId, companyId: header.subject.id };
  }

  private async fetchAuthorizedMemories(params: {
    requestId: string;
    subject: { type: 'company'; id: string };
    auth: z.infer<typeof authContextSchema>;
    asOf: string | null;
    scope: 'profile' | 'synthesis';
  }): Promise<
    | { ok: true; retrieval: Extract<RetrievalResult, { status: 'OK' | 'PARTIAL' | 'NO_MATCH' }> }
    | {
        ok: false;
        status: 'INVALID_INPUT' | 'UNSUPPORTED_SUBJECT' | 'FORBIDDEN' | 'ERROR';
        code: z.infer<typeof errorCodeSchema>;
        message: string;
        retryable: boolean;
      }
  > {
    let rawResult: unknown;
    try {
      rawResult = await this.retrieval.retrieveForRead({
        request_id: params.requestId,
        subject: params.subject,
        auth: params.auth,
        filter: buildReadFilter(params.subject.id, params.asOf, params.scope),
      });
    } catch (error) {
      return {
        ok: false,
        status: 'ERROR',
        code: 'INCONSISTENT_STORAGE',
        message: `Retrieval failed: ${error instanceof Error ? error.message : String(error)}`,
        retryable: false,
      };
    }

    const checked = retrievalResultSchema.safeParse(rawResult);
    if (!checked.success) {
      return {
        ok: false,
        status: 'ERROR',
        code: 'INCONSISTENT_STORAGE',
        message: 'Retrieval returned an invalid contract envelope',
        retryable: false,
      };
    }

    const result = checked.data;
    if (result.request_id !== params.requestId) {
      return {
        ok: false,
        status: 'ERROR',
        code: 'INCONSISTENT_STORAGE',
        message: 'Retrieval returned a mismatched request_id',
        retryable: false,
      };
    }

    if (result.status !== 'OK' && result.status !== 'PARTIAL' && result.status !== 'NO_MATCH') {
      return {
        ok: false,
        status: result.status,
        code: result.error.code,
        message: result.error.message,
        retryable: result.error.retryable,
      };
    }

    if (result.data) {
      const seenMemoryIds = new Set<string>();
      for (const hit of result.data.hits) {
        if (hit.metadata.company_id !== params.subject.id) {
          return {
            ok: false,
            status: 'ERROR',
            code: 'INCONSISTENT_STORAGE',
            message: 'Retrieval returned cross-company memory hit',
            retryable: false,
          };
        }
        if (seenMemoryIds.has(hit.metadata.memory_id)) {
          return {
            ok: false,
            status: 'ERROR',
            code: 'INCONSISTENT_STORAGE',
            message: 'Retrieval returned duplicate or multi-version hits for the same memory_id',
            retryable: false,
          };
        }
        seenMemoryIds.add(hit.metadata.memory_id);
      }
    }

    return { ok: true, retrieval: result };
  }

  async getCompanyProfile(input: GetCompanyProfileInput): Promise<CompanyProfileResult> {
    const gate = this.checkEntrance(input, getCompanyProfileInputSchema);
    if (!gate.ok) {
      return companyProfileResultSchema.parse({
        request_id: gate.requestId,
        status: gate.status,
        error: { code: gate.status, message: gate.message, retryable: false },
      });
    }

    const { input: validInput, requestId, companyId } = gate;
    const fetched = await this.fetchAuthorizedMemories({
      requestId,
      subject: { type: 'company', id: companyId },
      auth: validInput.auth,
      asOf: validInput.as_of,
      scope: 'profile',
    });

    if (!fetched.ok) {
      return companyProfileResultSchema.parse({
        request_id: requestId,
        status: fetched.status,
        error: {
          code: fetched.code,
          message: fetched.message,
          retryable: fetched.retryable,
        },
      });
    }

    const retrieval = fetched.retrieval;
    const hits = retrieval.data?.hits ?? [];
    const warnings = retrieval.data?.diagnostics.warnings ?? [];
    const generatedAt = this.now().toISOString();
    const companyName = await this.lookupCompanyName(companyId);

    const rendered = renderCompanyProfile({
      companyId,
      ...(companyName ? { companyName } : {}),
      generatedAt,
      asOf: validInput.as_of,
      hits,
      extraGaps: retrieval.status === 'PARTIAL' ? warnings : [],
    });

    const data = {
      company_id: companyId,
      generated_at: generatedAt,
      as_of: validInput.as_of,
      source_memories: rendered.source_memories,
      body: rendered.body,
      information_gaps: rendered.information_gaps,
      stale: false,
    };

    if (retrieval.status === 'PARTIAL') {
      return companyProfileResultSchema.parse({
        request_id: requestId,
        status: 'PARTIAL',
        data,
        error: retrieval.error,
      });
    }

    return companyProfileResultSchema.parse({
      request_id: requestId,
      status: 'OK',
      data,
    });
  }

  async generateCompanySynthesis(
    input: GenerateCompanySynthesisInput,
  ): Promise<CompanySynthesisResult> {
    const gate = this.checkEntrance(input, generateCompanySynthesisInputSchema);
    if (!gate.ok) {
      return companySynthesisResultSchema.parse({
        request_id: gate.requestId,
        status: gate.status,
        error: { code: gate.status, message: gate.message, retryable: false },
      });
    }

    const { input: validInput, requestId, companyId } = gate;
    const fetched = await this.fetchAuthorizedMemories({
      requestId,
      subject: { type: 'company', id: companyId },
      auth: validInput.auth,
      asOf: validInput.as_of,
      scope: 'synthesis',
    });

    if (!fetched.ok) {
      return companySynthesisResultSchema.parse({
        request_id: requestId,
        status: fetched.status,
        error: {
          code: fetched.code,
          message: fetched.message,
          retryable: fetched.retryable,
        },
      });
    }

    const retrieval = fetched.retrieval;
    const activeHits = (retrieval.data?.hits ?? []).filter(
      (hit) => hit.metadata.lifecycle_status === 'active',
    );

    if (retrieval.status === 'NO_MATCH') {
      return companySynthesisResultSchema.parse({
        request_id: requestId,
        status: 'NO_MATCH',
        error: {
          code: 'NO_MATCH',
          message: 'No active formal memories available for company synthesis',
          retryable: false,
        },
      });
    }

    if (activeHits.length === 0) {
      if (retrieval.status === 'PARTIAL') {
        // PARTIAL 零有效命中不得伪装成完整检索的 NO_MATCH，保留不完整原因返回 ERROR
        return companySynthesisResultSchema.parse({
          request_id: requestId,
          status: 'ERROR',
          error: {
            code: retrieval.error.code,
            message: `Incomplete retrieval yielded no usable active memories for synthesis: ${retrieval.error.message}`,
            retryable: retrieval.error.retryable,
          },
        });
      }
      return companySynthesisResultSchema.parse({
        request_id: requestId,
        status: 'NO_MATCH',
        error: {
          code: 'NO_MATCH',
          message: 'No active formal memories available for company synthesis',
          retryable: false,
        },
      });
    }

    if (!this.chatProvider) {
      return companySynthesisResultSchema.parse({
        request_id: requestId,
        status: 'ERROR',
        error: {
          code: 'MODEL_UNAVAILABLE',
          message: 'Chat completion provider is not configured for company synthesis',
          retryable: false,
        },
      });
    }

    let systemPrompt: string;
    try {
      systemPrompt = this.synthesisSystemPrompt ?? loadSynthesisSystemPromptFromFile();
    } catch (error) {
      return companySynthesisResultSchema.parse({
        request_id: requestId,
        status: 'ERROR',
        error: {
          code: 'INTERNAL_ERROR',
          message: `Failed to load synthesis prompt: ${error instanceof Error ? error.message : String(error)}`,
          retryable: false,
        },
      });
    }

    const retrievalWarnings = retrieval.status === 'PARTIAL' ? retrieval.data.diagnostics.warnings : [];
    const companyName = await this.lookupCompanyName(companyId);
    let retryFeedback: string | undefined;
    let lastError: { code: 'MODEL_UNAVAILABLE' | 'INTERNAL_ERROR'; message: string; retryable: boolean } | null =
      null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const userPrompt = buildSynthesisUserPrompt({
        companyId,
        ...(companyName ? { companyName } : {}),
        queryText: validInput.query_text,
        asOf: validInput.as_of,
        hits: activeHits,
        ...(retryFeedback ? { retryFeedback } : {}),
      });

      let rawText: string;
      try {
        rawText = await this.chatProvider.complete({
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          temperature: 0,
          jsonMode: true,
        });
      } catch (error) {
        const retryable = error instanceof ChatProviderUnavailableError ? error.retryable : false;
        lastError = {
          code: 'MODEL_UNAVAILABLE',
          message: error instanceof Error ? error.message : 'Model invocation failed',
          retryable,
        };
        if (!retryable || attempt === this.maxRetries) break;
        continue;
      }

      try {
        const adapted = parseAndAdaptSynthesis({
          rawText,
          companyId,
          asOf: validInput.as_of,
          allowedHits: activeHits,
          extraGaps: retrievalWarnings,
        });

        const data = {
          company_id: companyId,
          generated_at: this.now().toISOString(),
          as_of: validInput.as_of,
          source_memories: adapted.source_memories,
          body: adapted.body,
          information_gaps: adapted.information_gaps,
        };

        if (retrieval.status === 'PARTIAL') {
          return companySynthesisResultSchema.parse({
            request_id: requestId,
            status: 'PARTIAL',
            data,
            error: retrieval.error,
          });
        }

        return companySynthesisResultSchema.parse({
          request_id: requestId,
          status: 'OK',
          data,
        });
      } catch (error) {
        if (error instanceof SynthesisValidationError) {
          lastError = {
            code: 'INTERNAL_ERROR',
            message: error.message,
            retryable: false,
          };
          retryFeedback = error.sanitizedFeedback;
          if (attempt === this.maxRetries) break;
          continue;
        }
        lastError = {
          code: 'INTERNAL_ERROR',
          message: error instanceof Error ? error.message : 'Synthesis adaptation failed',
          retryable: false,
        };
        break;
      }
    }

    return companySynthesisResultSchema.parse({
      request_id: requestId,
      status: 'ERROR',
      error: lastError ?? {
        code: 'INTERNAL_ERROR',
        message: 'Company synthesis generation failed',
        retryable: false,
      },
    });
  }
}
