import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QwenHttpEmbeddingProvider, qwenQueryText } from '../../src/providers/qwen-http.js';

const servers: ReturnType<typeof createServer>[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
    await once(server, 'close');
  }
});

async function fixture(handler: (body: { input: string[] }, response: ServerResponse, request: IncomingMessage) => void) {
  const requests: { input: string[]; model?: string; authorization: string | undefined }[] = [];
  const server = createServer((request, response) => {
    let text = '';
    request.setEncoding('utf8');
    request.on('data', chunk => { text += chunk; });
    request.on('end', () => {
      const body = JSON.parse(text) as { input: string[]; model?: string };
      requests.push({ ...body, authorization: request.headers.authorization });
      handler(body, response, request);
    });
  });
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test port');
  const provider = new QwenHttpEmbeddingProvider({
    endpoint: `http://127.0.0.1:${address.port}/v1/embeddings`,
    revision: '0123456789abcdef0123456789abcdef01234567',
    runtime: 'test-inference-v1', dimensions: 2, apiKey: 'test-secret', timeoutMs: 200,
  });
  return { provider, requests, endpoint: `http://127.0.0.1:${address.port}/v1/embeddings` };
}

function embeddings(response: ServerResponse, input: string[], vectors = input.map((_, index) => [index + 1, 1])) {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify({
    model: 'Qwen/Qwen3-Embedding-0.6B',
    data: vectors.map((embedding, index) => ({ embedding, index })).reverse(),
    usage: { prompt_tokens: 1, total_tokens: 1 },
  }));
}

describe('private HTTP Qwen embedding adapter', () => {
  it.each([
    'localhost', 'embedding', 'model.internal', 'model.local', 'model.lan',
    'model.home.arpa', 'model.localhost', '8.8.8.8', '[2606:4700:4700::1111]',
    '[2001:db8::1]', '[fc::1]', '[fd::1]', '[fe80::1]', '[::ffff:127.0.0.1]',
  ])('rejects non-whitelisted endpoint %s without network access', hostname => {
    expect(() => new QwenHttpEmbeddingProvider({
      endpoint: `http://${hostname}/v1/embeddings`,
      revision: '0123456789abcdef0123456789abcdef01234567',
      runtime: 'test-inference-v1', dimensions: 2,
    })).toThrow(/local\/private/);
  });

  it.each(['127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.0.1', '[::1]', '[fc00::1]', '[fdff:ffff::1]'])('accepts private IP literal %s without network access', hostname => {
    expect(() => new QwenHttpEmbeddingProvider({
      endpoint: `http://${hostname}/v1/embeddings`,
      revision: '0123456789abcdef0123456789abcdef01234567',
      runtime: 'test-inference-v1', dimensions: 2,
    })).not.toThrow();
  });

  it('uses a direct local connection independently of global fetch dispatchers', async () => {
    const { provider, requests } = await fixture((body, response) => embeddings(response, body.input));
    vi.stubGlobal('fetch', () => { throw new Error('Global fetch may use an external proxy dispatcher'); });
    await expect(provider.embed(['document'])).resolves.toEqual([[1, 1]]);
    expect(requests).toHaveLength(2);
  });

  it('probes once and restores response index order without sending document instructions', async () => {
    const { provider, requests } = await fixture((body, response) => embeddings(response, body.input));
    await expect(provider.embed(['first', 'second'])).resolves.toEqual([[1, 1], [2, 1]]);
    await expect(provider.embed(['third'])).resolves.toEqual([[1, 1]]);
    expect(requests).toHaveLength(3);
    expect(requests.every(request => request.model === 'Qwen/Qwen3-Embedding-0.6B')).toBe(true);
    expect(requests.every(request => request.authorization === 'Bearer test-secret')).toBe(true);
    expect(requests[1]?.input).toEqual(['first', 'second']);
    expect(requests[1]?.input[0]).not.toContain('<Instruct>');
    expect(qwenQueryText('机器人', '查找主营业务')).toBe('<Instruct>: 查找主营业务\n<Query>: 机器人');
  });

  it.each([
    ['duplicate index', [{ embedding: [1, 1], index: 0 }, { embedding: [2, 1], index: 0 }], 'Qwen/Qwen3-Embedding-0.6B'],
    ['missing index', [{ embedding: [1, 1], index: 1 }], 'Qwen/Qwen3-Embedding-0.6B'],
    ['wrong model', [{ embedding: [1, 1], index: 0 }], 'other/model'],
    ['wrong dimensions', [{ embedding: [1, 1, 1], index: 0 }], 'Qwen/Qwen3-Embedding-0.6B'],
    ['zero vector', [{ embedding: [0, 0], index: 0 }], 'Qwen/Qwen3-Embedding-0.6B'],
    ['non-finite vector', [{ embedding: [null, 1], index: 0 }], 'Qwen/Qwen3-Embedding-0.6B'],
  ])('rejects %s', async (_name, data, model) => {
    const { provider } = await fixture((_body, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ model: model ?? 'Qwen/Qwen3-Embedding-0.6B', data }));
    });
    await expect(provider.embed(['document'])).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
  });

  it('rejects timeout and redirects without following them', async () => {
    const timeout = await fixture((_body, _response) => {});
    await expect(timeout.provider.embed(['document'])).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    const destination = await fixture((body, response) => embeddings(response, body.input));
    const redirect = await fixture((_body, response) => {
      response.writeHead(302, { location: destination.endpoint });
      response.end();
    });
    await expect(redirect.provider.embed(['document'])).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    expect(destination.requests).toHaveLength(0);
  });
});
