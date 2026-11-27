import { describe, expect, it } from 'vitest';
import { exactSearch, reciprocalRankFusion } from '../../src/retrieval/ranking.js';

describe('exactSearch', () => {
  it('ranks real inner products descending with ASCII identity tie breaks', () => {
    expect(exactSearch([1, 0], [
      { memory_id: 'z', version: 1, vector: [0, 1] },
      { memory_id: 'a', version: 2, vector: [1, 0] },
      { memory_id: 'a', version: 1, vector: [1, 0] },
      { memory_id: 'A', version: 1, vector: [1, 0] },
      { memory_id: 'negative', version: 1, vector: [-1, 0] },
      { memory_id: 'middle', version: 1, vector: [0.6, 0.8] },
    ])).toEqual([
      { memory_id: 'A', version: 1, score: 1 },
      { memory_id: 'a', version: 1, score: 1 },
      { memory_id: 'a', version: 2, score: 1 },
      { memory_id: 'middle', version: 1, score: 0.6 },
      { memory_id: 'z', version: 1, score: 0 },
      { memory_id: 'negative', version: 1, score: -1 },
    ]);
  });

  it.each([
    { vector: [] }, { vector: [0, 0] }, { vector: [NaN, 0] },
    { vector: [Infinity, 0] }, { vector: [2, 0] },
  ])('rejects invalid query $vector even without candidates', ({ vector }) => {
    expect(() => exactSearch(vector, [])).toThrow();
  });

  it.each([
    { vector: [] }, { vector: [0, 0] }, { vector: [NaN, 0] },
    { vector: [Infinity, 0] }, { vector: [2, 0] }, { vector: [1] },
  ])('rejects invalid candidate $vector', ({ vector }) => {
    expect(() => exactSearch([1, 0], [{ memory_id: 'a', version: 1, vector }])).toThrow();
  });

  it('returns no hits for valid query without candidates', () => {
    expect(exactSearch([0.6, 0.8], [])).toEqual([]);
  });

  it('accepts Storage-valid near-unit Float32 vectors and computes bounded cosine', () => {
    const near = Math.fround(1.0004);
    const result = exactSearch([1, 0], [{ memory_id: 'a', version: 1, vector: [near, 0] }]);
    expect(result[0]?.score).toBeCloseTo(1, 12);
    expect(result[0]?.score).toBeLessThanOrEqual(1);
    expect(() => exactSearch([1, 0], [{ memory_id: 'bad', version: 1, vector: [1.002, 0] }])).toThrow();
  });
});

describe('reciprocalRankFusion', () => {
  it('uses rank contributions rather than incompatible raw scores', () => {
    const result = reciprocalRankFusion([
      [{ memory_id: 'a', version: 1, score: -900 }, { memory_id: 'b', version: 1, score: 100 }],
      [{ memory_id: 'b', version: 1, score: -1000 }],
    ]);
    expect(result.map((hit) => hit.memory_id)).toEqual(['b', 'a']);
    expect(result[0]!.score).toBeCloseTo(1 / 62 + 1 / 61, 14);
    expect(result[1]!.score).toBeCloseTo(1 / 61, 14);
  });

  it('counts duplicates once per branch while preserving real first rank and versions', () => {
    expect(reciprocalRankFusion([[
      { memory_id: 'a', version: 1, score: 10 },
      { memory_id: 'a', version: 1, score: 9 },
      { memory_id: 'a', version: 2, score: 8 },
    ]], 1)).toEqual([
      { memory_id: 'a', version: 1, score: 0.5 },
      { memory_id: 'a', version: 2, score: 0.25 },
    ]);
  });

  it('uses ASCII identity ordering for ties and handles empty branches', () => {
    expect(reciprocalRankFusion([
      [], [{ memory_id: 'a', version: 2, score: 0 }],
      [{ memory_id: 'a', version: 1, score: 0 }],
      [{ memory_id: 'A', version: 1, score: 0 }],
    ], 1)).toEqual([
      { memory_id: 'A', version: 1, score: 0.5 },
      { memory_id: 'a', version: 1, score: 0.5 },
      { memory_id: 'a', version: 2, score: 0.5 },
    ]);
    expect(reciprocalRankFusion([])).toEqual([]);
  });

  it.each([0, -1, NaN, Infinity])('rejects invalid k %s', (k) => {
    expect(() => reciprocalRankFusion([], k)).toThrow();
  });
});
