export interface RankedRef {
  memory_id: string;
  version: number;
  score: number;
}

function compareRank(a: RankedRef, b: RankedRef): number {
  return b.score - a.score
    || (a.memory_id < b.memory_id ? -1 : a.memory_id > b.memory_id ? 1 : 0)
    || a.version - b.version;
}

function validateUnitVector(vector: readonly number[], dimensions: number): void {
  if (vector.length === 0 || vector.length !== dimensions) {
    throw new Error('Embedding dimensions must be nonempty and match');
  }
  let squaredNorm = 0;
  for (const value of vector) {
    if (!Number.isFinite(value)) throw new Error('Embedding values must be finite');
    squaredNorm += value * value;
  }
  if (!Number.isFinite(squaredNorm) || Math.abs(squaredNorm - 1) > 1e-6) {
    throw new Error('Embedding must be a normalized unit vector');
  }
}

export function exactSearch(
  query: readonly number[],
  candidates: readonly { memory_id: string; version: number; vector: readonly number[] }[],
): RankedRef[] {
  validateUnitVector(query, query.length);
  return candidates.map(({ memory_id, version, vector }) => {
    validateUnitVector(vector, query.length);
    let score = 0;
    for (let index = 0; index < query.length; index++) {
      score += query[index]! * vector[index]!;
    }
    return { memory_id, version, score };
  }).sort(compareRank);
}

export function reciprocalRankFusion(
  branches: readonly (readonly RankedRef[])[],
  k = 60,
): RankedRef[] {
  if (!Number.isFinite(k) || k <= 0) throw new Error('RRF k must be finite and positive');
  const fused = new Map<string, RankedRef>();
  for (const branch of branches) {
    const seen = new Set<string>();
    branch.forEach(({ memory_id, version }, index) => {
      const key = JSON.stringify([memory_id, version]);
      if (seen.has(key)) return;
      seen.add(key);
      const hit = fused.get(key) ?? { memory_id, version, score: 0 };
      hit.score += 1 / (k + index + 1);
      fused.set(key, hit);
    });
  }
  return [...fused.values()].sort(compareRank);
}
