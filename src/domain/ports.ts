import type { z } from 'zod';
import type * as c from './contracts.js';
export type { AuthContext, RetrievalFilter, CommitMemoryInput, CommitMemoryResult } from './contracts.js';

type Input<T extends z.ZodType> = z.infer<T>;

/** Contracts only: implementations must validate input and enforce trusted auth before IO. */
export interface MemoryStorage {
  ingestDocument(input: Input<typeof c.ingestDocumentInputSchema>): Promise<Input<typeof c.ingestDocumentResultSchema>>;
  appendContext(input: Input<typeof c.appendContextInputSchema>): Promise<Input<typeof c.appendContextResultSchema>>;
  commitMemory(input: c.CommitMemoryInput): Promise<c.CommitMemoryResult>;
  getMemory(input: Input<typeof c.getMemoryInputSchema>): Promise<Input<typeof c.getMemoryResultSchema>>;
  resolveSources(input: Input<typeof c.resolveSourcesInputSchema>): Promise<Input<typeof c.resolveSourcesResultSchema>>;
  rebuildIndexes(input: Input<typeof c.rebuildIndexesInputSchema>): Promise<Input<typeof c.rebuildIndexesResultSchema>>;
}
export interface MemoryRetrieval {
  buildRetrievalFilter(input: Input<typeof c.buildRetrievalFilterInputSchema>): Promise<Input<typeof c.buildRetrievalFilterResultSchema>>;
  retrieveForRead(input: Input<typeof c.retrieveForReadInputSchema>): Promise<c.RetrievalResult>;
  retrieveForUpdate(input: Input<typeof c.retrieveForUpdateInputSchema>): Promise<c.RetrievalResult>;
}
export interface MemoryExtraction {
  extractCandidates(input: Input<typeof c.extractCandidatesInputSchema>): Promise<Input<typeof c.extractCandidatesResultSchema>>;
}
export interface MemoryUpdate {
  proposeUpdate(input: Input<typeof c.proposeUpdateInputSchema>): Promise<Input<typeof c.proposeUpdateResultSchema>>;
}
export interface CompanyProfile {
  getCompanyProfile(input: Input<typeof c.getCompanyProfileInputSchema>): Promise<c.CompanyProfileResult>;
  generateCompanySynthesis(input: Input<typeof c.generateCompanySynthesisInputSchema>): Promise<c.CompanySynthesisResult>;
}
