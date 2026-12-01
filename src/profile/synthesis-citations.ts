import type { MemoryHit } from '../domain/memory.js';

export interface SynthesisCitationEntry {
  citationKey: string;
  hit: MemoryHit;
}

export function buildSynthesisCitationEntries(hits: readonly MemoryHit[]): SynthesisCitationEntry[] {
  return hits.map((hit, index) => ({ citationKey: `MREF_${index + 1}`, hit }));
}
