import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const DEFAULT_PDF_API_TARGET = 'http://127.0.0.1:8765';
const DEFAULT_LOCAL_SIM_DIRNAME = '.local-sim-data';

export type WorkbenchBuildMode = 'local' | 'demo';

export function resolveWorkbenchBuildMode(
  command: 'serve' | 'build',
  mode: string,
  envWorkbenchMode: string | undefined,
): WorkbenchBuildMode {
  const explicit = envWorkbenchMode?.trim();
  if (explicit === 'local') return 'local';
  if (explicit === 'demo') return 'demo';
  if (explicit && explicit.length > 0) {
    throw new Error(
      `Invalid VITE_WORKBENCH_MODE="${explicit}" (expected "local" or "demo").`,
    );
  }
  if (mode === 'readonly') return 'local';
  if (mode === 'demo') return 'demo';
  if (command === 'serve') return 'demo';
  throw new Error(
    'Production build requires an explicit workbench mode: run `pnpm build:readonly` (`vite build --mode readonly` or `VITE_WORKBENCH_MODE=local`) for read-only mode, or `pnpm build:demo` (`vite build --mode demo` or `VITE_WORKBENCH_MODE=demo`) for demo showcase mode.',
  );
}

export function shouldEnableLocalSimulationPlugin(
  command: 'serve' | 'build',
  workbenchMode: WorkbenchBuildMode,
): boolean {
  return command === 'serve' && workbenchMode === 'demo';
}

function isLoopbackAddress(remoteAddress: string | undefined): boolean {
  if (!remoteAddress) return false;
  const normalized = remoteAddress.trim().toLowerCase();
  return (
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === '::ffff:127.0.0.1'
  );
}

function isLoopbackHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  const trimmed = hostHeader.trim().toLowerCase();
  if (trimmed.startsWith('[')) {
    const endIdx = trimmed.indexOf(']');
    if (endIdx < 0) return false;
    return trimmed.slice(1, endIdx) === '::1';
  }
  const hostname = trimmed.split(':')[0] ?? '';
  return hostname === 'localhost' || hostname === '127.0.0.1';
}

function isPathInsideDirectory(parentRealPath: string, childRealPath: string): boolean {
  const parentNorm = process.platform === 'win32' ? parentRealPath.toLowerCase() : parentRealPath;
  const childNorm = process.platform === 'win32' ? childRealPath.toLowerCase() : childRealPath;
  const rel = path.relative(parentNorm, childNorm);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function writeJsonError(
  res: ServerResponse,
  statusCode: number,
  errorCode: string,
  message: string,
): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Local-Simulation-Status', 'error');
  res.end(JSON.stringify({ error: errorCode, message }));
}

export interface LocalSimulationMiddlewareOptions {
  /** Workspace root directory (used to locate default `.local-sim-data/` containment directory). */
  workspaceRoot: string;
  /** Server-only env reader (never uses VITE_* client-exposed env prefix). */
  getEnv?: () => NodeJS.ProcessEnv;
}

/**
 * Pure testable dev-server-only middleware handler for GET /__local_sim_bundle.json.
 * Enforces:
 * 1. Loopback-only remote address AND loopback Host header (safe even if --host 0.0.0.0 is passed).
 * 2. Server-only env vars (`LOCAL_SIMULATION_FILE` + optional `LOCAL_SIMULATION_ALLOWED_DIR`).
 * 3. `fs.realpathSync` resolution & strict allowed-directory containment (blocks traversal & symlink escape).
 * 4. Explicit `X-Local-Simulation-Status: unconfigured` (404) vs `error` (403/500) distinction.
 */
