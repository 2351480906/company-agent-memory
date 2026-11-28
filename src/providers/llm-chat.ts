/**
 * LLM Chat Provider 适配边界。
 * 业务模块只依赖 ChatCompletionProvider 接口，不耦合特定大模型厂商 SDK（便于兼容 DeepSeek 与后续 Pi Agent SDK）。
 * 凭据由运行环境或本机 .env（严禁提交到 Git）注入，不写入源码；未配置模型时必须明确返回 MODEL_UNAVAILABLE，不得伪造模型输出。
 */
import { readFileSync, statSync } from 'node:fs';
import { isIP } from 'node:net';
import { resolve } from 'node:path';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatCompletionRequest {
  messages: readonly ChatMessage[];
  temperature?: number;
  jsonMode?: boolean;
}

export interface ChatCompletionProvider {
  readonly model: string;
  complete(request: ChatCompletionRequest): Promise<string>;
}

export class ChatProviderUnavailableError extends Error {
  readonly retryable: boolean;

  constructor(message: string, options?: { retryable?: boolean; cause?: unknown }) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'ChatProviderUnavailableError';
    this.retryable = options?.retryable ?? true;
  }
}

export interface OpenAICompatibleChatConfig {
  endpoint: string; // 例如 https://api.deepseek.com/v1/chat/completions
  apiKey: string;
  model: string;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_TIMEOUT_MS = 300_000;
const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MiB

function isLoopbackOrPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost') return true;
  const ipVersion = isIP(host);
  if (ipVersion === 4) {
    const parts = host.split('.').map(Number);
    const [a, b] = parts;
    if (a === 127 || a === 10) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b !== undefined && b >= 16 && b <= 31) return true;
    // 明确拒绝 169.254.0.0/16 云元数据及链路本地地址
    return false;
  }
  if (ipVersion === 6) {
    if (host === '::1') return true;
    // 拒绝 IPv4-mapped IPv6（如 ::ffff:169.254.169.254）、链路本地 fe80::/10 及压缩非 ULA 地址（如 fc::1）
    if (host.includes('.')) return false;
    return /^f[cd][0-9a-f]{2}:/.test(host);
  }
  return false;
}

function validateChatEndpoint(rawEndpoint: string): string {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawEndpoint.trim());
  } catch {
    throw new Error('Chat provider endpoint must be a valid HTTP(S) URL');
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error('Chat provider endpoint must use http or https protocol');
  }
  if (parsedUrl.username || parsedUrl.password) {
    throw new Error('Chat provider endpoint must not embed credentials in URL');
  }
  if (parsedUrl.hash) {
    throw new Error('Chat provider endpoint must not contain a URL fragment');
  }
  if (parsedUrl.protocol === 'http:' && !isLoopbackOrPrivateHost(parsedUrl.hostname)) {
    throw new Error('Plaintext HTTP chat endpoints are only permitted for loopback/private hosts');
  }
  return parsedUrl.toString();
}

function validateTimeoutMs(timeoutMs: number): number {
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new Error(`Chat provider timeoutMs must be an integer between 1 and ${MAX_TIMEOUT_MS}`);
  }
  return timeoutMs;
}

async function readResponseTextBounded(response: Response, maxBytes: number): Promise<string> {
  const contentLength = response.headers.get('content-length');
  if (contentLength) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new ChatProviderUnavailableError('Chat completion response exceeded maximum size limit', {
        retryable: false,
      });
    }
  }

  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new ChatProviderUnavailableError('Chat completion response exceeded maximum size limit', {
        retryable: false,
      });
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new ChatProviderUnavailableError(
            'Chat completion response exceeded maximum size limit',
            { retryable: false },
          );
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

function isRedirectRejectionError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (/redirect/i.test(error.message)) return true;
  if (error.cause instanceof Error && /redirect/i.test(error.cause.message)) return true;
  return false;
}

export class OpenAICompatibleChatProvider implements ChatCompletionProvider {
  readonly model: string;
  private readonly endpoint: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;

  constructor(config: OpenAICompatibleChatConfig) {
    if (!config.endpoint.trim() || !config.apiKey.trim() || !config.model.trim()) {
      throw new Error('Chat provider requires endpoint, apiKey, and model');
    }
    this.endpoint = validateChatEndpoint(config.endpoint);
    this.apiKey = config.apiKey.trim();
    this.model = config.model.trim();
    this.timeoutMs = validateTimeoutMs(config.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const maxBytes = config.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    if (!Number.isInteger(maxBytes) || maxBytes <= 0) {
      throw new Error('Chat provider maxResponseBytes must be a positive integer');
    }
    this.maxResponseBytes = maxBytes;
  }

  async complete(request: ChatCompletionRequest): Promise<string> {
    try {
      const response = await fetch(this.endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          messages: request.messages,
          temperature: request.temperature ?? 0,
          ...(request.jsonMode ? { response_format: { type: 'json_object' } } : {}),
        }),
      });

      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        const retryable = response.status === 429 || response.status >= 500;
        throw new ChatProviderUnavailableError(`Chat completion HTTP ${response.status}`, {
          retryable,
        });
      }

      const bodyText = await readResponseTextBounded(response, this.maxResponseBytes);
      let payload: { choices?: Array<{ message?: { content?: unknown } }> };
      try {
        payload = JSON.parse(bodyText) as {
          choices?: Array<{ message?: { content?: unknown } }>;
        };
      } catch (error) {
        throw new ChatProviderUnavailableError('Chat completion returned invalid JSON payload', {
          retryable: true,
          cause: error,
        });
      }

      const content = payload.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || !content.trim()) {
        throw new ChatProviderUnavailableError('Chat completion returned empty content', {
          retryable: true,
        });
      }
      return content;
    } catch (error) {
      if (error instanceof ChatProviderUnavailableError) throw error;
      const nonRetryable = error instanceof RangeError || isRedirectRejectionError(error);
      throw new ChatProviderUnavailableError('Chat completion request failed', {
        retryable: !nonRetryable,
        cause: error,
      });
    }
  }
}

