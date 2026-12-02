import { describe, expect, it } from 'vitest';
import { validateWorkbenchRequestHeaders } from '../../src/agent/http-security.js';

const allowed = {
  host: '127.0.0.1:4318',
  origin: 'http://127.0.0.1:5173',
  authorization: 'Bearer test-token',
  method: 'POST',
  contentType: 'application/json',
  secFetchSite: 'same-origin',
};
const policy = { allowedHost: '127.0.0.1:4318', allowedOrigin: 'http://127.0.0.1:5173', token: 'test-token' };

describe('workbench HTTP request guard', () => {
  it('accepts an exact local origin, host, JSON request and session token', () => {
    expect(validateWorkbenchRequestHeaders(allowed, policy)).toEqual({ ok: true });
  });

  it.each([
    ['wrong Host', { host: 'localhost:4318' }],
    ['wrong Origin', { origin: 'http://evil.example' }],
    ['null Origin', { origin: 'null' }],
    ['missing Origin on a write', { origin: undefined }],
  ])('rejects %s before business handling', (_label, override) => {
    expect(validateWorkbenchRequestHeaders({ ...allowed, ...override }, policy)).toEqual({ ok: false, status: 403 });
  });

  it('accepts a same-origin browser GET without Origin when Fetch Metadata says same-origin', () => {
    expect(validateWorkbenchRequestHeaders({ ...allowed, method: 'GET', origin: undefined, contentType: undefined }, policy)).toEqual({ ok: true });
  });

  it.each(['cross-site', 'same-site', undefined])('rejects a GET without Origin when Fetch Metadata is %s', (secFetchSite) => {
    expect(validateWorkbenchRequestHeaders({ ...allowed, method: 'GET', origin: undefined, contentType: undefined, secFetchSite }, policy)).toEqual({ ok: false, status: 403 });
  });

  it.each([
    ['missing token', undefined],
    ['wrong token', 'Bearer guessed'],
  ])('rejects %s', (_label, authorization) => {
    expect(validateWorkbenchRequestHeaders({ ...allowed, authorization }, policy)).toEqual({ ok: false, status: 401 });
  });

  it('rejects non-JSON write requests', () => {
    expect(validateWorkbenchRequestHeaders({ ...allowed, contentType: 'text/plain' }, policy)).toEqual({ ok: false, status: 415 });
  });
});
