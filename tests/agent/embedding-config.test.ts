import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEmbeddingProvider } from '../../src/agent/embedding-config.js';

const cloudEnvironment = {
  QWEN_EMBEDDING_MODEL: 'text-embedding-v4',
  QWEN_EMBEDDING_ENDPOINT: 'https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings',
  QWEN_EMBEDDING_REVISION: 'text-embedding-v4',
  QWEN_EMBEDDING_DIMENSIONS: '1024',
  QWEN_EMBEDDING_RUNTIME: 'dashscope',
  QWEN_EMBEDDING_API_KEY: 'test-secret',
};
const qwen37Environment = {
  QWEN_EMBEDDING_MODEL: 'qwen3.7-text-embedding',
  QWEN_EMBEDDING_WORKSPACE_ID: 'ws-demo',
  QWEN_EMBEDDING_REVISION: 'qwen3.7-generation-2026-12',
  QWEN_EMBEDDING_DIMENSIONS: '2560',
  QWEN_EMBEDDING_RUNTIME: 'dashscope',
  QWEN_EMBEDDING_API_KEY: 'test-secret',
};

describe('trusted embedding provider configuration', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('selects DashScope only when the trusted host explicitly selects it', () => {
    const provider = createEmbeddingProvider({ allow_model_outbound: true, embedding_provider: 'dashscope' }, cloudEnvironment);
    expect(provider?.descriptor).toMatchObject({ model: 'text-embedding-v4', revision: 'text-embedding-v4', runtime: 'dashscope', dimensions: 1024 });
  });

  it('selects qwen3.7 with a derived Beijing workspace endpoint when explicitly configured', () => {
    const provider = createEmbeddingProvider({ allow_model_outbound: true, embedding_provider: 'dashscope' }, qwen37Environment);
    expect(provider?.descriptor).toMatchObject({ model: 'qwen3.7-text-embedding', revision: 'qwen3.7-generation-2026-12', runtime: 'dashscope', dimensions: 2560 });
  });

  it('rejects an invalid DashScope workspace identifier before creating the provider', () => {
    expect(() => createEmbeddingProvider({ allow_model_outbound: true, embedding_provider: 'dashscope' }, {
      ...qwen37Environment, QWEN_EMBEDDING_WORKSPACE_ID: 'ws-demo.example.com/path',
    })).toThrow(/workspace|endpoint/i);
  });

  it('rejects ambiguous host and cloud environment configuration before any cloud request', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const qwen = { endpoint: 'http://127.0.0.1:9000/v1/embeddings', revision: 'a'.repeat(40), runtime: 'private-qwen', dimensions: 2 };
    expect(() => createEmbeddingProvider({ allow_model_outbound: true, qwen }, cloudEnvironment)).toThrow(/both private.*DashScope|choose embedding_provider explicitly/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('preserves the legacy private-Qwen path when only old local environment fields remain', () => {
    const qwen = { endpoint: 'http://127.0.0.1:9000/v1/embeddings', revision: 'a'.repeat(40), runtime: 'private-qwen', dimensions: 2 };
    const provider = createEmbeddingProvider({ allow_model_outbound: true, qwen }, {
      QWEN_EMBEDDING_ENDPOINT: qwen.endpoint, QWEN_EMBEDDING_REVISION: qwen.revision,
      QWEN_EMBEDDING_DIMENSIONS: '2', QWEN_EMBEDDING_RUNTIME: qwen.runtime,
    });
    expect(provider?.descriptor).toMatchObject({ model: 'Qwen/Qwen3-Embedding-0.6B', revision: qwen.revision, runtime: 'private-qwen' });
  });

  it('fails closed for missing cloud configuration and allows an independent vector generation label', () => {
    expect(() => createEmbeddingProvider({ allow_model_outbound: true, embedding_provider: 'dashscope' }, { ...cloudEnvironment, QWEN_EMBEDDING_API_KEY: undefined })).toThrow(/API key/i);
    expect(() => createEmbeddingProvider({ allow_model_outbound: true, embedding_provider: 'dashscope' }, { ...cloudEnvironment, QWEN_EMBEDDING_RUNTIME: undefined })).toThrow(/configuration/i);
    const provider = createEmbeddingProvider({ allow_model_outbound: true, embedding_provider: 'dashscope' }, { ...cloudEnvironment, QWEN_EMBEDDING_REVISION: 'provider-generation-2026-12' });
    expect(provider?.descriptor.revision).toBe('provider-generation-2026-12');
  });

  it('never creates a cloud provider or sends a request when outbound is disabled', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    expect(createEmbeddingProvider({ allow_model_outbound: false, embedding_provider: 'dashscope' }, cloudEnvironment)).toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('keeps the existing private provider configuration path', () => {
    const provider = createEmbeddingProvider({
      allow_model_outbound: true,
      qwen: { endpoint: 'http://127.0.0.1:9000/v1/embeddings', revision: '0123456789abcdef0123456789abcdef01234567', runtime: 'local-test', dimensions: 2 },
    }, {});
    expect(provider?.descriptor).toMatchObject({ model: 'Qwen/Qwen3-Embedding-0.6B', runtime: 'local-test', dimensions: 2 });
  });

  it('requires explicit trusted DashScope selection when cloud environment variables are present without a private provider', () => {
    expect(() => createEmbeddingProvider({ allow_model_outbound: true }, cloudEnvironment)).toThrow(/explicit.*selection/i);
  });
});
