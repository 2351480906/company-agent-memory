export interface EmbeddingDescriptor {
  readonly model: 'Qwen/Qwen3-Embedding-0.6B' | 'text-embedding-v4' | 'qwen3.7-text-embedding';
  readonly revision: string;
  readonly runtime: string;
  readonly dimensions: number;
  readonly document_recipe: 'qwen3-document-plain-v1';
  readonly query_recipe: 'qwen3-query-instruct-v1';
}

export interface EmbeddingProvider {
  readonly descriptor: EmbeddingDescriptor;
  embed(texts: readonly string[]): Promise<readonly number[][]>;
}

export class EmbeddingUnavailableError extends Error {
  readonly code = 'MODEL_UNAVAILABLE' as const;
  constructor(message = 'Embedding model unavailable', options?: ErrorOptions) {
    super(message, options);
  }
}
