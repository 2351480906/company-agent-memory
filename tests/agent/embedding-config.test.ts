import { describe, expect, it } from 'vitest';
import { createEmbeddingProvider } from '../../src/agent/embedding-config.js';

const cloudEnvironment = {
  QWEN_EMBEDDING_MODEL: 'text-embedding-v4',
  QWEN_EMBEDDING_ENDPOINT: 'https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings',
  QWEN_EMBEDDING_REVISION: 'text-embedding-v4',
  QWEN_EMBEDDING_DIMENSIONS: '1024',
  QWEN_EMBEDDING_RUNTIME: 'dashscope',
  QWEN_EMBEDDING_API_KEY: 'test-secret',
};

describe('trusted embedding provider configuration', () => {
  it('selects DashScope only from complete trusted environment configuration', () => {
    const provider = createEmbeddingProvider({ allow_model_outbound: true }, cloudEnvironment);
    expect(provider?.descriptor).toMatchObject({ model: 'text-embedding-v4', revision: 'text-embedding-v4', runtime: 'dashscope', dimensions: 1024 });
  });

  it('does not construct a provider when trusted outbound permission is off', () => {
    expect(createEmbeddingProvider({ allow_model_outbound: false }, cloudEnvironment)).toBeUndefined();
  });

  it('fails closed for incomplete or unsupported cloud model configuration', () => {
    expect(() => createEmbeddingProvider({ allow_model_outbound: true }, { ...cloudEnvironment, QWEN_EMBEDDING_API_KEY: undefined })).toThrow(/API key/i);
    expect(() => createEmbeddingProvider({ allow_model_outbound: true }, { ...cloudEnvironment, QWEN_EMBEDDING_RUNTIME: undefined })).toThrow(/configuration/i);
    expect(() => createEmbeddingProvider({ allow_model_outbound: true }, { ...cloudEnvironment, QWEN_EMBEDDING_MODEL: 'other-model' })).toThrow(/model/i);
  });

  it('keeps the existing private provider configuration path', () => {
    const provider = createEmbeddingProvider({
      allow_model_outbound: true,
      qwen: { endpoint: 'http://127.0.0.1:9000/v1/embeddings', revision: '0123456789abcdef0123456789abcdef01234567', runtime: 'local-test', dimensions: 2 },
    }, {});
    expect(provider?.descriptor).toMatchObject({ model: 'Qwen/Qwen3-Embedding-0.6B', runtime: 'local-test', dimensions: 2 });
  });
});
