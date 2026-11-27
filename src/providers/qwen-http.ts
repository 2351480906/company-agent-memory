import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { EmbeddingUnavailableError, type EmbeddingDescriptor, type EmbeddingProvider } from './embedding.js';

export interface QwenHttpConfig {
  endpoint: string;
  revision: string;
  runtime: string;
  dimensions: number;
  apiKey?: string;
  timeoutMs?: number;
}

const probeText = 'Company memory embedding readiness probe.';
const model = 'Qwen/Qwen3-Embedding-0.6B' as const;

export function qwenQueryText(query: string, instruction: string): string {
  return `<Instruct>: ${instruction}\n<Query>: ${query}`;
}

function privateEndpoint(value: string): URL {
  const url = new URL(value);
  const hostname = url.hostname.toLowerCase();
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname)?.slice(1).map(Number);
  const privateIpv4 = ipv4 && ipv4.every(part => part <= 255) && (
    ipv4[0] === 10 || ipv4[0] === 127 || (ipv4[0] === 192 && ipv4[1] === 168) ||
    (ipv4[0] === 172 && ipv4[1]! >= 16 && ipv4[1]! <= 31) || (ipv4[0] === 169 && ipv4[1] === 254)
  );
  const ipv6 = hostname.startsWith('[') ? hostname.slice(1, -1) : '';
  const privateIpv6 = isIP(ipv6) === 6 && (ipv6 === '::1' || /^f[cd][0-9a-f]{2}:/.test(ipv6));
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash || (!privateIpv4 && !privateIpv6)) {
    throw new Error('Embedding endpoint must be an explicit local/private HTTP URL without credentials');
  }
  return url;
}

export class QwenHttpEmbeddingProvider implements EmbeddingProvider {
  readonly descriptor: EmbeddingDescriptor;
  private readonly endpoint: URL;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;
  private probing: Promise<void> | undefined;

  constructor(config: QwenHttpConfig) {
    this.endpoint = privateEndpoint(config.endpoint);
    if (!/^[a-f0-9]{40,64}$/.test(config.revision)) throw new Error('Embedding revision must be an immutable commit hash');
    if (!config.runtime.trim() || !Number.isInteger(config.dimensions) || config.dimensions <= 0 || config.dimensions > 4096) throw new Error('Invalid embedding runtime or dimensions');
    this.descriptor = Object.freeze({
      model, revision: config.revision, runtime: config.runtime, dimensions: config.dimensions,
      document_recipe: 'qwen3-document-plain-v1', query_recipe: 'qwen3-query-instruct-v1',
    });
    if (config.apiKey !== undefined) this.apiKey = config.apiKey;
    this.timeoutMs = config.timeoutMs ?? 30_000;
    if (!Number.isInteger(this.timeoutMs) || this.timeoutMs <= 0 || this.timeoutMs > 120_000) throw new Error('Invalid embedding timeout');
  }

  async embed(texts: readonly string[]): Promise<readonly number[][]> {
    if (!texts.length) return [];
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
      // A fresh direct agent avoids global fetch dispatchers and environment proxy agents.
      // node:http does not follow redirects; the status check rejects them explicitly.
      const payload: unknown = await new Promise((resolve, reject) => {
        const request = (this.endpoint.protocol === 'https:' ? httpsRequest : httpRequest)(this.endpoint, {
          method: 'POST', agent: false, signal: AbortSignal.timeout(this.timeoutMs),
          headers: { 'content-type': 'application/json', accept: 'application/json', ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}) },
        }, response => {
          if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
            response.resume();
            reject(new Error('Embedding endpoint returned non-success or redirect'));
            return;
          }
          let body = '';
          response.setEncoding('utf8');
          response.on('data', chunk => { body += chunk; });
          response.on('error', reject);
          response.on('end', () => {
            try { resolve(JSON.parse(body)); } catch (error) { reject(error); }
          });
        });
        request.on('error', reject);
        request.end(JSON.stringify({ model, input: [...texts] }));
      });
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
      throw new EmbeddingUnavailableError('Embedding provider request or validation failed', { cause: error });
    }
  }
}
