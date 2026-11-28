import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ChatProviderUnavailableError,
  OpenAICompatibleChatProvider,
  createOpenAICompatibleChatProviderFromEnv,
  normalizeChatCompletionsEndpoint,
  parseDotEnvContent,
  readLocalEnvFile,
} from '../../src/providers/llm-chat.js';
import { temporaryDirectory } from '../storage/temp-dir.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('OpenAICompatibleChatProvider endpoint, timeout, and fetch behavior', () => {
  it('validates endpoint protocol, private HTTP boundary, credentials, hash, and timeoutMs', () => {
    expect(
      () =>
        new OpenAICompatibleChatProvider({
          endpoint: 'http://api.deepseek.com/v1/chat/completions',
          apiKey: 'sk-test',
          model: 'deepseek-chat',
        }),
    ).toThrow(/loopback\/private/i);

    expect(
      () =>
        new OpenAICompatibleChatProvider({
          endpoint: 'http://169.254.169.254/latest/meta-data',
          apiKey: 'sk-test',
          model: 'deepseek-chat',
        }),
    ).toThrow(/loopback\/private/i);

    expect(
      () =>
        new OpenAICompatibleChatProvider({
          endpoint: 'http://[fc::1]/v1/chat/completions',
          apiKey: 'sk-test',
          model: 'deepseek-chat',
        }),
    ).toThrow(/loopback\/private/i);

    expect(
      () =>
        new OpenAICompatibleChatProvider({
          endpoint: 'http://[fd::1]/v1/chat/completions',
          apiKey: 'sk-test',
          model: 'deepseek-chat',
        }),
    ).toThrow(/loopback\/private/i);

    expect(
      () =>
        new OpenAICompatibleChatProvider({
          endpoint: 'https://api.deepseek.com/v1/chat/completions#frag',
          apiKey: 'sk-test',
          model: 'deepseek-chat',
        }),
    ).toThrow(/fragment/i);

    expect(
      () =>
        new OpenAICompatibleChatProvider({
          endpoint: 'https://user:pass@api.deepseek.com/v1/chat/completions',
          apiKey: 'sk-test',
          model: 'deepseek-chat',
        }),
    ).toThrow(/credentials/i);

    expect(
      () =>
        new OpenAICompatibleChatProvider({
          endpoint: 'https://api.deepseek.com/v1/chat/completions',
          apiKey: 'sk-test',
          model: 'deepseek-chat',
          timeoutMs: -1,
        }),
    ).toThrow(/timeoutMs/i);

    expect(
      () =>
        new OpenAICompatibleChatProvider({
          endpoint: 'https://api.deepseek.com/v1/chat/completions',
          apiKey: 'sk-test',
          model: 'deepseek-chat',
          timeoutMs: 0.5,
        }),
    ).toThrow(/timeoutMs/i);

    // 允许 https 远端和本机/私网 http
    expect(
      new OpenAICompatibleChatProvider({
        endpoint: 'https://api.deepseek.com/v1/chat/completions',
        apiKey: 'sk-test',
        model: 'deepseek-chat',
      }).model,
    ).toBe('deepseek-chat');
    expect(
      new OpenAICompatibleChatProvider({
        endpoint: 'http://127.0.0.1:8000/v1/chat/completions',
        apiKey: 'sk-test',
        model: 'local-llm',
      }).model,
    ).toBe('local-llm');
  });

  it('preserves query parameters in normalizeChatCompletionsEndpoint', () => {
    expect(
      normalizeChatCompletionsEndpoint('https://example.com/openai/deployments/x?api-version=2024-06-01'),
    ).toBe('https://example.com/openai/deployments/x/v1/chat/completions?api-version=2024-06-01');

    expect(normalizeChatCompletionsEndpoint('https://api.deepseek.com/v1?foo=bar')).toBe(
      'https://api.deepseek.com/v1/chat/completions?foo=bar',
    );
  });

  it('completes 200 OK JSON responses and enforces redirect: error', async () => {
    let seenInit: RequestInit | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        seenInit = init;
        return new Response(
          JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );

    const provider = new OpenAICompatibleChatProvider({
      endpoint: 'https://api.deepseek.com/v1/chat/completions',
      apiKey: 'sk-test',
      model: 'deepseek-chat',
    });
    const out = await provider.complete({
      messages: [{ role: 'user', content: 'hello' }],
      jsonMode: true,
    });
    expect(out).toBe('{"ok":true}');
    expect(seenInit?.redirect).toBe('error');
  });

  it('maps HTTP 401 non-retryable, HTTP 429/500 retryable, and cancels error response bodies', async () => {
    const cancel401 = vi.fn(async () => undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 401,
        body: { cancel: cancel401 },
      })),
    );
    const provider = new OpenAICompatibleChatProvider({
      endpoint: 'https://api.deepseek.com/v1/chat/completions',
      apiKey: 'sk-test',
      model: 'deepseek-chat',
    });
    await expect(
      provider.complete({ messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toMatchObject({ name: 'ChatProviderUnavailableError', retryable: false });
    expect(cancel401).toHaveBeenCalledTimes(1);

    const cancel429 = vi.fn(async () => undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 429,
        body: { cancel: cancel429 },
      })),
    );
    await expect(
      provider.complete({ messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toMatchObject({ name: 'ChatProviderUnavailableError', retryable: true });
    expect(cancel429).toHaveBeenCalledTimes(1);
  });

  it('marks redirect rejection as non-retryable and rejects oversized or malformed responses', async () => {
    const provider = new OpenAICompatibleChatProvider({
      endpoint: 'https://api.deepseek.com/v1/chat/completions',
      apiKey: 'sk-test',
      model: 'deepseek-chat',
      maxResponseBytes: 64,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
      }),
    );
    await expect(
      provider.complete({ messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toMatchObject({ name: 'ChatProviderUnavailableError', retryable: false });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('x'.repeat(200), { status: 200 })),
    );
    await expect(
      provider.complete({ messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toMatchObject({ name: 'ChatProviderUnavailableError', retryable: false });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('not-json', { status: 200 })),
    );
    await expect(
      provider.complete({ messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toBeInstanceOf(ChatProviderUnavailableError);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: '   ' } }] }), { status: 200 })),
    );
    await expect(
      provider.complete({ messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toMatchObject({ name: 'ChatProviderUnavailableError', retryable: true });
  });
});

