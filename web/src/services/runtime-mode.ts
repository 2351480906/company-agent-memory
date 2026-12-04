/**
 * Explicit runtime workbench mode resolution.
 * Prevents production builds from ever silently falling back to DemoMemoryClient
 * when VITE_WORKBENCH_MODE / Vite --mode is omitted or invalid.
 */

export type RuntimeWorkbenchMode = 'local' | 'demo';

export interface RuntimeWorkbenchEnv {
  readonly isProd: boolean;
  readonly mode?: string | undefined;
  readonly envWorkbenchMode?: string | undefined;
}

export function resolveRuntimeWorkbenchMode(env: RuntimeWorkbenchEnv): RuntimeWorkbenchMode {
  const explicitEnv = env.envWorkbenchMode?.trim();
  const viteMode = env.mode?.trim();

  if (explicitEnv === 'local') return 'local';
  if (explicitEnv === 'demo') return 'demo';
  if (explicitEnv && explicitEnv.length > 0) {
    throw new Error(
      `不支持的 VITE_WORKBENCH_MODE="${explicitEnv}"（仅支持 "local" 或 "demo"）。`,
    );
  }

  if (viteMode === 'readonly') return 'local';
  if (viteMode === 'demo') return 'demo';

  if (!env.isProd) {
    return 'demo';
  }

  throw new Error(
    '生产构建缺少显式工作模式配置：请使用 `pnpm build:readonly`（或 `--mode readonly` / `VITE_WORKBENCH_MODE=local`）构建只读研究版，或 `pnpm build:demo`（`--mode demo` / `VITE_WORKBENCH_MODE=demo`）构建演示版，禁止静默回退至演示服务。',
  );
}
