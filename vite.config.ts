import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  root: 'web',
  // Local development proxy to pdf_preprocessing/start_pdf_service.ps1 (dev server only; not active in vite preview/production builds).
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api/pdf': {
        target: process.env.VITE_PDF_API_TARGET || 'http://127.0.0.1:8765',
        changeOrigin: true,
      },
    },
  },
  build: { outDir: '../dist', emptyOutDir: true },
});
