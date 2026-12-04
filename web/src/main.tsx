import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.js';
import { createHttpWorkbenchServices } from './services/http-workbench-services.js';
import { resolveRuntimeWorkbenchMode } from './services/runtime-mode.js';
import { defaultWorkbenchServices } from './services/workbench-services.js';
import './styles/tokens.css';
import './styles/layout.css';
import './styles/components.css';
import './styles/viz.css';

const runtimeMode = resolveRuntimeWorkbenchMode({
  isProd: Boolean(import.meta.env.PROD),
  mode: import.meta.env.MODE,
  envWorkbenchMode: import.meta.env.VITE_WORKBENCH_MODE,
});

const services =
  runtimeMode === 'local' ? createHttpWorkbenchServices() : defaultWorkbenchServices;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App services={services} />
  </StrictMode>,
);
