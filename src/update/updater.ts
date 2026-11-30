/**
 * MemoryUpdate.proposeUpdate 正式实现。
 * 入口顺序严格对齐冻结 1.3.0 协议：
 *   1. 最小请求头校验 → INVALID_INPUT
 *   2. User 主体拒绝 → UNSUPPORTED_SUBJECT
 *   3. 可信授权校验（目标公司 + read 能力）→ FORBIDDEN
 *   4. 完整 proposeUpdateInputSchema 校验（拦截 retrieval PARTIAL/ERROR 及跨公司数据）→ INVALID_INPUT
 * 业务流程：检索完整性评估 → 构建防注入比较上下文 → 调用 ChatCompletionProvider →
 * 确定性校验/脱敏重试/unresolved 保护 → 经 proposeUpdateResultSchema 兜底输出。
 * 本模块仅输出 UpdateProposal，绝不直接写入 SQLite/Markdown 或调用 commitMemory。
 */
import { z } from 'zod';
import {
  proposeUpdateInputSchema,
  proposeUpdateResultSchema,
  type ProposeUpdateInput,
  type ProposeUpdateResult,
} from '../domain/operations.js';
import type { MemoryUpdate } from '../domain/ports.js';
import { authContextSchema, idSchema, subjectSchema } from '../domain/primitives.js';
import {
  ChatProviderUnavailableError,
  type ChatCompletionProvider,
} from '../providers/llm-chat.js';
import { parseAndAdaptUpdateDecision, UpdateValidationError } from './adapter.js';
import {
  assessRetrievalCompleteness,
  buildUpdateUserPrompt,
  loadUpdateSystemPromptFromFile,
} from './prompt-builder.js';

export interface MemoryUpdaterOptions {
  chatProvider: ChatCompletionProvider | null;
  systemPrompt?: string;
  companyName?: string;
  maxRetries?: number;
}

const requestHeaderSchema = z
  .object({
    request_id: idSchema,
    subject: subjectSchema,
  })
  .passthrough();

function nonEmptyErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error) {
    const trimmed = error.message.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return fallback;
}

export class DefaultMemoryUpdate implements MemoryUpdate {
  private readonly chatProvider: ChatCompletionProvider | null;
  private readonly systemPrompt: string;
  private readonly companyName: string | undefined;
  private readonly maxRetries: number;

  constructor(options: MemoryUpdaterOptions) {
    const prompt = options.systemPrompt ?? loadUpdateSystemPromptFromFile();
    if (!prompt.trim()) {
      throw new Error('systemPrompt cannot be empty');
    }
    const maxRetries = options.maxRetries ?? 1;
    if (!Number.isInteger(maxRetries) || maxRetries < 0) {
      throw new Error('maxRetries must be a non-negative integer');
    }
    this.chatProvider = options.chatProvider;
    this.systemPrompt = prompt;
    this.companyName = options.companyName;
    this.maxRetries = maxRetries;
  }

