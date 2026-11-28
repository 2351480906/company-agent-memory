/**
 * LLM Chat Provider 适配边界。
 * 业务模块只依赖 ChatCompletionProvider 接口，不耦合特定大模型厂商 SDK（便于兼容 DeepSeek 与后续 Pi Agent SDK）。
 * 凭据由运行环境或本机 .env（严禁提交到 Git）注入，不写入源码；未配置模型时必须明确返回 MODEL_UNAVAILABLE，不得伪造模型输出。
 */
import { existsSync, readFileSync } from 'node:fs';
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
}

export class OpenAICompatibleChatProvider implements ChatCompletionProvider {
  readonly model: string;
  private readonly endpoint: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;

  constructor(config: OpenAICompatibleChatConfig) {
    if (!config.endpoint.trim() || !config.apiKey.trim() || !config.model.trim()) {
      throw new Error('Chat provider requires endpoint, apiKey, and model');
    }
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(config.endpoint.trim());
    } catch {
      throw new Error('Chat provider endpoint must be a valid HTTP(S) URL');
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new Error('Chat provider endpoint must use http or https protocol');
    }
    if (parsedUrl.username || parsedUrl.password) {
      throw new Error('Chat provider endpoint must not embed credentials in URL');
    }
    this.endpoint = parsedUrl.toString();
    this.apiKey = config.apiKey.trim();
    this.model = config.model.trim();
    this.timeoutMs = config.timeoutMs ?? 60_000;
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
        const retryable = response.status === 429 || response.status >= 500;
        throw new ChatProviderUnavailableError(
          `Chat completion HTTP ${response.status}`,
          { retryable },
        );
      }

      const payload = (await response.json()) as {
        choices?: Array<{ message?: { content?: unknown } }>;
      };
      const content = payload.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || !content.trim()) {
        throw new ChatProviderUnavailableError('Chat completion returned empty content', {
          retryable: true,
        });
      }
      return content;
    } catch (error) {
      if (error instanceof ChatProviderUnavailableError) throw error;
      throw new ChatProviderUnavailableError('Chat completion request failed', {
        retryable: true,
        cause: error,
      });
    }
  }
}

/**
 * 零依赖解析 .env 文本内容：忽略空行与 # 注释，支持可选 export 前缀及单/双引号包裹值。
 */
export function parseDotEnvContent(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  const normalized = content.replace(/^\uFEFF/, '');
  for (const rawLine of normalized.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const withoutExport = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
    const eqIndex = withoutExport.indexOf('=');
    if (eqIndex <= 0) continue;

    const key = withoutExport.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

    let value = withoutExport.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    } else {
      const commentIdx = value.indexOf(' #');
      if (commentIdx !== -1) value = value.slice(0, commentIdx).trim();
    }

    result[key] = value;
  }
  return result;
}

/**
 * 读取本地 .env 文件（不存在时静默返回空对象，不修改 process.env）。
 */
export function readLocalEnvFile(filePath: string = resolve(process.cwd(), '.env')): Record<string, string> {
  if (!existsSync(filePath)) return {};
  return parseDotEnvContent(readFileSync(filePath, 'utf8'));
}

function normalizeChatCompletionsEndpoint(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (trimmed.endsWith('/chat/completions')) return trimmed;
  if (trimmed.endsWith('/v1')) return `${trimmed}/chat/completions`;
  return `${trimmed}/v1/chat/completions`;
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
  const merged: Record<string, string | undefined> = { ...fileEnv, ...env };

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
  const parsedTimeout = rawTimeout ? Number(rawTimeout) : undefined;
  const timeoutMs =
    parsedTimeout !== undefined && Number.isFinite(parsedTimeout) && parsedTimeout > 0
      ? parsedTimeout
      : undefined;

  return new OpenAICompatibleChatProvider({
    endpoint,
    apiKey,
    model,
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  });
}
