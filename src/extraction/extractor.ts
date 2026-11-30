/**
 * MemoryExtraction.extractCandidates 正式实现。
 * 入口顺序：最小请求头 → User 拒绝 (UNSUPPORTED_SUBJECT) → 可信授权 (FORBIDDEN) → 完整 Schema (INVALID_INPUT)。
 * 业务流程：resolveSources 契约与覆盖完整校验 → 证据分批 → LLM 提取（保留最佳部分结果）→
 * 候选级质量校验/脱敏重试/单条过滤 → 批内去重归并 → 校验封套输出。
 * 提取不写入正式记忆库，不执行更新决策，不伪造模型成功结果。
 */
import { z } from 'zod';
import type { CandidateMemory } from '../domain/memory.js';
import {
  extractCandidatesInputSchema,
  extractCandidatesResultSchema,
  resolveSourcesResultSchema,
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
  type BatchAdaptResult,
} from './adapter.js';
import { deduplicateAndMergeCandidates } from './dedup.js';
import { contextTrustResultSchema, type ContextTrustResult } from '../storage/source-store.js';
import {
  buildExtractionUserPrompt,
  loadSystemPromptFromFile,
  partitionEvidencesIntoBatches,
  type ContextMessageTrustMeta,
  type EvidenceBatchOptions,
  type SourceEvidence,
} from './prompt-builder.js';

export type ContextTrustResolver = (
  refs: readonly SourceRef[],
) => Promise<ReadonlyMap<string, ContextMessageTrustMeta>>;

export interface MemoryExtractorOptions {
  storage: Pick<MemoryStorage, 'resolveSources'> & { resolveContextTrust?: (input: Parameters<MemoryStorage['resolveSources']>[0]) => Promise<ContextTrustResult> };
  chatProvider: ChatCompletionProvider | null;
  systemPrompt?: string;
  companyName?: string;
  maxRetries?: number;
  batchOptions?: EvidenceBatchOptions;
  /**
   * 可选的可信上下文角色解析器：用于在不修改冻结 1.3.0 SourceEvidence 的前提下，
   * 注入 context_message 的 role / source_type / has_backing_sources 并启用 AI 回复确定性拦截。
   */
  resolveContextTrust?: ContextTrustResolver;
  idGenerator?: () => string;
}

type ExtractionFailure = {
  source_ref: SourceRef;
  stage: 'read' | 'model' | 'schema' | 'evidence';
  reason: string;
  retryable: boolean;
};

const requestHeaderSchema = z
  .object({
    request_id: idSchema,
    subject: subjectSchema,
  })
  .passthrough();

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
  const modelFailures = failures.filter((f) => f.stage === 'model');
  if (modelFailures.length > 0) {
    return { code: 'MODEL_UNAVAILABLE', retryable: modelFailures.some((f) => f.retryable) };
  }
  const readFailures = failures.filter((f) => f.stage === 'read');
  if (readFailures.length > 0) {
    return { code: 'SOURCE_UNAVAILABLE', retryable: readFailures.some((f) => f.retryable) };
  }
  return { code: 'INTERNAL_ERROR', retryable: failures.some((f) => f.retryable) };
}

function isBetterPartial(candidate: BatchAdaptResult, current: BatchAdaptResult | null): boolean {
  if (!current) return true;
  if (candidate.candidates.length !== current.candidates.length) {
    return candidate.candidates.length > current.candidates.length;
  }
  return candidate.dropped.length < current.dropped.length;
}

const candidateIdentity = (candidate: CandidateMemory) => JSON.stringify({ ...candidate, candidate_id: undefined });
function coversValidatedCandidates(current: readonly CandidateMemory[], previous: readonly CandidateMemory[]): boolean {
  const currentKeys = new Set(current.map(candidateIdentity));
  return previous.every(candidate => currentKeys.has(candidateIdentity(candidate)));
}

