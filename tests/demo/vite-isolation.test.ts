import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { build as viteBuild } from 'vite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createLocalSimulationMiddleware,
  resolveWorkbenchBuildMode,
  resolveWorkbenchWebPort,
  shouldEnableLocalSimulationPlugin,
} from '../../vite.config.js';
import { resolveRuntimeWorkbenchMode } from '../../web/src/services/runtime-mode.js';

interface MockResponseState {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

function invokeMiddleware(
  middleware: (req: IncomingMessage, res: ServerResponse, next: () => void) => void,
  opts: {
    method?: string;
    remoteAddress?: string;
    host?: string;
  } = {},
): { nextCalled: boolean; res: MockResponseState } {
  const state: MockResponseState = { statusCode: 200, headers: {}, body: '' };
  let nextCalled = false;

  const req = {
    method: opts.method ?? 'GET',
    headers: {
      ...(opts.host !== undefined ? { host: opts.host } : { host: '127.0.0.1:5173' }),
    },
    socket: {
      remoteAddress: opts.remoteAddress ?? '127.0.0.1',
    },
  } as unknown as IncomingMessage;

  const res = {
    set statusCode(code: number) {
      state.statusCode = code;
    },
    get statusCode() {
      return state.statusCode;
    },
    setHeader(name: string, value: string | number | readonly string[]) {
      state.headers[name.toLowerCase()] = String(value);
    },
    end(chunk?: unknown) {
      if (chunk !== undefined) {
        state.body += String(chunk);
      }
    },
  } as unknown as ServerResponse;

  middleware(req, res, () => {
    nextCalled = true;
  });

  return { nextCalled, res: state };
}

describe('Production read-only mode & dev-only local loader isolation (Major-3)', () => {
  it('validates a configurable loopback workbench web port', () => {
    expect(resolveWorkbenchWebPort(undefined)).toBe(5173);
    expect(resolveWorkbenchWebPort('5175')).toBe(5175);
    expect(() => resolveWorkbenchWebPort('0')).toThrow(/WORKBENCH_WEB_PORT/);
  });

  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('only registers localSimulationDevPlugin in serve + demo mode (never local read-only or build)', () => {
    expect(shouldEnableLocalSimulationPlugin('serve', 'demo')).toBe(true);
    expect(shouldEnableLocalSimulationPlugin('serve', 'local')).toBe(false);
    expect(shouldEnableLocalSimulationPlugin('build', 'local')).toBe(false);
    expect(shouldEnableLocalSimulationPlugin('build', 'demo')).toBe(false);
  });

  it('requires explicit mode for production builds and never silently falls back to Demo', () => {
    expect(() => resolveWorkbenchBuildMode('build', 'production', undefined)).toThrow(
      /explicit workbench mode/,
    );
    expect(resolveWorkbenchBuildMode('build', 'readonly', undefined)).toBe('local');
    expect(resolveWorkbenchBuildMode('build', 'production', 'local')).toBe('local');
    expect(resolveWorkbenchBuildMode('build', 'demo', undefined)).toBe('demo');
    expect(resolveWorkbenchBuildMode('build', 'production', 'demo')).toBe('demo');
    expect(() => resolveWorkbenchBuildMode('build', 'production', 'invalid')).toThrow(/Invalid/);

    // Runtime entry guard mirrors build-time guard
    expect(() =>
      resolveRuntimeWorkbenchMode({ isProd: true, mode: 'production', envWorkbenchMode: undefined }),
    ).toThrow(/禁止静默回退至演示服务/);
    expect(resolveRuntimeWorkbenchMode({ isProd: true, mode: 'readonly' })).toBe('local');
    expect(resolveRuntimeWorkbenchMode({ isProd: true, mode: 'demo' })).toBe('demo');
    expect(resolveRuntimeWorkbenchMode({ isProd: false, mode: 'development' })).toBe('demo');
  });

  it('enforces loopback-only access, server-only env vars, realpath containment, and clear error status', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sim-iso-'));
    tempDirs.push(tmpRoot);
    const allowedDir = path.join(tmpRoot, 'allowed');
    const outsideDir = path.join(tmpRoot, 'outside');
    fs.mkdirSync(allowedDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    const validFile = path.join(allowedDir, 'bundle.json');
    const nonJsonFile = path.join(allowedDir, 'secret.txt');
    const outsideFile = path.join(outsideDir, 'leak.json');
    fs.writeFileSync(validFile, JSON.stringify({ ok: true }), 'utf-8');
    fs.writeFileSync(nonJsonFile, 'not-json', 'utf-8');
    fs.writeFileSync(outsideFile, JSON.stringify({ secret: true }), 'utf-8');

    // 1. Unconfigured -> 404 with explicit unconfigured header (ignores VITE_LOCAL_SIMULATION_FILE!)
    const unconfiguredMw = createLocalSimulationMiddleware({
      workspaceRoot: tmpRoot,
      getEnv: () => ({ VITE_LOCAL_SIMULATION_FILE: validFile }),
    });
    const rUnconf = invokeMiddleware(unconfiguredMw);
    expect(rUnconf.res.statusCode).toBe(404);
    expect(rUnconf.res.headers['x-local-simulation-status']).toBe('unconfigured');

    // 2. Non-loopback remote address or Host header -> 403 FORBIDDEN_ORIGIN
    const validMw = createLocalSimulationMiddleware({
      workspaceRoot: tmpRoot,
      getEnv: () => ({
        LOCAL_SIMULATION_FILE: validFile,
        LOCAL_SIMULATION_ALLOWED_DIR: allowedDir,
      }),
    });
    const rRemote = invokeMiddleware(validMw, { remoteAddress: '192.168.1.50' });
    expect(rRemote.res.statusCode).toBe(403);
    expect(JSON.parse(rRemote.res.body).error).toBe('FORBIDDEN_ORIGIN');

    const rEvilHost = invokeMiddleware(validMw, { host: 'evil.example:5173' });
    expect(rEvilHost.res.statusCode).toBe(403);
    expect(JSON.parse(rEvilHost.res.body).error).toBe('FORBIDDEN_ORIGIN');

    // 3. Path traversal / outside allowed directory -> 403 PATH_OUTSIDE_ALLOWED_DIR
    const outsideMw = createLocalSimulationMiddleware({
      workspaceRoot: tmpRoot,
      getEnv: () => ({
        LOCAL_SIMULATION_FILE: path.join(allowedDir, '..', 'outside', 'leak.json'),
        LOCAL_SIMULATION_ALLOWED_DIR: allowedDir,
      }),
    });
    const rOutside = invokeMiddleware(outsideMw);
    expect(rOutside.res.statusCode).toBe(403);
    expect(rOutside.res.headers['x-local-simulation-status']).toBe('error');
    expect(JSON.parse(rOutside.res.body).error).toBe('PATH_OUTSIDE_ALLOWED_DIR');

    // 4. Non-.json file inside allowed directory -> 403 INVALID_FILE_TYPE
    const nonJsonMw = createLocalSimulationMiddleware({
      workspaceRoot: tmpRoot,
      getEnv: () => ({
        LOCAL_SIMULATION_FILE: nonJsonFile,
        LOCAL_SIMULATION_ALLOWED_DIR: allowedDir,
      }),
    });
    const rNonJson = invokeMiddleware(nonJsonMw);
    expect(rNonJson.res.statusCode).toBe(403);
    expect(JSON.parse(rNonJson.res.body).error).toBe('INVALID_FILE_TYPE');

    // 5. Missing configured file -> 404 with status=error (distinguishable from unconfigured)
    const missingMw = createLocalSimulationMiddleware({
      workspaceRoot: tmpRoot,
      getEnv: () => ({
        LOCAL_SIMULATION_FILE: path.join(allowedDir, 'missing.json'),
        LOCAL_SIMULATION_ALLOWED_DIR: allowedDir,
      }),
    });
    const rMissing = invokeMiddleware(missingMw);
    expect(rMissing.res.statusCode).toBe(404);
    expect(rMissing.res.headers['x-local-simulation-status']).toBe('error');
    expect(JSON.parse(rMissing.res.body).error).toBe('FILE_NOT_FOUND');

    // 6. Valid loopback request to .json inside allowed directory -> 200 OK
    const rOk = invokeMiddleware(validMw, { remoteAddress: '::1', host: 'localhost:5173' });
    expect(rOk.res.statusCode).toBe(200);
    expect(rOk.res.headers['x-local-simulation-status']).toBe('ok');
    expect(JSON.parse(rOk.res.body)).toEqual({ ok: true });
  });

  it('completely eliminates DemoMemoryClient and demo-data.ts from read-only production builds (Round-2 Major-2)', async () => {
    const repoRoot = path.resolve(import.meta.dirname, '..', '..');

    // 1. Static source dependency audit: production entry & UI shell must never statically import demo modules
    const prodShellFiles = [
      'web/src/main.tsx',
      'web/src/App.tsx',
      'web/src/components/RightMemoryPanel.tsx',
      'web/src/components/MemoryLibraryWorkspace.tsx',
      'web/src/components/MemoryDetailDrawer.tsx',
      'web/src/components/SourceProvenanceView.tsx',
      'web/src/components/viz/ProvenanceTraceGraph.tsx',
    ];
    for (const relPath of prodShellFiles) {
      const content = fs.readFileSync(path.join(repoRoot, relPath), 'utf-8');
      const staticImportMatches = content.match(
        /^\s*import\s+(?:[\w*{},\s]+from\s+)?['"][^'"]+['"];?/gm,
      ) ?? [];
      for (const stmt of staticImportMatches) {
        expect(stmt).not.toMatch(/\/(?:workbench-services|demo-memory-client|demo-data|simulation-loader)(?:\.js|\.ts)?['"]/);
      }
    }

    // 2. Real Vite readonly build artifact verification: ZERO demo-data chunk & ZERO demo symbols in dist
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'readonly-dist-'));
    tempDirs.push(outDir);
    await viteBuild({
      configFile: path.join(repoRoot, 'vite.config.ts'),
      mode: 'readonly',
      logLevel: 'silent',
      build: {
        outDir,
        emptyOutDir: true,
      },
    });

    const assetFiles = fs.readdirSync(path.join(outDir, 'assets')).filter((f) => f.endsWith('.js'));
    expect(assetFiles.length).toBeGreaterThan(0);
    expect(assetFiles.some((f) => /demo-data/i.test(f))).toBe(false);

    const combinedJs = assetFiles
      .map((f) => fs.readFileSync(path.join(outDir, 'assets', f), 'utf-8'))
      .join('\n');
    expect(combinedJs).not.toContain('DemoMemoryClient');
    expect(combinedJs).not.toContain('DEMO_COMPANIES');
    expect(combinedJs).not.toContain('DEMO-890001');
    expect(combinedJs).not.toContain('WorkbenchDomainError');
    expect(combinedJs).not.toContain('parseSimulationBundleJson');
  }, 30000);
});
