/**
 * MemoryExtraction.extractCandidates 正式实现。
 * 入口顺序：最小请求头 → User 拒绝 (UNSUPPORTED_SUBJECT) → 可信授权 (FORBIDDEN) → 完整 Schema (INVALID_INPUT)。
 * 业务流程：resolveSources 真实来源校验 → 证据分批 → LLM 结构化提取 → 候选级质量校验/有限重试/单条过滤 → 批内去重归并 → 校验封套输出。
 * 提取不写入正式记忆库，不执行更新决策，不伪造模型成功结果。
 */
import type { CandidateMemory } from '../domain/memory.js';
import {
  extractCandidatesInputSchema,
  extractCandidatesResultSchema,
  type ExtractCandidatesInput,
  type ExtractCandidatesResult,
} from '../domain/operations.js';
import type { MemoryExtraction, MemoryStorage } from '../domain/ports.js';
import {
  authContextSchema,
  idSchema,
  subjectSchema,
  type SourceRef,
} from '../domain/primitives.js';
import {
  ChatProviderUnavailableError,
  type ChatCompletionProvider,
} from '../providers/llm-chat.js';
import {
  ExtractionValidationError,
  parseAndAdaptExtractionBatch,
  sourceRefKey,
} from './adapter.js';
import { deduplicateAndMergeCandidates } from './dedup.js';
import {
  buildExtractionUserPrompt,
  loadSystemPromptFromFile,
  partitionEvidencesIntoBatches,
  type EvidenceBatchOptions,
  type SourceEvidence,
} from './prompt-builder.js';

export interface MemoryExtractorOptions {
  storage: Pick<MemoryStorage, 'resolveSources'>;
  chatProvider: ChatCompletionProvider | null;
  systemPrompt?: string;
  companyName?: string;
  maxRetries?: number;
  batchOptions?: EvidenceBatchOptions;
  idGenerator?: () => string;
}

type ExtractionFailure = {
  source_ref: SourceRef;
  stage: 'read' | 'model' | 'schema' | 'evidence';
  reason: string;
  retryable: boolean;
};

