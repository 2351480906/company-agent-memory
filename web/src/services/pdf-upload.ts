/**
 * Local PDF preprocessing upload & polling helper integrated from origin/feature/pdf-upload-ui.
 * Handles /api/pdf/upload, /api/pdf/jobs/{id} with exponential backoff, decoupled /api/pdf/markdown fetch,
 * per-request timeouts covering response body parsing, and AbortController cleanup.
 */

export const PDF_POLL_CONFIG = {
  initialMs: 800,
  intervalMs: 1500,
  maxIntervalMs: 5000,
  maxWaitMs: 10 * 60 * 1000,
  uploadTimeoutMs: 60_000,
  pollRequestTimeoutMs: 15_000,
  markdownTimeoutMs: 30_000,
};

export const UPLOAD_COMPANY_OPTIONS = [
  { value: '', label: '本地解析目录 · 默认未归属' },
  { value: 'C001', label: '本地解析目录 · C001' },
  { value: 'C002', label: '本地解析目录 · C002' },
  { value: 'C003', label: '本地解析目录 · C003' },
  { value: 'C004', label: '本地解析目录 · C004' },
] as const;

export interface LocalPreviewState {
  name: string;
  text: string;
  origin?: 'local' | 'reused' | 'converted' | 'needs_review';
  savedPath?: string | undefined;
  meta?: string | undefined;
}

export class RequestTimeoutError extends Error {
  constructor(message = '请求超时') {
    super(message);
    this.name = 'RequestTimeoutError';
  }
}

async function parseJsonSafe(res: Response): Promise<Record<string, unknown> | null> {
  const contentType = res.headers?.get?.('content-type') || '';
  if (contentType && !contentType.toLowerCase().includes('application/json')) {
    return null;
  }
  try {
    const parsed: unknown = await res.json();
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  parentSignal: AbortSignal,
): Promise<{ res: Response; data: Record<string, unknown> | null }> {
  if (parentSignal.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  const reqController = new AbortController();
  let timedOut = false;
  let settled = false;
  let rejectOnAbort: ((err: unknown) => void) | null = null;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    rejectOnAbort = reject;
  });
  const onParentAbort = () => {
    reqController.abort();
    if (!settled) {
      rejectOnAbort?.(new DOMException('Aborted', 'AbortError'));
    }
  };
  parentSignal.addEventListener('abort', onParentAbort, { once: true });
  const timerId = window.setTimeout(() => {
    timedOut = true;
    reqController.abort();
    if (!settled && !parentSignal.aborted) {
      rejectOnAbort?.(new RequestTimeoutError());
    }
  }, Math.max(1, timeoutMs));
  try {
    const res = await Promise.race([
      fetch(url, { ...init, signal: reqController.signal }),
      abortPromise,
    ]);
    // Keep timeout timer AND parent AbortController active throughout response body download & JSON parsing
    const data = await Promise.race([parseJsonSafe(res), abortPromise]);
    return { res, data };
  } catch (err) {
    if (timedOut && !parentSignal.aborted) {
      throw new RequestTimeoutError();
    }
    throw err;
  } finally {
    settled = true;
    window.clearTimeout(timerId);
    parentSignal.removeEventListener('abort', onParentAbort);
  }
}

export function formatHttpError(status: number, detail?: string): string {
  if (detail) return detail;
  if (status === 400) return '文件格式或请求参数无效（HTTP 400）。';
  if (status === 404) return '后台解析任务或目标文件不存在/已过期清理（HTTP 404），请重新上传。';
  if (status === 413) return 'PDF 文件大小超出服务端限制（HTTP 413）。';
  if (status === 429) return '后台解析队列已满或并发请求过多，请稍后重试（HTTP 429）。';
  if (status === 502 || status === 503 || status === 504) {
    return `本地 PDF 解析服务不可用或代理异常（HTTP ${status}），请确认 start_pdf_service.ps1 正在运行。`;
  }
  return `PDF 上传或解析请求失败（HTTP ${status}）。`;
}

export function downloadMarkdownText(filename: string, text: string): void {
  const base = filename.replace(/\.pdf$/i, '') + '.md';
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = base;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