export function createLocalSimulationMiddleware(
  options: LocalSimulationMiddlewareOptions,
): (req: IncomingMessage, res: ServerResponse, next: () => void) => void {
  const getEnv = options.getEnv ?? (() => process.env);

  return (req, res, next) => {
    if (req.method !== 'GET') {
      next();
      return;
    }

    const remoteAddr = req.socket?.remoteAddress;
    const hostHeader = typeof req.headers.host === 'string' ? req.headers.host : undefined;
    if (!isLoopbackAddress(remoteAddr) || !isLoopbackHostHeader(hostHeader)) {
      writeJsonError(
        res,
        403,
        'FORBIDDEN_ORIGIN',
        '本地数据包开发接口仅允许来自本机回环地址（127.0.0.1 / localhost / ::1）的访问。',
      );
      return;
    }

    const env = getEnv();
    const rawFile = env.LOCAL_SIMULATION_FILE?.trim();
    if (!rawFile) {
      res.statusCode = 404;
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Local-Simulation-Status', 'unconfigured');
      res.end();
      return;
    }

    const rawAllowedDir = env.LOCAL_SIMULATION_ALLOWED_DIR?.trim();
    const candidateAllowedDir = rawAllowedDir
      ? path.resolve(rawAllowedDir)
      : path.resolve(options.workspaceRoot, DEFAULT_LOCAL_SIM_DIRNAME);

    let allowedDirReal: string;
    try {
      allowedDirReal = fs.realpathSync(candidateAllowedDir);
      if (!fs.statSync(allowedDirReal).isDirectory()) {
        writeJsonError(
          res,
          403,
          'INVALID_ALLOWED_DIR',
          `本地数据包允许目录不是有效文件夹：${path.basename(candidateAllowedDir)}`,
        );
        return;
      }
    } catch {
      writeJsonError(
        res,
        403,
        'ALLOWED_DIR_UNAVAILABLE',
        '未找到本地数据包允许目录（请将文件置于 .local-sim-data/ 或显式设置 LOCAL_SIMULATION_ALLOWED_DIR）。',
      );
      return;
    }

    const resolvedCandidate = path.isAbsolute(rawFile)
      ? path.resolve(rawFile)
      : path.resolve(allowedDirReal, rawFile);

    let targetRealPath: string;
    try {
      targetRealPath = fs.realpathSync(resolvedCandidate);
    } catch {
      writeJsonError(
        res,
        404,
        'FILE_NOT_FOUND',
        `已配置 LOCAL_SIMULATION_FILE，但目标文件不存在：${path.basename(resolvedCandidate)}`,
      );
      return;
    }

    if (!isPathInsideDirectory(allowedDirReal, targetRealPath)) {
      writeJsonError(
        res,
        403,
        'PATH_OUTSIDE_ALLOWED_DIR',
        '拒绝读取允许目录之外的文件或越权符号链接目标。',
      );
      return;
    }

    if (!targetRealPath.toLowerCase().endsWith('.json') || !fs.statSync(targetRealPath).isFile()) {
      writeJsonError(
        res,
        403,
        'INVALID_FILE_TYPE',
        'LOCAL_SIMULATION_FILE 必须指向允许目录内已存在的 .json 普通文件。',
      );
      return;
    }

    try {
      const payload = fs.readFileSync(targetRealPath, 'utf-8');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Local-Simulation-Status', 'ok');
      res.setHeader('X-Local-Simulation-File', encodeURIComponent(path.basename(targetRealPath)));
      res.statusCode = 200;
      res.end(payload);
    } catch {
      writeJsonError(res, 500, 'READ_FAILED', '读取本地 JSON 数据包失败。');
    }
  };
}

/**
 * Dev-server-only plugin registered ONLY in demo mode (`apply: 'serve'` + `workbenchMode === 'demo'`).
 * Never registered in `VITE_WORKBENCH_MODE=local` (`pnpm workbench:dev`) or any production build.
 */