function deduplicateFailures(failures: readonly ExtractionFailure[]): ExtractionFailure[] {
  const seen = new Set<string>();
  const unique: ExtractionFailure[] = [];
  for (const item of failures) {
    const key = `${sourceRefKey(item.source_ref)}|${item.stage}|${item.reason}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  return unique;
}

function summarizeErrorCode(
  failures: readonly ExtractionFailure[],
): { code: 'MODEL_UNAVAILABLE' | 'SOURCE_UNAVAILABLE' | 'INTERNAL_ERROR'; retryable: boolean } {
  const modelFailure = failures.find((f) => f.stage === 'model');
  if (modelFailure) {
    return { code: 'MODEL_UNAVAILABLE', retryable: modelFailure.retryable };
  }
  const readFailure = failures.find((f) => f.stage === 'read');
  if (readFailure) {
    return { code: 'SOURCE_UNAVAILABLE', retryable: readFailure.retryable };
  }
  return { code: 'INTERNAL_ERROR', retryable: failures.some((f) => f.retryable) };
}

export class DefaultMemoryExtraction implements MemoryExtraction {
  private readonly storage: Pick<MemoryStorage, 'resolveSources'>;
  private readonly chatProvider: ChatCompletionProvider | null;
  private readonly systemPrompt: string;
  private readonly companyName: string | undefined;
  private readonly maxRetries: number;
  private readonly batchOptions: EvidenceBatchOptions | undefined;
  private readonly idGenerator: (() => string) | undefined;

  constructor(options: MemoryExtractorOptions) {
    const prompt = options.systemPrompt ?? loadSystemPromptFromFile();
    if (!prompt.trim()) {
      throw new Error('systemPrompt cannot be empty');
    }
    const maxRetries = options.maxRetries ?? 1;
    if (!Number.isInteger(maxRetries) || maxRetries < 0) {
      throw new Error('maxRetries must be a non-negative integer');
    }
    this.storage = options.storage;
    this.chatProvider = options.chatProvider;
    this.systemPrompt = prompt;
    this.companyName = options.companyName;
    this.maxRetries = maxRetries;
    this.batchOptions = options.batchOptions;
    this.idGenerator = options.idGenerator;
  }

  async extractCandidates(input: ExtractCandidatesInput): Promise<ExtractCandidatesResult> {
    // 1. 最小请求头校验 → 2. User 拒绝 → 3. 授权校验 → 4. 完整 Schema 校验
    const raw = input as Record<string, unknown> | null | undefined;
    const reqIdCheck = idSchema.safeParse(raw?.request_id);
    const requestId = reqIdCheck.success ? reqIdCheck.data : 'invalid_request';

    const subjectCheck = subjectSchema.safeParse(raw?.subject);
    if (!reqIdCheck.success || !subjectCheck.success) {
      return {
        request_id: requestId,
        status: 'INVALID_INPUT',
        error: { code: 'INVALID_INPUT', message: 'Invalid request_id or subject header', retryable: false },
      };
    }

    if (subjectCheck.data.type === 'user') {
      return {
        request_id: requestId,
        status: 'UNSUPPORTED_SUBJECT',
        error: {
          code: 'UNSUPPORTED_SUBJECT',
          message: 'User subject is not supported in current version',
          retryable: false,
        },
      };
    }

    const authCheck = authContextSchema.safeParse(raw?.auth);
    if (
      !authCheck.success ||
      !authCheck.data.authorized_company_ids.includes(subjectCheck.data.id) ||
      !authCheck.data.capabilities.includes('read')
    ) {
      return {
        request_id: requestId,
        status: 'FORBIDDEN',
        error: {
          code: 'FORBIDDEN',
          message: 'Principal lacks read authorization for target company',
          retryable: false,
        },
      };
    }

    const fullInput = extractCandidatesInputSchema.safeParse(input);
    if (!fullInput.success) {
      return {
        request_id: requestId,
        status: 'INVALID_INPUT',
        error: {
          code: 'INVALID_INPUT',
          message: fullInput.error.issues.map((i) => i.message).join('; '),
          retryable: false,
        },
      };
    }

    const validInput = fullInput.data;
    const companyId = validInput.subject.id;

    // 5. 去重请求来源并通过 Storage 端口解析真实来源内容（验证企业归属与白名单）
    const uniqueRequestedRefs: SourceRef[] = [];
    const requestedRefKeys = new Set<string>();
    for (const ref of validInput.source_refs) {
      const key = sourceRefKey(ref);
      if (!requestedRefKeys.has(key)) {
        requestedRefKeys.add(key);
        uniqueRequestedRefs.push(ref);
      }
    }

    let resolved: Awaited<ReturnType<Pick<MemoryStorage, 'resolveSources'>['resolveSources']>>;
    try {
      resolved = await this.storage.resolveSources({
        request_id: validInput.request_id,
        subject: validInput.subject,
        auth: validInput.auth,
        source_refs: uniqueRequestedRefs,
        as_of: null,
      });
    } catch (error) {
      return extractCandidatesResultSchema.parse({
        request_id: requestId,
        status: 'ERROR',
        error: {
          code: 'INCONSISTENT_STORAGE',
          message: `Failed to resolve sources: ${error instanceof Error ? error.message : String(error)}`,
          retryable: false,
        },
      });
    }

    if (resolved.status !== 'OK' && resolved.status !== 'PARTIAL') {
      if (
        resolved.status === 'INVALID_INPUT' ||
        resolved.status === 'FORBIDDEN' ||
        resolved.status === 'UNSUPPORTED_SUBJECT'
      ) {
        return extractCandidatesResultSchema.parse({
          request_id: requestId,
          status: resolved.status,
          error: {
            code: resolved.status,
            message: resolved.error.message,
            retryable: false,
          },
        });
      }
      return extractCandidatesResultSchema.parse({
        request_id: requestId,
        status: 'ERROR',
        error: {
          code: resolved.status === 'NO_MATCH' ? 'SOURCE_UNAVAILABLE' : resolved.error.code,
          message: `Failed to resolve sources: ${resolved.error.message}`,
          retryable: resolved.error.retryable,
        },
      });
    }

    const evidences: SourceEvidence[] = [];
    const seenEvidenceKeys = new Set<string>();
    const failures: ExtractionFailure[] = [];

    for (const item of resolved.data.sources) {
      if (item.status === 'FOUND') {
        const key = sourceRefKey(item.evidence.ref);
        if (!requestedRefKeys.has(key)) {
          failures.push({
            source_ref: item.evidence.ref,
            stage: 'evidence',
            reason: 'Resolved source was not requested in input source_refs',
            retryable: false,
          });
          continue;
        }
        if (item.evidence.company_id !== companyId) {
          failures.push({
            source_ref: item.evidence.ref,
            stage: 'evidence',
            reason: 'Resolved source belongs to a different company',
            retryable: false,
          });
          continue;
        }
        if (!seenEvidenceKeys.has(key)) {
          seenEvidenceKeys.add(key);
          evidences.push(item.evidence);
        }
      } else {
        failures.push({
          source_ref: item.ref,
          stage: 'read',
          reason: item.reason,
          retryable: false,
        });
      }
    }

    if (evidences.length === 0) {
      return extractCandidatesResultSchema.parse({
        request_id: requestId,
        status: 'ERROR',
        error: {
          code: 'SOURCE_UNAVAILABLE',
          message: 'No valid sources available for extraction',
          retryable: false,
        },
      });
    }

    if (!this.chatProvider) {
      return extractCandidatesResultSchema.parse({
        request_id: requestId,
        status: 'ERROR',
        error: {
          code: 'MODEL_UNAVAILABLE',
          message: 'Chat completion provider is not configured',
          retryable: false,
        },
      });
    }

    // 6. 分批调用 LLM 提取，执行候选级质量校验、有限重试与单条异常隔离
    const batches = partitionEvidencesIntoBatches(evidences, this.batchOptions);
    const collectedCandidates: CandidateMemory[] = [];

    for (let batchIndex = 0; batchIndex < batches.length; batchIndex++) {
      const batch = batches[batchIndex]!;
      const batchRefs = batch.map((e) => e.ref);
      let retryFeedback: string | undefined;
      let batchDone = false;
      let lastError: unknown;

      for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
        try {
          const userPrompt = buildExtractionUserPrompt({
            companyId,
            ...(this.companyName ? { companyName: this.companyName } : {}),
            evidences: batch,
            batchIndex,
            batchTotal: batches.length,
            ...(retryFeedback ? { retryFeedback } : {}),
          });

          const rawText = await this.chatProvider.complete({
            messages: [
              { role: 'system', content: this.systemPrompt },
              { role: 'user', content: userPrompt },
            ],
            temperature: 0,
            jsonMode: true,
          });

          const adapted = parseAndAdaptExtractionBatch({
            rawText,
            companyId,
            allowedSourceRefs: batchRefs,
            ...(this.idGenerator ? { idGenerator: this.idGenerator } : {}),
          });

          if (adapted.dropped.length > 0 && attempt < this.maxRetries) {
            retryFeedback = adapted.dropped.map((d) => `- ${d.reason}`).join('\n');
            continue;
          }

          collectedCandidates.push(...adapted.candidates);
          for (const dropped of adapted.dropped) {
            for (const ref of dropped.affectedSourceRefs) {
              failures.push({
                source_ref: ref,
                stage: dropped.stage,
                reason: dropped.reason,
                retryable: false,
              });
            }
          }
          batchDone = true;
          break;
        } catch (error) {
          lastError = error;
          if (error instanceof ChatProviderUnavailableError) {
            if (!error.retryable || attempt === this.maxRetries) break;
            continue;
          }
          if (error instanceof ExtractionValidationError) {
            retryFeedback = error.message;
            if (attempt === this.maxRetries) break;
            continue;
          }
          break;
        }
      }

      if (!batchDone) {
        let stage: ExtractionFailure['stage'] = 'schema';
        let retryable = false;
        if (lastError instanceof ChatProviderUnavailableError) {
          stage = 'model';
          retryable = lastError.retryable;
        } else if (lastError instanceof ExtractionValidationError) {
          stage = lastError.stage;
        }
        const reason = lastError instanceof Error ? lastError.message : 'Batch extraction failed';
        for (const ref of batchRefs) {
          failures.push({ source_ref: ref, stage, reason, retryable });
        }
      }
    }

    // 7. 批内/跨批候选去重与归并（同步重排 [Sn]）
    const { candidates } = deduplicateAndMergeCandidates(collectedCandidates);
    const uniqueFailures = deduplicateFailures(failures);

    // 8. 忠实封装并返回冻结 1.3.0 Extraction 结果
    if (uniqueFailures.length === 0) {
      return extractCandidatesResultSchema.parse({
        request_id: requestId,
        status: 'OK',
        data: { candidates, failures: [] },
      });
    }

    const { code, retryable } = summarizeErrorCode(uniqueFailures);
    if (candidates.length > 0) {
      return extractCandidatesResultSchema.parse({
        request_id: requestId,
        status: 'PARTIAL',
        data: { candidates, failures: uniqueFailures },
        error: {
          code,
          message: `Extraction completed with ${uniqueFailures.length} source/candidate failure(s)`,
          retryable,
        },
      });
    }

    return extractCandidatesResultSchema.parse({
      request_id: requestId,
      status: 'ERROR',
      error: {
        code,
        message: uniqueFailures.map((f) => f.reason).join('; '),
        retryable,
      },
    });
  }
}
