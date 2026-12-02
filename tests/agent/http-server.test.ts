import { afterEach, describe, expect, it } from 'vitest';
import { createWorkbenchHttpServer, type WorkbenchHttpServer } from '../../src/agent/http-server.js';

const servers: WorkbenchHttpServer[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((server) => server.close())); });

async function openServer(maxBodyBytes = 32) {
  let calls = 0;
  const server = await createWorkbenchHttpServer({ allowedOrigin: 'http://127.0.0.1:5173', maxBodyBytes, handler: async () => { calls++; return { status: 200, data: { ok: true } }; } });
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
    expect(calls()).toBe(0);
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

  it('does not expose runtime or file details in internal failures', async () => {
    const server = await createWorkbenchHttpServer({ allowedOrigin: 'http://127.0.0.1:5173', maxBodyBytes: 32, handler: async () => { throw new Error('E:\\secret\\memory.db'); } });
    servers.push(server);
    const response = await fetch(`${server.origin}/api/test`, { headers: { Origin: 'http://127.0.0.1:5173', Authorization: `Bearer ${server.sessionToken}` } });
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain('memory.db');
  });
});