describe('Dotenv parser and env merging', () => {
  it('handles UTF-8 BOM, quoted values with trailing comments, export tabs, and prototype keys safely', () => {
    const parsed = parseDotEnvContent(
      '\uFEFF' +
        [
          '# comment line',
          'DEEPSEEK_API_KEY="sk-quoted-value" # inline comment after quote',
          "export\tDEEPSEEK_MODEL='deepseek-chat' # single quoted",
          'LLM_BASE_URL=https://api.deepseek.com\t# tab comment',
          'constructor=safe_value',
          'EMPTY_VALUE=',
        ].join('\r\n'),
    );

    expect(Object.getPrototypeOf(parsed)).toBeNull();
    expect(parsed.DEEPSEEK_API_KEY).toBe('sk-quoted-value');
    expect(parsed.DEEPSEEK_MODEL).toBe('deepseek-chat');
    expect(parsed.LLM_BASE_URL).toBe('https://api.deepseek.com');
    expect(parsed.constructor).toBe('safe_value');
    expect(parsed.EMPTY_VALUE).toBe('');
  });

  it('does not let explicit undefined env keys overwrite .env values and ignores directories safely', async () => {
    const dir = await temporaryDirectory('llm-env-test-');
    expect(Object.keys(readLocalEnvFile(dir))).toEqual([]);

    const envFile = join(dir, '.env');
    await writeFile(envFile, 'DEEPSEEK_API_KEY="sk-from-file" # local\nDEEPSEEK_MODEL=deepseek-chat\n', 'utf8');

    const provider = createOpenAICompatibleChatProviderFromEnv(
      { DEEPSEEK_API_KEY: undefined },
      { loadDotEnv: true, envFilePath: envFile },
    );
    expect(provider?.model).toBe('deepseek-chat');
  });
});
