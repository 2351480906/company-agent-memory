import { DashScopeEmbeddingProvider } from '../providers/dashscope-embedding.js';
import type { EmbeddingProvider } from '../providers/embedding.js';
import { QwenHttpEmbeddingProvider, type QwenHttpConfig } from '../providers/qwen-http.js';

type TrustedEmbeddingConfig = {
  allow_model_outbound: boolean;
  embedding_provider?: 'qwen' | 'dashscope';
  qwen?: QwenHttpConfig;
};
type Environment = Readonly<Record<string, string | undefined>>;

const cloudFields = [
  'QWEN_EMBEDDING_MODEL', 'QWEN_EMBEDDING_ENDPOINT', 'QWEN_EMBEDDING_REVISION',
  'QWEN_EMBEDDING_DIMENSIONS', 'QWEN_EMBEDDING_RUNTIME', 'QWEN_EMBEDDING_WORKSPACE_ID',
] as const;

export function createEmbeddingProvider(config: TrustedEmbeddingConfig, environment: Environment = process.env): EmbeddingProvider | undefined {
  if (!config.allow_model_outbound) return undefined;
  const cloudSelectedByEnvironment = environment.QWEN_EMBEDDING_MODEL !== undefined;
  if (config.embedding_provider === 'qwen') {
    if (!config.qwen) throw new Error('Trusted host selected private Qwen but did not configure qwen');
    return new QwenHttpEmbeddingProvider(config.qwen);
  }
  if (config.embedding_provider === 'dashscope') {
    const model = environment.QWEN_EMBEDDING_MODEL;
    const workspaceId = environment.QWEN_EMBEDDING_WORKSPACE_ID;
    const endpoint = model === 'qwen3.7-text-embedding' && workspaceId && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(workspaceId)
      ? `https://${workspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/embeddings`
      : environment.QWEN_EMBEDDING_ENDPOINT;
    const revision = environment.QWEN_EMBEDDING_REVISION;
    const runtime = environment.QWEN_EMBEDDING_RUNTIME;
    const rawDimensions = environment.QWEN_EMBEDDING_DIMENSIONS;
    const apiKey = environment.QWEN_EMBEDDING_API_KEY;
    const supportedModel = model === 'text-embedding-v4' || model === 'qwen3.7-text-embedding';
    const validQwen37Workspace = model !== 'qwen3.7-text-embedding' || Boolean(endpoint && workspaceId && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(workspaceId));
    if (!supportedModel || !endpoint || !validQwen37Workspace || !revision || !runtime || !rawDimensions || !apiKey || !/^\d+$/.test(rawDimensions)) {
      throw new Error('Incomplete DashScope embedding configuration; supported model, endpoint or workspace ID, revision, dimensions, runtime and API key are required');
    }
    return new DashScopeEmbeddingProvider({ model, endpoint, revision, runtime, dimensions: Number(rawDimensions), apiKey });
  }
  if (config.qwen) {
    if (cloudSelectedByEnvironment) throw new Error('Trusted host has both private Qwen and DashScope environment configuration; choose embedding_provider explicitly');
    return new QwenHttpEmbeddingProvider(config.qwen);
  }
  if (cloudSelectedByEnvironment) throw new Error('DashScope environment configuration requires an explicit trusted embedding_provider selection');
  if (cloudFields.some(key => environment[key] !== undefined)) return undefined;
  return undefined;
}
