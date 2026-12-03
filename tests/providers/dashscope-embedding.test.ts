import { afterEach, describe, expect, it, vi } from 'vitest';
import { DashScopeEmbeddingProvider } from '../../src/providers/dashscope-embedding.js';

const endpoint = 'https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings';
const model = 'text-embedding-v4';
const revision = 'provider-generation-2026-12';

afterEach(() => vi.unstubAllGlobals());

function provider() {
  return new DashScopeEmbeddingProvider({
    endpoint, model: 'text-embedding-v4', revision, runtime: 'dashscope', dimensions: 1024, apiKey: 'test-secret',
  });
}

function response(input: string[], model = 'text-embedding-v4', dimensions = 1024): Response {
  return new Response(JSON.stringify({
    model,
    data: input.map((_, index) => ({ index, embedding: Array.from({ length: dimensions }, (_value, dim) => dim === 0 ? index + 1 : 1) })).reverse(),
  }), { status: 200, headers: { 'content-type': 'application/json' } });
}

describe('DashScope text-embedding-v4 provider', () => {
  it('sends the pinned model, input, dimensions and API key and restores vector order', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const body = JSON.parse(String(init.body)) as { input: string[] };
      return response(body.input);
    });

    const result = await provider().embed(['first', 'second']);

    expect(result).toHaveLength(2);
    expect(result[0]).toHaveLength(1024);
    expect(result[0]?.[0]).toBe(1);
    expect(result[1]?.[0]).toBe(2);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({
      url: new URL(endpoint),
      init: {
        method: 'POST', redirect: 'manual',
        headers: { authorization: 'Bearer test-secret', 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ model: 'text-embedding-v4', input: ['first', 'second'], dimensions: 1024, encoding_format: 'float' }),
      },
    });
    expect(provider().descriptor).toMatchObject({ model: 'text-embedding-v4', revision, runtime: 'dashscope', dimensions: 1024 });
  });

  it.each([
    'https://example.com/compatible-mode/v1/embeddings',
    'http://dashscope.aliyuncs.com/compatible-mode/v1/embeddings',
    'https://dashscope.aliyuncs.com/other',
    'https://user:password@dashscope.aliyuncs.com/compatible-mode/v1/embeddings',
    'https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings?redirect=https://example.com',
  ])('rejects unapproved endpoint %s before making a request', endpointValue => {
    expect(() => new DashScopeEmbeddingProvider({ endpoint: endpointValue, model: 'text-embedding-v4', revision, runtime: 'dashscope', dimensions: 1024, apiKey: 'test-secret' })).toThrow();
  });

  it('rejects a missing API key, unsupported model binding and unsupported dimension', () => {
    expect(() => new DashScopeEmbeddingProvider({ endpoint, model: 'text-embedding-v4', revision, runtime: 'dashscope', dimensions: 1024, apiKey: '' })).toThrow(/API key/i);
    expect(() => new DashScopeEmbeddingProvider({ endpoint, model: 'text-embedding-v4', revision: '', runtime: 'dashscope', dimensions: 1024, apiKey: 'test-secret' })).toThrow(/revision/i);
    expect(() => new DashScopeEmbeddingProvider({ endpoint, model: 'text-embedding-v4', revision, runtime: 'dashscope', dimensions: 1000, apiKey: 'test-secret' })).toThrow(/dimension/i);
  });

  it('maps provider errors and malformed responses to MODEL_UNAVAILABLE without exposing response content', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: { message: 'private provider detail' } }), { status: 401 }));
    await expect(provider().embed(['synthetic text'])).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    await expect(provider().embed(['synthetic text'])).rejects.not.toThrow(/private provider detail|test-secret/);

    vi.stubGlobal('fetch', async () => response(['probe'], 'wrong-model'));
    await expect(provider().embed(['synthetic text'])).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
  });

  it.each([
    ['wrong dimensions', response(['probe'], 'text-embedding-v4', 2)],
    ['duplicate index', new Response(JSON.stringify({ model, data: [{ index: 0, embedding: Array(1024).fill(1) }, { index: 0, embedding: Array(1024).fill(1) }] }), { status: 200 })],
    ['missing index', new Response(JSON.stringify({ model, data: [{ index: 1, embedding: Array(1024).fill(1) }] }), { status: 200 })],
    ['zero vector', new Response(JSON.stringify({ model, data: [{ index: 0, embedding: Array(1024).fill(0) }] }), { status: 200 })],
  ])('rejects a %s response', async (_case, invalidResponse) => {
    vi.stubGlobal('fetch', async () => invalidResponse);
    await expect(provider().embed(['synthetic text'])).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
  });

  it('rejects more than ten inputs and rejects redirects without following them', async () => {
    const fetchMock = vi.fn(async () => new Response('', { status: 302, headers: { location: 'https://example.com/steal' } }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(provider().embed(Array.from({ length: 11 }, (_, index) => String(index)))).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    await expect(provider().embed(['synthetic text'])).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('DashScope qwen3.7-text-embedding provider', () => {
  it('uses the workspace-compatible endpoint and accepts the model dimension contract', async () => {
    const endpoint = 'https://ws-demo.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/embeddings';
    const provider = new DashScopeEmbeddingProvider({
      endpoint, model: 'qwen3.7-text-embedding', revision: 'qwen3.7-generation-2026-12', runtime: 'dashscope', dimensions: 2560, apiKey: 'test-secret',
    });
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
      calls.push({ url: String(url), body: JSON.parse(String(init.body)) });
      const body = JSON.parse(String(init.body)) as { input: string[] };
      return response(body.input, 'qwen3.7-text-embedding', 2560);
    });

    const vectors = await provider.embed(['first']);

    expect(vectors[0]).toHaveLength(2560);
    expect(calls[1]).toEqual({
      url: endpoint,
      body: { model: 'qwen3.7-text-embedding', input: ['first'], dimensions: 2560, encoding_format: 'float' },
    });
    expect(provider.descriptor).toMatchObject({ model: 'qwen3.7-text-embedding', dimensions: 2560, runtime: 'dashscope' });
  });

  it('accepts up to twenty inputs, the documented qwen3.7 batch size', async () => {
    const provider = new DashScopeEmbeddingProvider({
      endpoint: 'https://ws-demo.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/embeddings',
      model: 'qwen3.7-text-embedding', revision, runtime: 'dashscope', dimensions: 256, apiKey: 'test-secret',
    });
    vi.stubGlobal('fetch', async (_url: URL, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { input: string[] };
      return response(body.input, 'qwen3.7-text-embedding', 256);
    });
    await expect(provider.embed(Array.from({ length: 20 }, (_, index) => String(index)))).resolves.toHaveLength(20);
  });
});
