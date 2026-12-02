import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { validateWorkbenchRequestHeaders } from './http-security.js';

export interface WorkbenchHttpHandlerRequest {
  method: string;
  pathname: string;
  search: string;
  body: unknown;
  signal: AbortSignal;
}

export interface WorkbenchHttpHandlerResponse {
  status: number;
  data: unknown;
}

export interface WorkbenchHttpServerOptions {
  allowedOrigin: string;
  maxBodyBytes: number;
  port?: number;
  maxConcurrentRequests?: number;
  requestTimeoutMs?: number;
  handler: (request: WorkbenchHttpHandlerRequest) => Promise<WorkbenchHttpHandlerResponse>;
}

export interface WorkbenchHttpServer {
  origin: string;
  sessionToken: string;
  close(): Promise<void>;
}

function respond(response: import('node:http').ServerResponse, status: number, data: unknown, close = false): void {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(close ? { Connection: 'close' } : {}),
  });
  response.end(JSON.stringify(data));
}

async function readJsonBody(request: import('node:http').IncomingMessage, limit: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > limit) {
      request.resume();
      throw Object.assign(new Error('Request body too large'), { statusCode: 413 });
    }
    chunks.push(buffer);
  }
  if (size === 0) return undefined;
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown; }
  catch { throw Object.assign(new Error('Invalid JSON'), { statusCode: 400 }); }
}

export async function createWorkbenchHttpServer(options: WorkbenchHttpServerOptions): Promise<WorkbenchHttpServer> {
  const maxConcurrentRequests = options.maxConcurrentRequests ?? 8;
  const requestTimeoutMs = options.requestTimeoutMs ?? 120_000;
  if (!Number.isInteger(maxConcurrentRequests) || maxConcurrentRequests < 1 || !Number.isInteger(requestTimeoutMs) || requestTimeoutMs < 1) {
    throw new Error('Invalid workbench HTTP resource limits');
  }
  const sessionToken = randomBytes(32).toString('base64url');
  let apiOrigin = '';
  let activeRequests = 0;
  const server: Server = createServer((request, response) => {
    if (activeRequests >= maxConcurrentRequests) {
      respond(response, 503, { status: 'ERROR', error: { code: 'INTERNAL_ERROR', message: 'Workbench request capacity reached' } }, true);
      return;
    }
    activeRequests++;
    let deferredRelease = false;
    const releaseSlot = () => { activeRequests = Math.max(0, activeRequests - 1); };
    void (async () => {
      try {
        let parsed: URL;
        try { parsed = new URL(request.url ?? '/', 'http://127.0.0.1'); }
        catch { respond(response, 400, { status: 'INVALID_INPUT', error: { code: 'INVALID_INPUT', message: 'Invalid request URL' } }); return; }
        const allowedHost = new URL(apiOrigin).host;
        const headers = {
          host: request.headers.host,
          origin: request.headers.origin,
          authorization: request.headers.authorization,
          method: request.method ?? 'GET',
          contentType: request.headers['content-type'],
          secFetchSite: request.headers['sec-fetch-site'],
        };
        if (request.socket.remoteAddress !== '127.0.0.1' && request.socket.remoteAddress !== '::ffff:127.0.0.1') {
          respond(response, 403, { error: { code: 'FORBIDDEN', message: 'Local requests only' } });
          return;
        }
        if (parsed.pathname === '/api/session' && request.method === 'POST') {
          if (headers.host !== allowedHost || headers.origin !== options.allowedOrigin) {
            respond(response, 403, { error: { code: 'FORBIDDEN', message: 'Workbench origin required' } });
            return;
          }
          if (headers.contentType?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
            respond(response, 415, { error: { code: 'INVALID_INPUT', message: 'JSON request required' } });
            return;
          }
          try { await readJsonBody(request, options.maxBodyBytes); }
          catch (error) {
            const status = error && typeof error === 'object' && 'statusCode' in error ? Number(error.statusCode) : 400;
            respond(response, status, { status: 'INVALID_INPUT', error: { code: 'INVALID_INPUT', message: status === 413 ? 'Request body too large' : 'Invalid session request' } }, status === 413);
            return;
          }
          respond(response, 200, { token: sessionToken });
          return;
        }
        const guarded = validateWorkbenchRequestHeaders(headers, { allowedHost, allowedOrigin: options.allowedOrigin, token: sessionToken });
        if (!guarded.ok) {
          const forbiddenRequest = guarded.status === 401 || guarded.status === 403;
          const status = forbiddenRequest ? 'FORBIDDEN' : 'INVALID_INPUT';
          respond(response, guarded.status, { status, error: { code: status, message: 'Workbench request rejected' } });
          return;
        }
        let body: unknown;
        try {
          if (['POST', 'PUT', 'PATCH'].includes((request.method ?? '').toUpperCase())) body = await readJsonBody(request, options.maxBodyBytes);
        } catch (error) {
          const status = error && typeof error === 'object' && 'statusCode' in error ? Number(error.statusCode) : 400;
          respond(response, status, { status: 'INVALID_INPUT', error: { code: 'INVALID_INPUT', message: status === 413 ? 'Request body too large' : 'Invalid JSON request' } }, status === 413);
          return;
        }
        const controller = new AbortController();
        response.on('close', () => { if (!response.writableEnded) controller.abort(); });
        const handlerPromise = options.handler({ method: request.method ?? 'GET', pathname: parsed.pathname, search: parsed.search, body, signal: controller.signal });
        let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
        const timedOut = new Promise<null>((resolve) => {
          timeoutHandle = setTimeout(() => { controller.abort(); resolve(null); }, requestTimeoutMs);
        });
        const handlerOutcome = handlerPromise.then((value) => ({ value }), () => ({ failed: true as const }));
        const outcome = await Promise.race([handlerOutcome, timedOut]);
        if (timeoutHandle) clearTimeout(timeoutHandle);
        if (outcome === null) {
          deferredRelease = true;
          void handlerPromise.then(releaseSlot, releaseSlot);
          respond(response, 504, { status: 'ERROR', error: { code: 'INTERNAL_ERROR', message: 'Workbench request timed out' } });
          return;
        }
        if ('failed' in outcome) {
          respond(response, 500, { error: { code: 'INTERNAL_ERROR', message: 'Workbench request failed' } });
          return;
        }
        respond(response, outcome.value.status, outcome.value.data);
      } catch {
        if (!response.destroyed && !response.writableEnded) respond(response, 500, { error: { code: 'INTERNAL_ERROR', message: 'Workbench request failed' } });
      } finally {
        if (!deferredRelease) releaseSlot();
      }
    })();
  });
  server.requestTimeout = requestTimeoutMs;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 4318, '127.0.0.1', () => { server.removeListener('error', reject); resolve(); });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Workbench HTTP server did not bind TCP');
  apiOrigin = `http://127.0.0.1:${address.port}`;
  return {
    origin: apiOrigin,
    sessionToken,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}
