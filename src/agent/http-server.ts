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
  handler: (request: WorkbenchHttpHandlerRequest) => Promise<WorkbenchHttpHandlerResponse>;
}

export interface WorkbenchHttpServer {
  origin: string;
  sessionToken: string;
  close(): Promise<void>;
}

function respond(response: import('node:http').ServerResponse, status: number, data: unknown): void {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(data));
}

async function readJsonBody(request: import('node:http').IncomingMessage, limit: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > limit) throw Object.assign(new Error('Request body too large'), { statusCode: 413 });
    chunks.push(buffer);
  }
  if (size === 0) return undefined;
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown; }
  catch { throw Object.assign(new Error('Invalid JSON'), { statusCode: 400 }); }
}

export async function createWorkbenchHttpServer(options: WorkbenchHttpServerOptions): Promise<WorkbenchHttpServer> {
  const sessionToken = randomBytes(32).toString('base64url');
  let apiOrigin = '';
  const server: Server = createServer(async (request, response) => {
    const parsed = new URL(request.url ?? '/', 'http://127.0.0.1');
    const allowedHost = new URL(apiOrigin).host;
    const headers = {
      host: request.headers.host,
      origin: request.headers.origin,
      authorization: request.headers.authorization,
      method: request.method ?? 'GET',
      contentType: request.headers['content-type'],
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
      catch { respond(response, 400, { error: { code: 'INVALID_INPUT', message: 'Invalid session request' } }); return; }
      respond(response, 200, { token: sessionToken });
      return;
    }
    const guarded = validateWorkbenchRequestHeaders(headers, { allowedHost, allowedOrigin: options.allowedOrigin, token: sessionToken });
    if (!guarded.ok) {
      respond(response, guarded.status, { error: { code: guarded.status === 401 ? 'FORBIDDEN' : 'INVALID_INPUT', message: guarded.status === 401 ? 'Local session required' : 'Workbench request rejected' } });
      return;
    }
    let body: unknown;
    try {
      if (['POST', 'PUT', 'PATCH'].includes((request.method ?? '').toUpperCase())) body = await readJsonBody(request, options.maxBodyBytes);
    } catch (error) {
      const status = error && typeof error === 'object' && 'statusCode' in error ? Number(error.statusCode) : 400;
      respond(response, status, { error: { code: status === 413 ? 'INVALID_INPUT' : 'INVALID_INPUT', message: status === 413 ? 'Request body too large' : 'Invalid JSON request' } });
      return;
    }
    const controller = new AbortController();
    response.on('close', () => { if (!response.writableEnded) controller.abort(); });
    try {
      const result = await options.handler({ method: request.method ?? 'GET', pathname: parsed.pathname, search: parsed.search, body, signal: controller.signal });
      respond(response, result.status, result.data);
    } catch {
      respond(response, 500, { error: { code: 'INTERNAL_ERROR', message: 'Workbench request failed' } });
    }
  });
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
