import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.js';
import { createHttpWorkbenchServices } from './services/http-workbench-services.js';
import { defaultWorkbenchServices } from './services/workbench-services.js';
import './styles/tokens.css';
import './styles/layout.css';
import './styles/components.css';
import './styles/viz.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App services={import.meta.env.VITE_WORKBENCH_MODE === 'local' ? createHttpWorkbenchServices() : defaultWorkbenchServices} />
  </StrictMode>,
);