function parseQuotedDotEnvValue(rawValue: string, quote: '"' | "'"): string {
  let result = '';
  for (let i = 1; i < rawValue.length; i++) {
    const ch = rawValue[i]!;
    if (quote === '"' && ch === '\\' && i + 1 < rawValue.length) {
      const next = rawValue[i + 1]!;
      if (next === 'n') result += '\n';
      else if (next === 'r') result += '\r';
      else if (next === 't') result += '\t';
      else result += next;
      i++;
      continue;
    }
    if (ch === quote) {
      // 允许闭合引号后跟随空白或 # 行尾注释
      const trailing = rawValue.slice(i + 1).trim();
      if (trailing === '' || trailing.startsWith('#')) {
        return result;
      }
      break;
    }
    result += ch;
  }
  return rawValue;
}

/**
 * 零依赖解析 .env 文本内容：剥离 UTF-8 BOM、忽略空行与 # 注释，支持 export 前缀、单/双引号包裹值及行尾注释。
 */
export function parseDotEnvContent(content: string): Record<string, string> {
  const result: Record<string, string> = Object.create(null) as Record<string, string>;
  const normalized = content.replace(/^\uFEFF/, '');
  for (const rawLine of normalized.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const withoutExport = trimmed.replace(/^export\s+/, '');
    const eqIndex = withoutExport.indexOf('=');
    if (eqIndex <= 0) continue;

    const key = withoutExport.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

    const rawValue = withoutExport.slice(eqIndex + 1).trim();
    let value: string;
    if (rawValue.startsWith('"') || rawValue.startsWith("'")) {
      value = parseQuotedDotEnvValue(rawValue, rawValue[0] as '"' | "'");
    } else {
      const commentMatch = /\s+#/.exec(rawValue);
      value = commentMatch ? rawValue.slice(0, commentMatch.index).trim() : rawValue;
    }

    result[key] = value;
  }
  return result;
}

/**
 * 读取本地 .env 普通文件（不存在、为目录或不可读时静默返回空对象，不修改 process.env）。
 */
export function readLocalEnvFile(
  filePath: string = resolve(process.cwd(), '.env'),
): Record<string, string> {
  try {
    if (!statSync(filePath).isFile()) return Object.create(null) as Record<string, string>;
    return parseDotEnvContent(readFileSync(filePath, 'utf8'));
  } catch {
    return Object.create(null) as Record<string, string>;
  }
}

export function normalizeChatCompletionsEndpoint(rawUrl: string): string {
  const parsed = new URL(rawUrl.trim());
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (cleanPath.endsWith('/chat/completions')) {
    parsed.pathname = cleanPath;
  } else if (cleanPath.endsWith('/v1')) {
    parsed.pathname = `${cleanPath}/chat/completions`;
  } else {
    parsed.pathname = `${cleanPath}/v1/chat/completions`;
  }
  return parsed.toString();
}

export interface ChatProviderEnvOptions {
  /** 为 true 时读取本地 .env 作为默认值（显式传入的 env / shell 环境变量优先级更高）。 */
  loadDotEnv?: boolean;
  envFilePath?: string;
}

/**
 * 从运行环境变量（可选合并本地 .env）构造 OpenAI 兼容聊天 Provider。
 * 优先级：LLM_CHAT_* > DEEPSEEK_* > LLM_*；未配置 Key 时返回 null，由上层显式报告 MODEL_UNAVAILABLE。
 */
export function createOpenAICompatibleChatProviderFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
  options: ChatProviderEnvOptions = {},
): OpenAICompatibleChatProvider | null {
  const fileEnv = options.loadDotEnv ? readLocalEnvFile(options.envFilePath) : {};
  const merged: Record<string, string | undefined> = Object.create(null) as Record<
    string,
    string | undefined
  >;
  for (const [k, v] of Object.entries(fileEnv)) {
    merged[k] = v;
  }
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined) merged[k] = v;
  }

  const apiKey =
    merged.LLM_CHAT_API_KEY?.trim() ||
    merged.DEEPSEEK_API_KEY?.trim() ||
    merged.LLM_API_KEY?.trim();
  if (!apiKey) return null;

  const explicitEndpoint =
    merged.LLM_CHAT_ENDPOINT?.trim() ||
    merged.DEEPSEEK_ENDPOINT?.trim();
  const baseUrl = merged.LLM_BASE_URL?.trim();
  const endpoint = explicitEndpoint
    ? explicitEndpoint
    : baseUrl
      ? normalizeChatCompletionsEndpoint(baseUrl)
      : 'https://api.deepseek.com/v1/chat/completions';

  const model =
    merged.LLM_CHAT_MODEL?.trim() ||
    merged.DEEPSEEK_MODEL?.trim() ||
    merged.LLM_MODEL?.trim() ||
    'deepseek-chat';

  const rawTimeout = merged.LLM_CHAT_TIMEOUT_MS?.trim();
  let timeoutMs: number | undefined;
  if (rawTimeout) {
    const parsedTimeout = Number(rawTimeout);
    timeoutMs = validateTimeoutMs(parsedTimeout);
  }

  return new OpenAICompatibleChatProvider({
    endpoint,
    apiKey,
    model,
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  });
}
