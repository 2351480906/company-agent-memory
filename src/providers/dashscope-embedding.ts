import { EmbeddingUnavailableError, type EmbeddingDescriptor, type EmbeddingProvider } from './embedding.js';

export interface DashScopeEmbeddingConfig {
  endpoint: string;
  model: 'text-embedding-v4';
  revision: string;
  runtime: string;
  dimensions: number;
  apiKey: string;
  timeoutMs?: number;
}

const model = 'text-embedding-v4' as const;
const maxInputs = 10;
const allowedDimensions = new Set([64, 128, 256, 512, 768, 1024, 1536, 2048]);
const probeText = 'Company memory embedding readiness probe.';
const endpointUrl = 'https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings';

function approvedEndpoint(value: string): URL {
  const url = new URL(value);
  if (url.href !== endpointUrl || url.username || url.password || url.search || url.hash) {
    throw new Error('DashScope embedding endpoint must be the approved HTTPS embeddings URL');
  }
  return url;
}

export class DashScopeEmbeddingProvider implements EmbeddingProvider {
  readonly descriptor: EmbeddingDescriptor;
  private readonly endpoint: URL;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private probing: Promise<void> | undefined;

  constructor(config: DashScopeEmbeddingConfig) {
    this.endpoint = approvedEndpoint(config.endpoint);
    if (config.model !== model || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(config.revision)) throw new Error('Invalid DashScope model or vector generation revision');
    if (config.runtime !== 'dashscope') throw new Error('DashScope runtime must be dashscope');
    if (!allowedDimensions.has(config.dimensions)) throw new Error('Unsupported text-embedding-v4 dimensions');
    if (!config.apiKey.trim()) throw new Error('DashScope API key is required');
    this.apiKey = config.apiKey;
    this.descriptor = Object.freeze({
      model, revision: config.revision, runtime: config.runtime, dimensions: config.dimensions,
      document_recipe: 'qwen3-document-plain-v1', query_recipe: 'qwen3-query-instruct-v1',
    });
    this.timeoutMs = config.timeoutMs ?? 30_000;
    if (!Number.isInteger(this.timeoutMs) || this.timeoutMs <= 0 || this.timeoutMs > 120_000) throw new Error('Invalid embedding timeout');
  }

  async embed(texts: readonly string[]): Promise<readonly number[][]> {
    if (!texts.length) return [];
    if (texts.length > maxInputs) throw new EmbeddingUnavailableError(`DashScope accepts at most ${maxInputs} inputs per request`);
    if (!this.probing) {
      this.probing = this.request([probeText]).then(() => undefined).catch(error => {
        this.probing = undefined;
        throw error;
      });
    }
    await this.probing;
    return this.request(texts);
  }

  private async request(texts: readonly string[]): Promise<readonly number[][]> {
    try {
      const response = await fetch(this.endpoint, {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(this.timeoutMs),
        headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify({ model, input: [...texts], dimensions: this.descriptor.dimensions, encoding_format: 'float' }),
      });
      if (!response.ok || response.status >= 300) throw new Error('DashScope returned non-success or redirect');
      const payload: unknown = await response.json();
      if (!payload || typeof payload !== 'object') throw new Error('Malformed embedding response');
      const envelope = payload as { model?: unknown; data?: unknown };
      if (envelope.model !== model || !Array.isArray(envelope.data) || envelope.data.length !== texts.length) throw new Error('Embedding model or response count mismatch');
      const vectors: number[][] = [];
      const seen = new Set<number>();
      for (const item of envelope.data) {
        if (!item || typeof item !== 'object') throw new Error('Malformed embedding item');
        const { index, embedding } = item as { index?: unknown; embedding?: unknown };
        if (!Number.isInteger(index) || (index as number) < 0 || (index as number) >= texts.length || seen.has(index as number) || !Array.isArray(embedding) || embedding.length !== this.descriptor.dimensions) {
          throw new Error('Embedding index or dimensions mismatch');
        }
        seen.add(index as number);
        if (!embedding.every(value => typeof value === 'number' && Number.isFinite(value))) throw new Error('Embedding contains non-finite values');
        const norm = Math.hypot(...embedding);
        if (!Number.isFinite(norm) || norm === 0) throw new Error('Embedding contains a zero vector');
        vectors[index as number] = embedding;
      }
      if (vectors.length !== texts.length || vectors.some(vector => !vector)) throw new Error('Embedding response has missing indices');
      return vectors;
    } catch (error) {
      if (error instanceof EmbeddingUnavailableError) throw error;
      throw new EmbeddingUnavailableError('DashScope embedding request or validation failed', { cause: error });
    }
  }
}
