import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.js';
import { createHttpWorkbenchServices } from './services/http-workbench-services.js';
import { resolveRuntimeWorkbenchMode } from './services/runtime-mode.js';
import './styles/tokens.css';
import './styles/layout.css';
import './styles/components.css';
import './styles/viz.css';

declare const __WORKBENCH_BUILD_MODE__: 'local' | 'demo' | undefined;

const runtimeMode = resolveRuntimeWorkbenchMode({
  isProd: Boolean(import.meta.env.PROD),
  mode: import.meta.env.MODE,
  envWorkbenchMode: import.meta.env.VITE_WORKBENCH_MODE,
});

const root = createRoot(document.getElementById('root')!);

// Compile-time dead-code elimination ensures read-only production builds (`--mode readonly` /
// `VITE_WORKBENCH_MODE=local`) NEVER include DemoMemoryClient, workbench-services, or demo-data.ts.
if (__WORKBENCH_BUILD_MODE__ === 'local' || runtimeMode === 'local') {
  root.render(
    <StrictMode>
      <App services={createHttpWorkbenchServices()} />
    </StrictMode>,
  );
} else {
  void Promise.all([
    import('./services/workbench-services.js'),
    import('./services/simulation-chat-services.js'),
  ]).then(([{ defaultWorkbenchServices }, { composeSimulationChatServices }]) => {
    const services = composeSimulationChatServices(
      defaultWorkbenchServices,
      createHttpWorkbenchServices(),
    );
    root.render(
      <StrictMode>
        <App services={services} />
      </StrictMode>,
    );
  });
}