function localSimulationDevPlugin(workspaceRoot: string): Plugin {
  const defaultShowcaseDir = path.resolve(workspaceRoot, 'showcase-data');
  const defaultShowcaseFile = path.join(defaultShowcaseDir, 'enterprise-viewmodel.json');
  const middleware = createLocalSimulationMiddleware({
    workspaceRoot,
    getEnv: () => {
      if (process.env.LOCAL_SIMULATION_FILE?.trim()) {
        return process.env;
      }
      if (fs.existsSync(defaultShowcaseFile)) {
        return {
          ...process.env,
          LOCAL_SIMULATION_ALLOWED_DIR: defaultShowcaseDir,
          LOCAL_SIMULATION_FILE: 'enterprise-viewmodel.json',
        };
      }
      return process.env;
    },
  });
  return {
    name: 'local-simulation-dev-bundle',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__local_sim_bundle.json', middleware);
    },
  };
}

function isAllowedLocalOrPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return true;
  if (/^10(?:\.\d{1,3}){3}$/.test(host)) return true;
  if (/^192\.168(?:\.\d{1,3}){2}$/.test(host)) return true;
  const match172 = host.match(/^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (match172) {
    const secondOctet = Number(match172[1]);
    return secondOctet >= 16 && secondOctet <= 31;
  }
  return false;
}

function resolveSafePdfApiTarget(rawTarget: string | undefined): string {
  const candidate = (rawTarget ?? '').trim() || DEFAULT_PDF_API_TARGET;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(`Invalid VITE_PDF_API_TARGET URL: ${candidate}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`VITE_PDF_API_TARGET must use http: or https: (received ${parsed.protocol})`);
  }
  if (!isAllowedLocalOrPrivateHost(parsed.hostname)) {
    throw new Error(
      `VITE_PDF_API_TARGET must target localhost or a private RFC1918 address to prevent leaking internal PDFs (received ${parsed.hostname})`,
    );
  }
  return parsed.origin;
}

function resolveWorkbenchApiTarget(rawPort: string | undefined): string {
  const port = rawPort === undefined || rawPort.trim() === '' ? 4318 : Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('WORKBENCH_API_PORT must be an integer between 1 and 65535');
  }
  return `http://127.0.0.1:${port}`;
}

export function resolveWorkbenchWebPort(rawPort: string | undefined): number {
  const port = rawPort === undefined || rawPort.trim() === '' ? 5173 : Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('WORKBENCH_WEB_PORT must be an integer between 1 and 65535');
  }
  return port;
}

export default defineConfig(({ command, mode }) => {
  const workbenchMode = resolveWorkbenchBuildMode(command, mode, process.env.VITE_WORKBENCH_MODE);
  const localWorkbenchMode = workbenchMode === 'local';
  const enableLocalSimPlugin = shouldEnableLocalSimulationPlugin(command, workbenchMode);
  const plugins: Plugin[] = [...react()];
  if (enableLocalSimPlugin) {
    plugins.push(localSimulationDevPlugin(process.cwd()));
  }

  return {
    plugins,
    root: 'web',
    define: {
      __WORKBENCH_BUILD_MODE__: JSON.stringify(workbenchMode),
    },
    // Local development proxy to pdf_preprocessing/start_pdf_service.ps1 (dev server only; not active in vite preview/production builds).
    server: {
      port: resolveWorkbenchWebPort(process.env.WORKBENCH_WEB_PORT),
      strictPort: true,
      proxy: {
        ...(!localWorkbenchMode
          ? {
              '/api/pdf': {
                target: resolveSafePdfApiTarget(process.env.VITE_PDF_API_TARGET),
                changeOrigin: true,
              },
            }
          : {}),
        '/api': {
          target: resolveWorkbenchApiTarget(process.env.WORKBENCH_API_PORT),
          changeOrigin: true,
        },
      },
    },
    build: {
      outDir: '../dist',
      emptyOutDir: true,
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                name: 'react-vendor',
                test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/,
                priority: 30,
              },
              ...(!localWorkbenchMode
                ? [
                    {
                      name: 'demo-data',
                      test: /[\\/]web[\\/]src[\\/]services[\\/]demo-data/,
                      priority: 20,
                    },
                  ]
                : []),
              {
                name: 'viz-components',
                test: /[\\/]web[\\/]src[\\/](components[\\/]viz|services[\\/]viz-metrics)/,
                priority: 15,
              },
            ],
          },
        },
      },
    },
  };
});
