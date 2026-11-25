import type { HistoricalSnapshot, MemoryHit, RetrievalResult, SourceRef, Subject } from './contracts.js';

export type AuthContext = { principalId: string; authorizedCompanyIds: readonly string[] };
export type RetrievalFilter = {
  mode: 'read' | 'update';
  company_id: string;
  query_text?: string;
  hard_filters: { company_id: string };
  conditional_filters?: Record<string, readonly unknown[]>;
  soft_filters?: Record<string, readonly unknown[]>;
  as_of?: string | null;
  read_scope?: 'focused' | 'profile' | 'history';
};

export type CommitMemoryInput = {
  proposal: unknown;
  expected_version: number | null;
  auth: AuthContext;
};
export type CommitMemoryResult = {
  status: 'OK' | 'PARTIAL' | 'ERROR' | 'INVALID_INPUT' | 'FORBIDDEN';
  memory_id?: string;
  version?: number;
  operation_id?: string;
  reason?: string;
};

export interface MemoryStorage {
  commitMemory(input: CommitMemoryInput): Promise<CommitMemoryResult>;
  getMemory(subject: Subject, memoryId: string, version: number | undefined, auth: AuthContext): Promise<MemoryHit | HistoricalSnapshot | null>;
  resolveSources(subject: Subject, sourceRefs: readonly SourceRef[], asOf: string | undefined, auth: AuthContext): Promise<unknown[]>;
  rebuildIndexes(subject: Subject, scope: string, auth: AuthContext): Promise<{ status: 'OK' | 'PARTIAL' | 'ERROR'; warnings: string[] }>;
}

export interface MemoryRetrieval {
  retrieveForRead(subject: Subject, query: string, filter: RetrievalFilter, auth: AuthContext): Promise<RetrievalResult>;
  retrieveForUpdate(subject: Subject, candidate: unknown, auth: AuthContext): Promise<RetrievalResult>;
}

