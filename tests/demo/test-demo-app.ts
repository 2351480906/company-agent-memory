import { createElement } from 'react';
import App, { PDF_POLL_CONFIG, TURN_ANIMATION_CONFIG } from '../../web/src/App.js';
import type { WorkbenchServices } from '../../web/src/services/memory-client.js';
import { defaultWorkbenchServices } from '../../web/src/services/workbench-services.js';

export { PDF_POLL_CONFIG, TURN_ANIMATION_CONFIG };

/**
 * Test-only Demo wrapper supplying defaultWorkbenchServices so production App.tsx
 * never statically imports DemoMemoryClient or demo-data.ts.
 */
export default function DemoApp({
  services = defaultWorkbenchServices,
}: {
  services?: WorkbenchServices | undefined;
}) {
  return createElement(App, { services });
}