  async proposeUpdate(input: ProposeUpdateInput): Promise<ProposeUpdateResult> {
    // 1. 最小请求头校验
    const headerCheck = requestHeaderSchema.safeParse(input);
    if (!headerCheck.success) {
      const fallbackReqId =
        input && typeof input === 'object' && !Array.isArray(input)
          ? idSchema.safeParse((input as Record<string, unknown>).request_id)
          : { success: false as const };
      return proposeUpdateResultSchema.parse({
        request_id: fallbackReqId.success ? fallbackReqId.data : 'invalid_request',
        status: 'INVALID_INPUT',
        error: {
          code: 'INVALID_INPUT',
          message: 'Invalid request_id or subject header',
          retryable: false,
        },
      });
    }

    const header = headerCheck.data;
    const requestId = header.request_id;

    // 2. User 主体拒绝
    if (header.subject.type === 'user') {
      return proposeUpdateResultSchema.parse({
        request_id: requestId,
        status: 'UNSUPPORTED_SUBJECT',
        error: {
          code: 'UNSUPPORTED_SUBJECT',
          message: 'User subject is not supported in current version',
          retryable: false,
        },
      });
    }

    // 3. 可信授权校验（只读决策分析要求目标公司授权 + read 能力；最终写入权限由 Storage.commitMemory 校验）
    const authCheck = authContextSchema.safeParse((header as Record<string, unknown>).auth);
    if (
      !authCheck.success ||
      !authCheck.data.authorized_company_ids.includes(header.subject.id) ||
      !authCheck.data.capabilities.includes('read')
    ) {
      return proposeUpdateResultSchema.parse({
        request_id: requestId,
        status: 'FORBIDDEN',
        error: {
          code: 'FORBIDDEN',
          message: 'Principal lacks read authorization for target company',
          retryable: false,
        },
      });
    }

    // 4. 完整 Schema 校验（包含 retrieval.status 仅限 OK/NO_MATCH 与同企业校验）
    const fullInput = proposeUpdateInputSchema.safeParse(input);
    if (!fullInput.success) {
      return proposeUpdateResultSchema.parse({
        request_id: requestId,
        status: 'INVALID_INPUT',
        error: {
          code: 'INVALID_INPUT',
          message: fullInput.error.issues.map((i) => i.message).join('; '),
          retryable: false,
        },
      });
    }

    const validInput = fullInput.data;
    const companyId = validInput.subject.id;

    // 4b. 校验 retrieval.data.hits 中 memory_id 唯一，防止重复 ID 导致版本与 [Sn] 映射错位
    const rawHits =
      validInput.retrieval.status === 'OK' || validInput.retrieval.status === 'NO_MATCH'
        ? (validInput.retrieval.data?.hits ?? [])
        : [];
    const hitIdSet = new Set(rawHits.map((h) => h.metadata.memory_id));
    if (hitIdSet.size !== rawHits.length) {
      return proposeUpdateResultSchema.parse({
        request_id: requestId,
        status: 'INVALID_INPUT',
        error: {
          code: 'INVALID_INPUT',
          message: 'Duplicate memory_id in retrieval.data.hits is not allowed',
          retryable: false,
        },
      });
    }

    // 4c. 校验上游传入的 candidate.related_memory_ids 必须全部存在于本次已授权的同企业检索 hits 中，
    // 防止未验证/不存在/跨企业关联 ID 穿透到 UpdateProposal 后在 Storage.commitMemory 落盘失败
    if (validInput.candidate.related_memory_ids.some((id) => !hitIdSet.has(id))) {
      return proposeUpdateResultSchema.parse({
        request_id: requestId,
        status: 'INVALID_INPUT',
        error: {
          code: 'INVALID_INPUT',
          message:
            'candidate.related_memory_ids must only reference memory_ids verified in retrieval.data.hits',
          retryable: false,
        },
      });
    }

    // 5. 未配置模型时明确返回 MODEL_UNAVAILABLE，绝不伪造更新决策
    if (!this.chatProvider) {
      return proposeUpdateResultSchema.parse({
        request_id: requestId,
        status: 'ERROR',
        error: {
          code: 'MODEL_UNAVAILABLE',
          message: 'Chat completion provider is not configured',
          retryable: false,
        },
      });
    }

    // 6. 评估检索覆盖完整性：降级/截断且无候选命中时，禁止进入 ADD，直接返回 UNRESOLVED
    const completeness = assessRetrievalCompleteness(validInput.retrieval);
    if (completeness.candidateCountContradiction) {
      return proposeUpdateResultSchema.parse({ request_id: requestId, status: 'ERROR', error: { code: 'INTERNAL_ERROR', message: 'UNRESOLVED: Full Update comparison candidate count contradicts the unique verified hits; re-retrieval required', retryable: false } });
    }
    const hitCount =
      validInput.retrieval.status === 'OK' || validInput.retrieval.status === 'NO_MATCH'
        ? (validInput.retrieval.data?.hits.length ?? 0)
        : 0;

    if (
      (completeness.retrievalStatus === 'degraded' || completeness.candidatePoolTruncated) &&
      hitCount === 0
    ) {
      const detail =
        completeness.degradationReasons.join('; ') || 'retrieval coverage insufficient';
      return proposeUpdateResultSchema.parse({
        request_id: requestId,
        status: 'ERROR',
        error: {
          code: 'INTERNAL_ERROR',
          message: `UNRESOLVED: Retrieval coverage is degraded or truncated with zero candidate hits (${detail}); manual review or complete re-retrieval required before proposing ADD`,
          retryable: false,
        },
      });
    }

    // 7. 调用 LLM 关系判断与内容融合，执行脱敏重试与确定性适配
    let retryFeedback: string | undefined;
    let lastError: {
      code: 'MODEL_UNAVAILABLE' | 'INTERNAL_ERROR';
      message: string;
      retryable: boolean;
    } | null = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const userPrompt = buildUpdateUserPrompt({
        companyId,
        ...(this.companyName ? { companyName: this.companyName } : {}),
        candidate: validInput.candidate,
        retrieval: validInput.retrieval,
        completeness,
        ...(retryFeedback ? { retryFeedback } : {}),
      });

      let rawText: string;
      try {
        const response: unknown = await this.chatProvider.complete({
          messages: [
            { role: 'system', content: this.systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          temperature: 0,
          jsonMode: true,
        });
        if (typeof response !== 'string' || response.trim().length === 0) {
          throw new ChatProviderUnavailableError(
            'Chat completion provider returned non-string or empty content',
            { retryable: false },
          );
        }
        rawText = response;
      } catch (error) {
        const isKnownProviderErr = error instanceof ChatProviderUnavailableError;
        const retryable = isKnownProviderErr ? error.retryable : false;
        lastError = {
          code: 'MODEL_UNAVAILABLE',
          message: nonEmptyErrorMessage(error, 'Model invocation failed'),
          retryable,
        };
        if (!retryable || attempt === this.maxRetries) break;
        continue;
      }

      try {
        const outcome = parseAndAdaptUpdateDecision({
          rawText,
          candidate: validInput.candidate,
          retrieval: validInput.retrieval,
          completeness,
        });

        if (outcome.kind === 'unresolved') {
          return proposeUpdateResultSchema.parse({
            request_id: requestId,
            status: 'ERROR',
            error: {
              code: 'INTERNAL_ERROR',
              message: `UNRESOLVED: ${outcome.reason}`,
              retryable: false,
            },
          });
        }

        return proposeUpdateResultSchema.parse({
          request_id: requestId,
          status: 'OK',
          data: { proposal: outcome.proposal },
        });
      } catch (error) {
        if (error instanceof UpdateValidationError) {
          lastError = {
            code: 'INTERNAL_ERROR',
            message: nonEmptyErrorMessage(error, 'Update decision validation failed'),
            retryable: false,
          };
          retryFeedback = error.sanitizedFeedback;
          if (attempt === this.maxRetries) break;
          continue;
        }
        lastError = {
          code: 'INTERNAL_ERROR',
          message: nonEmptyErrorMessage(error, 'Unexpected update validation error'),
          retryable: false,
        };
        break;
      }
    }

    const finalError = lastError ?? {
      code: 'INTERNAL_ERROR' as const,
      message: 'Memory update decision failed',
      retryable: false,
    };

    return proposeUpdateResultSchema.parse({
      request_id: requestId,
      status: 'ERROR',
      error: finalError,
    });
  }
}