export class DefaultMemoryExtraction implements MemoryExtraction {
  private readonly storage: MemoryExtractorOptions['storage'];
  private readonly chatProvider: ChatCompletionProvider | null;
  private readonly systemPrompt: string;
  private readonly companyName: string | undefined;
  private readonly maxRetries: number;
  private readonly batchOptions: EvidenceBatchOptions | undefined;
  private readonly resolveContextTrust: ContextTrustResolver | undefined;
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
    this.resolveContextTrust = options.resolveContextTrust;
    this.idGenerator = options.idGenerator;
  }

  async extractCandidates(input: ExtractCandidatesInput): Promise<ExtractCandidatesResult> {
    // 1. 最小请求头校验（与 SourceStorage.invoke 保持一致）→ 2. User 拒绝 → 3. 授权校验 → 4. 完整 Schema 校验
    const headerCheck = requestHeaderSchema.safeParse(input);
    if (!headerCheck.success) {
      const fallbackReqId =
        input && typeof input === 'object' && !Array.isArray(input)
          ? idSchema.safeParse((input as Record<string, unknown>).request_id)
          : { success: false as const };
      return extractCandidatesResultSchema.parse({
        request_id: fallbackReqId.success ? fallbackReqId.data : 'invalid_request',
        status: 'INVALID_INPUT',
        error: { code: 'INVALID_INPUT', message: 'Invalid request_id or subject header', retryable: false },
      });
    }

    const header = headerCheck.data;
    const requestId = header.request_id;

    if (header.subject.type === 'user') {
      return extractCandidatesResultSchema.parse({
        request_id: requestId,
        status: 'UNSUPPORTED_SUBJECT',
        error: {
          code: 'UNSUPPORTED_SUBJECT',
          message: 'User subject is not supported in current version',
          retryable: false,
        },
      });
    }

    const authCheck = authContextSchema.safeParse((header as Record<string, unknown>).auth);
    if (
      !authCheck.success ||
      !authCheck.data.authorized_company_ids.includes(header.subject.id) ||
      !authCheck.data.capabilities.includes('read')
    ) {
      return extractCandidatesResultSchema.parse({
        request_id: requestId,
        status: 'FORBIDDEN',
        error: {
          code: 'FORBIDDEN',
          message: 'Principal lacks read authorization for target company',
          retryable: false,
        },
      });
    }

    const fullInput = extractCandidatesInputSchema.safeParse(input);
    if (!fullInput.success) {
      return extractCandidatesResultSchema.parse({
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

    // 5. 去重请求来源并通过 Storage 端口解析真实来源内容，严格校验返回封套与完整性
    const uniqueRequestedRefs: SourceRef[] = [];
    const requestedRefKeys = new Set<string>();
    for (const ref of validInput.source_refs) {
      const key = sourceRefKey(ref);
      if (!requestedRefKeys.has(key)) {
        requestedRefKeys.add(key);
        uniqueRequestedRefs.push(ref);
      }
    }

    let rawResolved: unknown;
    try {
      rawResolved = await this.storage.resolveSources({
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

    const checkedResolved = resolveSourcesResultSchema.safeParse(rawResolved);
    if (!checkedResolved.success) {
      return extractCandidatesResultSchema.parse({
        request_id: requestId,
        status: 'ERROR',
        error: {
          code: 'INCONSISTENT_STORAGE',
          message: 'Storage resolveSources returned an invalid contract envelope',
          retryable: false,
        },
      });
    }
    const resolved = checkedResolved.data;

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
    const failedRefKeys = new Set<string>();
    const failures: ExtractionFailure[] = [];

    for (const item of resolved.data.sources) {
      if (item.status === 'FOUND') {
        const key = sourceRefKey(item.evidence.ref);
        if (!requestedRefKeys.has(key) || item.evidence.company_id !== companyId) {
          // 遇到未请求来源或跨公司证据属于严重存储隔离违约：立即中止且不回显外部来源 ID
          return extractCandidatesResultSchema.parse({
            request_id: requestId,
            status: 'ERROR',
            error: {
              code: 'INCONSISTENT_STORAGE',
              message:
                item.evidence.company_id !== companyId
                  ? 'Storage returned cross-company source evidence'
                  : 'Storage returned an unrequested source reference',
              retryable: false,
            },
          });
        }
        if (!seenEvidenceKeys.has(key)) {
          seenEvidenceKeys.add(key);
          evidences.push(item.evidence);
        }
      } else {
        const key = sourceRefKey(item.ref);
        if (!requestedRefKeys.has(key)) {
          return extractCandidatesResultSchema.parse({
            request_id: requestId,
            status: 'ERROR',
            error: {
              code: 'INCONSISTENT_STORAGE',
              message: 'Storage returned failure for an unrequested source reference',
              retryable: false,
            },
          });
        }
        failedRefKeys.add(key);
        failures.push({
          source_ref: item.ref,
          stage: 'read',
          reason: item.reason,
          retryable: false,
        });
      }
    }

    // 完整性核对：任何未被 resolveSources 覆盖到的请求来源必须补录 read 失败，严禁静默标 OK
    for (const ref of uniqueRequestedRefs) {
      const key = sourceRefKey(ref);
      if (!seenEvidenceKeys.has(key) && !failedRefKeys.has(key)) {
        failedRefKeys.add(key);
        failures.push({
          source_ref: ref,
          stage: 'read',
          reason: 'Requested source was omitted from resolveSources response',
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

    // 可选：通过可信宿主获取 context_message 角色元信息
    let contextTrustByRefKey: ReadonlyMap<string, ContextMessageTrustMeta> | undefined;
    const ctxRefs = evidences.map((e) => e.ref).filter((r) => r.type === 'context_message');
    if (ctxRefs.length > 0) {
      if (this.storage.resolveContextTrust) {
        try {
          const checkedTrust = contextTrustResultSchema.safeParse(await this.storage.resolveContextTrust({ request_id: validInput.request_id, subject: validInput.subject, auth: validInput.auth, source_refs: ctxRefs, as_of: null }));
          if (!checkedTrust.success || checkedTrust.data.request_id !== requestId) return extractCandidatesResultSchema.parse({ request_id: requestId, status: 'ERROR', error: { code: 'INCONSISTENT_STORAGE', message: 'Context trust resolver returned an invalid envelope', retryable: false } });
          const trusted = checkedTrust.data;
          if (trusted.status !== 'OK') {
            const status = ['FORBIDDEN', 'INVALID_INPUT', 'UNSUPPORTED_SUBJECT'].includes(trusted.status) ? trusted.status : 'ERROR';
            return extractCandidatesResultSchema.parse({ request_id: requestId, status, error: { code: status === 'ERROR' ? (trusted.status === 'ERROR' ? trusted.error.code : 'SOURCE_UNAVAILABLE') : status, message: trusted.error.message, retryable: false } });
          }
          const original = new Map(evidences.map(e => [sourceRefKey(e.ref), e]));
          const expectedContextKeys = new Set(ctxRefs.map(sourceRefKey));
          const seenContextKeys = new Set<string>();
          const trustedMap = new Map<string, ContextMessageTrustMeta>();
          const backing: SourceRef[] = [];
          for (const record of trusted.data.records) {
            const key = sourceRefKey(record.ref);
            if (!expectedContextKeys.has(key) || seenContextKeys.has(key) || !original.has(key) || record.evidence.company_id !== companyId || JSON.stringify(original.get(key)) !== JSON.stringify(record.evidence)) return extractCandidatesResultSchema.parse({ request_id: requestId, status: 'ERROR', error: { code: 'INCONSISTENT_STORAGE', message: 'Context trust and resolved evidence disagree', retryable: false } });
            seenContextKeys.add(key);
            trustedMap.set(key, { role: record.role, source_type: record.source_type, independent_refs: record.independent_refs, has_backing_sources: record.independent_refs.length > 0 });
            for (const ref of record.independent_refs) if (!original.has(sourceRefKey(ref)) && !backing.some(item => sourceRefKey(item) === sourceRefKey(ref))) backing.push(ref);
          }
          if (seenContextKeys.size !== ctxRefs.length) return extractCandidatesResultSchema.parse({ request_id: requestId, status: 'ERROR', error: { code: 'INCONSISTENT_STORAGE', message: 'Context trust mapping incomplete', retryable: false } });
          contextTrustByRefKey = trustedMap;
          if (backing.length) {
            const checkedBacking = resolveSourcesResultSchema.safeParse(await this.storage.resolveSources({ request_id: validInput.request_id, subject: validInput.subject, auth: validInput.auth, source_refs: backing, as_of: null }));
            if (!checkedBacking.success || checkedBacking.data.request_id !== requestId) return extractCandidatesResultSchema.parse({ request_id: requestId, status: 'ERROR', error: { code: 'INCONSISTENT_STORAGE', message: 'Backing source resolver returned an invalid envelope', retryable: false } });
            const resolvedBacking = checkedBacking.data;
            if (resolvedBacking.status === 'FORBIDDEN' || resolvedBacking.status === 'INVALID_INPUT' || resolvedBacking.status === 'UNSUPPORTED_SUBJECT') return extractCandidatesResultSchema.parse({ request_id: requestId, status: resolvedBacking.status, error: resolvedBacking.error });
            if (resolvedBacking.status !== 'OK') return extractCandidatesResultSchema.parse({ request_id: requestId, status: 'ERROR', error: { code: resolvedBacking.status === 'ERROR' ? resolvedBacking.error.code : 'SOURCE_UNAVAILABLE', message: 'Context backing evidence unavailable', retryable: false } });
            const requestedBacking = new Set(backing.map(sourceRefKey));
            const returnedBacking = new Set<string>();
            for (const item of resolvedBacking.data.sources) {
              if (item.status !== 'FOUND') return extractCandidatesResultSchema.parse({ request_id: requestId, status: 'ERROR', error: { code: 'SOURCE_UNAVAILABLE', message: 'Context backing evidence unavailable', retryable: false } });
              const key = sourceRefKey(item.evidence.ref);
              if (!requestedBacking.has(key) || returnedBacking.has(key) || item.evidence.company_id !== companyId) return extractCandidatesResultSchema.parse({ request_id: requestId, status: 'ERROR', error: { code: 'INCONSISTENT_STORAGE', message: 'Context backing source identity or company mismatch', retryable: false } });
              returnedBacking.add(key);
              evidences.push(item.evidence);
            }
            if (returnedBacking.size !== requestedBacking.size) return extractCandidatesResultSchema.parse({ request_id: requestId, status: 'ERROR', error: { code: 'SOURCE_UNAVAILABLE', message: 'Context backing source omitted', retryable: false } });
            const contextBacking = backing.filter(ref => ref.type === 'context_message');
            if (contextBacking.length) {
              const checkedBackingTrust = contextTrustResultSchema.safeParse(await this.storage.resolveContextTrust({ request_id: validInput.request_id, subject: validInput.subject, auth: validInput.auth, source_refs: contextBacking, as_of: null }));
              if (!checkedBackingTrust.success || checkedBackingTrust.data.request_id !== requestId) return extractCandidatesResultSchema.parse({ request_id: requestId, status: 'ERROR', error: { code: 'INCONSISTENT_STORAGE', message: 'Context backing trust returned an invalid envelope', retryable: false } });
              const backingTrust = checkedBackingTrust.data;
              if (backingTrust.status === 'FORBIDDEN' || backingTrust.status === 'INVALID_INPUT' || backingTrust.status === 'UNSUPPORTED_SUBJECT') return extractCandidatesResultSchema.parse({ request_id: requestId, status: backingTrust.status, error: backingTrust.error });
              if (backingTrust.status !== 'OK' || backingTrust.data.records.length !== contextBacking.length) return extractCandidatesResultSchema.parse({ request_id: requestId, status: 'ERROR', error: { code: 'SOURCE_UNAVAILABLE', message: 'Context backing trust unavailable', retryable: false } });
              const expectedContextKeys = new Set(contextBacking.map(sourceRefKey));
              const seenContextKeys = new Set<string>();
              for (const record of backingTrust.data.records) {
                const key = sourceRefKey(record.ref);
                const evidence = evidences.find(item => sourceRefKey(item.ref) === sourceRefKey(record.ref));
                if (!expectedContextKeys.has(key) || seenContextKeys.has(key) || !evidence || record.evidence.company_id !== companyId || JSON.stringify(evidence) !== JSON.stringify(record.evidence) || record.role !== 'user' || (record.source_type !== 'real_conversation' && record.source_type !== 'research_record')) return extractCandidatesResultSchema.parse({ request_id: requestId, status: 'ERROR', error: { code: 'INCONSISTENT_STORAGE', message: 'Context backing is not independent evidence', retryable: false } });
                seenContextKeys.add(key);
                trustedMap.set(key, { role: record.role, source_type: record.source_type, independent_refs: record.independent_refs });
              }
            }
          }
        } catch {
          return extractCandidatesResultSchema.parse({ request_id: requestId, status: 'ERROR', error: { code: 'INCONSISTENT_STORAGE', message: 'Context trust or backing source lookup failed', retryable: false } });
        }
      } else if (this.resolveContextTrust) {
        try {
          contextTrustByRefKey = await this.resolveContextTrust(ctxRefs);
        } catch (error) {
          return extractCandidatesResultSchema.parse({
            request_id: requestId,
            status: 'ERROR',
            error: {
              code: 'INCONSISTENT_STORAGE',
              message: `Failed to resolve context trust metadata: ${error instanceof Error ? error.message : String(error)}`,
              retryable: false,
            },
          });
        }
      }
    }

    // 6. 分批调用 LLM 提取，执行候选级质量校验、脱敏重试（保留最佳部分结果）与单条异常隔离
    const batches = partitionEvidencesIntoBatches(evidences, this.batchOptions);
    const collectedCandidates: CandidateMemory[] = [];

    for (let batchIndex = 0; batchIndex < batches.length; batchIndex++) {
      const batch = batches[batchIndex]!;
      const batchRefs = batch.map((e) => e.ref);
      let retryFeedback: string | undefined;
      let bestPartial: BatchAdaptResult | null = null;
      const validatedKeys = new Set<string>();
      let coverageConflict = false;
      let batchClean = false;
      let lastFailure: { stage: ExtractionFailure['stage']; reason: string; retryable: boolean } | null =
        null;

      for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
        const userPrompt = buildExtractionUserPrompt({
          companyId,
          ...(this.companyName ? { companyName: this.companyName } : {}),
          evidences: batch,
          ...(contextTrustByRefKey ? { contextTrustByRefKey } : {}),
          batchIndex,
          batchTotal: batches.length,
          ...(retryFeedback ? { retryFeedback } : {}),
        });

        let rawText: string;
        try {
          rawText = await this.chatProvider.complete({
            messages: [
              { role: 'system', content: this.systemPrompt },
              { role: 'user', content: userPrompt },
            ],
            temperature: 0,
            jsonMode: true,
          });
        } catch (error) {
          const isKnownProviderErr = error instanceof ChatProviderUnavailableError;
          const retryable = isKnownProviderErr ? error.retryable : false;
          lastFailure = {
            stage: 'model',
            reason: error instanceof Error ? error.message : 'Model invocation failed',
            retryable,
          };
          if (!retryable || attempt === this.maxRetries) break;
          continue;
        }

        try {
          const adapted = parseAndAdaptExtractionBatch({
            rawText,
            companyId,
            allowedSourceRefs: batchRefs,
            ...(contextTrustByRefKey ? { contextTrustByRefKey } : {}),
            ...(this.idGenerator ? { idGenerator: this.idGenerator } : {}),
          });

          const currentKeys = new Set(adapted.candidates.map(candidateIdentity));
          const coversAll = [...validatedKeys].every(key => currentKeys.has(key));
          for (const key of currentKeys) validatedKeys.add(key);
          if (!coversAll) coverageConflict = true;
          if (adapted.dropped.length === 0 && coversAll) {
            collectedCandidates.push(...adapted.candidates);
            batchClean = true;
            break;
          }

          if (adapted.dropped.length > 0 && (!bestPartial || (coversValidatedCandidates(adapted.candidates, bestPartial.candidates) && isBetterPartial(adapted, bestPartial)))) {
            bestPartial = adapted;
          }

          if (attempt < this.maxRetries) {
            // 仅传递脱敏后的规则摘要，不回显不可信模型原始文本
            retryFeedback = adapted.dropped.map((d) => `- ${d.sanitizedFeedback}`).join('\n');
            continue;
          }
          break;
        } catch (error) {
          if (error instanceof ExtractionValidationError) {
            lastFailure = {
              stage: error.stage,
              reason: error.message,
              retryable: false,
            };
            retryFeedback = error.sanitizedFeedback;
            if (attempt === this.maxRetries) break;
            continue;
          }
          lastFailure = {
            stage: 'schema',
            reason: error instanceof Error ? error.message : 'Unexpected validation error',
            retryable: false,
          };
          break;
        }
      }

      if (!batchClean) {
        if (bestPartial) {
          // 保留历史尝试中已通过校验的最佳合法候选，避免重试失败导致好结果退化丢失
          collectedCandidates.push(...bestPartial.candidates);
          for (const dropped of bestPartial.dropped) {
            for (const ref of dropped.affectedSourceRefs) {
              failures.push({
                source_ref: ref,
                stage: dropped.stage,
                reason: coverageConflict ? `${dropped.reason}; Retry omitted a previously validated candidate` : dropped.reason,
                retryable: false,
              });
            }
          }
        } else {
          const fallback = lastFailure ?? {
            stage: 'schema' as const,
            reason: 'Batch extraction failed',
            retryable: false,
          };
          for (const ref of batchRefs) {
            failures.push({
              source_ref: ref,
              stage: fallback.stage,
              reason: fallback.reason,
              retryable: fallback.retryable,
            });
          }
        }
      }
    }

    // 7. 批内/跨批候选去重与归并（同步重排 [Sn]），异常时返回合法 ERROR 封套
    let finalCandidates: CandidateMemory[];
    try {
      finalCandidates = deduplicateAndMergeCandidates(collectedCandidates).candidates;
    } catch (error) {
      return extractCandidatesResultSchema.parse({
        request_id: requestId,
        status: 'ERROR',
        error: {
          code: 'INTERNAL_ERROR',
          message: `Candidate deduplication failed: ${error instanceof Error ? error.message : String(error)}`,
          retryable: false,
        },
      });
    }

    const uniqueFailures = deduplicateFailures(failures);

    // 8. 忠实封装并返回冻结 1.3.0 Extraction 结果
    if (uniqueFailures.length === 0) {
      return extractCandidatesResultSchema.parse({
        request_id: requestId,
        status: 'OK',
        data: { candidates: finalCandidates, failures: [] },
      });
    }

    const { code, retryable } = summarizeErrorCode(uniqueFailures);
    if (finalCandidates.length > 0) {
      return extractCandidatesResultSchema.parse({
        request_id: requestId,
        status: 'PARTIAL',
        data: { candidates: finalCandidates, failures: uniqueFailures },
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
