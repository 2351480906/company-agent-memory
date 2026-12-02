import { DashScopeEmbeddingProvider } from '../providers/dashscope-embedding.js';
import type { EmbeddingProvider } from '../providers/embedding.js';
import { QwenHttpEmbeddingProvider, type QwenHttpConfig } from '../providers/qwen-http.js';

type TrustedEmbeddingConfig = {
  allow_model_outbound: boolean;
  qwen?: QwenHttpConfig;
};
type Environment = Readonly<Record<string, string | undefined>>;

const cloudFields = [
  'QWEN_EMBEDDING_MODEL', 'QWEN_EMBEDDING_ENDPOINT', 'QWEN_EMBEDDING_REVISION',
  'QWEN_EMBEDDING_DIMENSIONS', 'QWEN_EMBEDDING_RUNTIME',
] as const;

export function createEmbeddingProvider(config: TrustedEmbeddingConfig, environment: Environment = process.env): EmbeddingProvider | undefined {
  if (!config.allow_model_outbound) return undefined;
  if (cloudFields.some(key => environment[key] !== undefined)) {
    const model = environment.QWEN_EMBEDDING_MODEL;
    const endpoint = environment.QWEN_EMBEDDING_ENDPOINT;
    const revision = environment.QWEN_EMBEDDING_REVISION;
    const runtime = environment.QWEN_EMBEDDING_RUNTIME;
    const rawDimensions = environment.QWEN_EMBEDDING_DIMENSIONS;
    const apiKey = environment.QWEN_EMBEDDING_API_KEY;
    if (model !== 'text-embedding-v4' || !endpoint || !revision || !runtime || !rawDimensions || !apiKey || !/^\d+$/.test(rawDimensions)) {
      throw new Error('Incomplete DashScope embedding configuration; model, endpoint, revision, dimensions, runtime and API key are required');
    }
    return new DashScopeEmbeddingProvider({ model, endpoint, revision, runtime, dimensions: Number(rawDimensions), apiKey });
  }
  return config.qwen ? new QwenHttpEmbeddingProvider(config.qwen) : undefined;
}
