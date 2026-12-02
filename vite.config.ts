import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const DEFAULT_PDF_API_TARGET = 'http://127.0.0.1:8765';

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
  plugins: [react()],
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
  build: { outDir: '../dist', emptyOutDir: true },
});
