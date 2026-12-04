import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const DEFAULT_PDF_API_TARGET = 'http://127.0.0.1:8765';

/**
 * Dev-server-only middleware (apply: 'serve', never included in production builds or dist/).
 * When VITE_LOCAL_SIMULATION_FILE points to a local V1.3 simulation JSON outside the Git repo,
 * serves it at GET /__local_sim_bundle.json so local preview loads without copying real data into Git.
 */
function localSimulationDevPlugin(): Plugin {
  return {
    name: 'local-simulation-dev-bundle',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__local_sim_bundle.json', (req, res, next) => {
        if (req.method !== 'GET') {
          next();
          return;
        }
        const rawFile = process.env.VITE_LOCAL_SIMULATION_FILE?.trim();
        if (!rawFile) {
          res.statusCode = 404;
          res.end();
          return;
        }
        const resolvedPath = path.resolve(rawFile);
        if (
          !resolvedPath.toLowerCase().endsWith('.json') ||
          !fs.existsSync(resolvedPath) ||
          !fs.statSync(resolvedPath).isFile()
        ) {
          res.statusCode = 404;
          res.end();
          return;
        }
        try {
          const payload = fs.readFileSync(resolvedPath, 'utf-8');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.setHeader('X-Local-Simulation-File', encodeURIComponent(path.basename(resolvedPath)));
          res.statusCode = 200;
          res.end(payload);
        } catch {
          res.statusCode = 500;
          res.end();
        }
      });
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
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('WORKBENCH_API_PORT must be an integer between 1 and 65535');
  return `http://127.0.0.1:${port}`;
}

const localWorkbenchMode = process.env.VITE_WORKBENCH_MODE === 'local';

export default defineConfig({
  plugins: [react(), localSimulationDevPlugin()],
  root: 'web',
  // Local development proxy to pdf_preprocessing/start_pdf_service.ps1 (dev server only; not active in vite preview/production builds).
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      ...(!localWorkbenchMode ? {
        '/api/pdf': {
          target: resolveSafePdfApiTarget(process.env.VITE_PDF_API_TARGET),
          changeOrigin: true,
        },
      } : {}),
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
            {
              name: 'demo-data',
              test: /[\\/]web[\\/]src[\\/]services[\\/]demo-data/,
              priority: 20,
            },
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
});
