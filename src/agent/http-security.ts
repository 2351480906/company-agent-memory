import { timingSafeEqual } from 'node:crypto';

export interface WorkbenchRequestHeaders {
  host: string | undefined;
  origin: string | undefined;
  authorization: string | undefined;
  method: string;
  contentType: string | undefined;
  secFetchSite: string | undefined;
}

export interface WorkbenchRequestPolicy {
  allowedHost: string;
  allowedOrigin: string;
  token: string;
}

export type WorkbenchRequestHeaderResult = { ok: true } | { ok: false; status: 401 | 403 | 415 };

function tokenMatches(value: string | undefined, expected: string): boolean {
  if (!value?.startsWith('Bearer ')) return false;
  const provided = Buffer.from(value.slice(7));
  const trusted = Buffer.from(expected);
  return provided.length === trusted.length && timingSafeEqual(provided, trusted);
}

export function validateWorkbenchRequestHeaders(
  headers: WorkbenchRequestHeaders,
  policy: WorkbenchRequestPolicy,
): WorkbenchRequestHeaderResult {
  if (headers.host !== policy.allowedHost) {
    return { ok: false, status: 403 };
  }
  const method = headers.method.toUpperCase();
  if (headers.origin !== undefined ? headers.origin !== policy.allowedOrigin : method !== 'GET' || headers.secFetchSite !== 'same-origin') {
    return { ok: false, status: 403 };
  }
  if (!tokenMatches(headers.authorization, policy.token)) return { ok: false, status: 401 };
  if (['POST', 'PUT', 'PATCH'].includes(method)) {
    const mediaType = headers.contentType?.split(';', 1)[0]?.trim().toLowerCase();
    if (mediaType !== 'application/json') return { ok: false, status: 415 };
  }
  return { ok: true };
}
