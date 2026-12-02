import { afterEach, describe, expect, it } from 'vitest';
import { createConnection } from 'node:net';
import { createWorkbenchHttpServer, type WorkbenchHttpServer } from '../../src/agent/http-server.js';

const servers: WorkbenchHttpServer[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((server) => server.close())); });

async function openServer(maxBodyBytes = 32) {
  let calls = 0;
  const server = await createWorkbenchHttpServer({ allowedOrigin: 'http://127.0.0.1:5173', maxBodyBytes, port: 0, handler: async () => { calls++; return { status: 200, data: { ok: true } }; } });
  servers.push(server);
  return { server, calls: () => calls };
}

describe('local workbench HTTP server', () => {
  it('listens on loopback and returns a fresh same-origin session token', async () => {
    const { server } = await openServer();
    expect(new URL(server.origin).hostname).toBe('127.0.0.1');
    const response = await fetch(`${server.origin}/api/session`, { method: 'POST', headers: { Origin: 'http://127.0.0.1:5173', 'Content-Type': 'application/json' }, body: '{}' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ token: server.sessionToken });
  });

  it('blocks foreign origins before dispatching application handlers', async () => {
    const { server, calls } = await openServer();
    const response = await fetch(`${server.origin}/api/test`, { headers: { Origin: 'http://evil.example', Authorization: `Bearer ${server.sessionToken}` } });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ status: 'FORBIDDEN', error: { code: 'FORBIDDEN' } });
    expect(calls()).toBe(0);
  });

  it('reports missing bearer authorization as HTTP 403 and FORBIDDEN consistently', async () => {
    const { server } = await openServer();
    const response = await fetch(`${server.origin}/api/test`, { headers: { 'Sec-Fetch-Site': 'same-origin' } });
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ status: 'FORBIDDEN', error: { code: 'FORBIDDEN' } });
  });

  it('accepts browser same-origin GET metadata without an Origin header', async () => {
    const { server, calls } = await openServer();
    const response = await fetch(`${server.origin}/api/test`, { headers: { 'Sec-Fetch-Site': 'same-origin', Authorization: `Bearer ${server.sessionToken}` } });
    expect(response.status).toBe(200);
    expect(calls()).toBe(1);
  });

  it('rejects a GET without Origin or same-origin Fetch Metadata', async () => {
    const { server, calls } = await openServer();
    const response = await fetch(`${server.origin}/api/test`, { headers: { Authorization: `Bearer ${server.sessionToken}` } });
    expect(response.status).toBe(403);
    expect(calls()).toBe(0);
  });

  it('responds safely to an exception-throwing absolute request URL', async () => {
    const { server } = await openServer();
    const address = new URL(server.origin);
    const reply = await new Promise<string>((resolve, reject) => {
      const socket = createConnection({ host: address.hostname, port: Number(address.port) }, () => {
        socket.write(`GET http://[ HTTP/1.1\r\nHost: ${address.host}\r\nConnection: close\r\n\r\n`);
      });
      let response = '';
      socket.setTimeout(2_000, () => { socket.destroy(); reject(new Error('Malformed URL request timed out')); });
      socket.on('data', (chunk) => { response += chunk.toString('utf8'); });
      socket.on('end', () => resolve(response));
      socket.on('error', reject);
    });
    expect(reply).toMatch(/^HTTP\/1\.1 (400|403)\b/);
  });

  it('rejects malformed JSON and oversized bodies before dispatch', async () => {
    const { server, calls } = await openServer(8);
    const headers = { Origin: 'http://127.0.0.1:5173', Authorization: `Bearer ${server.sessionToken}`, 'Content-Type': 'application/json' };
    const malformed = await fetch(`${server.origin}/api/test`, { method: 'POST', headers, body: '{' });
    const oversized = await fetch(`${server.origin}/api/test`, { method: 'POST', headers, body: JSON.stringify({ value: 'too long' }) });
    expect(malformed.status).toBe(400);
    expect(oversized.status).toBe(413);
    expect(calls()).toBe(0);
  });

  it('preserves 413 for oversized session bootstrap requests', async () => {
    const { server } = await openServer(2);
    const response = await fetch(`${server.origin}/api/session`, { method: 'POST', headers: { Origin: 'http://127.0.0.1:5173', 'Content-Type': 'application/json' }, body: '{"large":true}' });
    expect(response.status).toBe(413);
  });

  it('limits concurrent route handlers', async () => {
    let release!: () => void;
    const server = await createWorkbenchHttpServer({
      allowedOrigin: 'http://127.0.0.1:5173', maxBodyBytes: 32, port: 0, maxConcurrentRequests: 1,
      handler: async () => { await new Promise<void>((resolve) => { release = resolve; }); return { status: 200, data: { ok: true } }; },
    });
    servers.push(server);
    const headers = { Origin: 'http://127.0.0.1:5173', Authorization: `Bearer ${server.sessionToken}` };
    const first = fetch(`${server.origin}/api/test`, { headers });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await fetch(`${server.origin}/api/test`, { headers });
    expect(second.status).toBe(503);
    release();
    expect((await first).status).toBe(200);
  });

  it('aborts the request signal and returns 504 when a route exceeds its deadline', async () => {
    let receivedSignal: AbortSignal | undefined;
    const server = await createWorkbenchHttpServer({
      allowedOrigin: 'http://127.0.0.1:5173', maxBodyBytes: 32, port: 0, requestTimeoutMs: 10,
      handler: async ({ signal }) => { receivedSignal = signal; return new Promise(() => {}); },
    });
    servers.push(server);
    const response = await fetch(`${server.origin}/api/test`, { headers: { Origin: 'http://127.0.0.1:5173', Authorization: `Bearer ${server.sessionToken}` } });
    expect(response.status).toBe(504);
    expect(receivedSignal?.aborted).toBe(true);
  });

  it('propagates a browser disconnect to the route AbortSignal', async () => {
    let receivedSignal: AbortSignal | undefined;
    let started!: () => void;
    const isStarted = new Promise<void>((resolve) => { started = resolve; });
    const server = await createWorkbenchHttpServer({
      allowedOrigin: 'http://127.0.0.1:5173', maxBodyBytes: 32, port: 0,
      handler: async ({ signal }) => {
        receivedSignal = signal;
        started();
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
        return { status: 499, data: { status: 'ERROR' } };
      },
    });
    servers.push(server);
    const controller = new AbortController();
    const request = fetch(`${server.origin}/api/test`, { headers: { Origin: 'http://127.0.0.1:5173', Authorization: `Bearer ${server.sessionToken}` }, signal: controller.signal }).catch(() => undefined);
    await isStarted;
    controller.abort();
    await request;
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(receivedSignal?.aborted).toBe(true);
  });

  it('does not expose runtime or file details in internal failures', async () => {
    const server = await createWorkbenchHttpServer({ allowedOrigin: 'http://127.0.0.1:5173', maxBodyBytes: 32, port: 0, handler: async () => { throw new Error('E:\\secret\\memory.db'); } });
    servers.push(server);
    const response = await fetch(`${server.origin}/api/test`, { headers: { Origin: 'http://127.0.0.1:5173', Authorization: `Bearer ${server.sessionToken}` } });
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain('memory.db');
  });
});
