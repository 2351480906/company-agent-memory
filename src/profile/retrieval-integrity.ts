import type { MemoryHit } from '../domain/memory.js';
import type { RetrievalResult } from '../domain/operations.js';
import type { SourceRef } from '../domain/primitives.js';

type CompleteRetrieval = Extract<RetrievalResult, { status: 'OK' | 'PARTIAL' | 'NO_MATCH' }>;

export interface ProfileRetrievalAssessment {
  hits: MemoryHit[];
  traceableHits: MemoryHit[];
  untraceableHitKeys: string[];
  evidenceGaps: string[];
}

export class ProfileRetrievalIntegrityError extends Error {
  readonly code = 'INCONSISTENT_STORAGE' as const;

  constructor(message: string) {
    super(message);
    this.name = 'ProfileRetrievalIntegrityError';
  }
}

function fail(message: string): never {
  throw new ProfileRetrievalIntegrityError(message);
}

const memoryKey = (hit: MemoryHit): string => `${hit.metadata.memory_id}@${hit.metadata.version}`;

function sourceKey(ref: SourceRef): string {
  return ref.type === 'document_chunk'
    ? `document_chunk:${ref.document_id}:${ref.chunk_id}`
    : `context_message:${ref.context_id}:${ref.message_id}`;
}

export function assessProfileRetrieval(
  result: CompleteRetrieval,
  companyId: string,
  asOf: string | null,
): ProfileRetrievalAssessment {
  const data = result.data ?? fail('Complete-scope Retrieval omitted its diagnostics envelope');

  const hits = data.hits;
  if (result.status === 'NO_MATCH') {
    if (hits.length !== 0 || data.history.length !== 0 || data.evidence.length !== 0 || data.diagnostics.candidate_count !== 0) {
      fail('NO_MATCH contradicted the complete empty scope');
    }
    return { hits: [], traceableHits: [], untraceableHitKeys: [], evidenceGaps: [] };
  }

  if (result.status === 'OK' && data.diagnostics.candidate_count !== hits.length) {
    fail('Complete Retrieval candidate count did not match returned hits');
  }
  if (result.status === 'PARTIAL' && data.diagnostics.candidate_count < hits.length) {
    fail('Partial Retrieval returned more hits than its candidate scope');
  }

  const seenMemoryIds = new Set<string>();
  for (const hit of hits) {
    if (seenMemoryIds.has(hit.metadata.memory_id) || hit.metadata.company_id !== companyId) {
      fail('Retrieval returned a duplicate or cross-company Memory identity');
    }
    seenMemoryIds.add(hit.metadata.memory_id);
    if (hit.metadata.lifecycle_status !== 'active') {
      fail('Complete active scope returned a non-active Memory');
    }
    if (asOf && hit.metadata.updated_at > asOf) {
      fail('Historical Retrieval returned a Memory published after as_of');
    }
  }

  if (asOf === null) {
    if (data.history.length !== 0) fail('Current complete scope returned unexpected history');
  } else {
    if (data.history.length !== hits.length) {
      fail('Historical Retrieval did not return exactly one snapshot per hit');
    }
    const hitByKey = new Map(hits.map((hit) => [memoryKey(hit), hit]));
    const seenHistory = new Set<string>();
    for (const historical of data.history) {
      const key = `${historical.memory_id}@${historical.version}`;
      if (seenHistory.has(key)) fail('Historical snapshot identity did not match returned hits');
      const matched = hitByKey.get(key) ?? fail('Historical snapshot identity did not match returned hits');
      seenHistory.add(key);
      if (historical.metadata.company_id !== companyId || historical.changed_at > asOf) {
        fail('Historical snapshot was cross-company or published after as_of');
      }
      if (
        historical.changed_at !== matched.metadata.updated_at
        || historical.body !== matched.body
        || JSON.stringify(historical.metadata) !== JSON.stringify(matched.metadata)
      ) {
        fail('Historical snapshot content did not match its Memory hit');
      }
    }
  }

  const demandedSourceKeys = new Set(hits.flatMap((hit) => hit.metadata.source_refs.map(sourceKey)));
  const availableSourceKeys = new Set<string>();
  for (const item of data.evidence) {
    const key = sourceKey(item.ref);
    if (item.company_id !== companyId) fail('Retrieval returned cross-company source evidence');
    if (asOf && item.available_at > asOf) fail('Historical Retrieval returned future source evidence');
    if (availableSourceKeys.has(key)) fail('Retrieval returned duplicate source evidence');
    if (!demandedSourceKeys.has(key)) fail('Retrieval returned source evidence outside the Memory scope');
    availableSourceKeys.add(key);
  }

  const traceableHits: MemoryHit[] = [];
  const untraceableHitKeys: string[] = [];
  const evidenceGaps: string[] = [];
  for (const hit of hits) {
    const missing = hit.metadata.source_refs.filter((ref) => !availableSourceKeys.has(sourceKey(ref)));
    if (missing.length === 0) {
      traceableHits.push(hit);
    } else {
      untraceableHitKeys.push(memoryKey(hit));
      evidenceGaps.push(`正式记忆 ${memoryKey(hit)} 的 ${missing.length} 个来源当前不可追溯`);
    }
  }
  if (result.status === 'OK' && evidenceGaps.length > 0) {
    fail('Complete Retrieval omitted source evidence required by returned Memories');
  }

  return { hits: [...hits], traceableHits, untraceableHitKeys, evidenceGaps };
}
