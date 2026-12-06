import { spawn } from 'node:child_process';
import { isAbsolute, join } from 'node:path';

const configPath = process.env.COMPANY_AGENT_HOST_CONFIG;
if (!configPath || !isAbsolute(configPath)) {
  process.stderr.write('Set COMPANY_AGENT_HOST_CONFIG to an absolute trusted host config path.\n');
  process.exit(1);
}

const root = process.cwd();
const env = { ...process.env };
const webPort = env.WORKBENCH_WEB_PORT?.trim() ? Number(env.WORKBENCH_WEB_PORT) : 5173;
const workbenchMode = env.VITE_WORKBENCH_MODE?.trim() || 'local';
if (!Number.isInteger(webPort) || webPort < 1 || webPort > 65535) {
  process.stderr.write('WORKBENCH_WEB_PORT must be an integer between 1 and 65535.\n');
  process.exit(1);
}
if (workbenchMode !== 'local' && workbenchMode !== 'demo') {
  process.stderr.write('VITE_WORKBENCH_MODE must be local or demo.\n');
  process.exit(1);
}
if (env.VITE_SIMULATION_AGENT_CHAT === 'true' && workbenchMode !== 'demo') {
  process.stderr.write('VITE_SIMULATION_AGENT_CHAT requires VITE_WORKBENCH_MODE=demo.\n');
  process.exit(1);
}
const api = spawn(process.execPath, [join(root, 'dist-agent', 'agent', 'workbench-host.js')], { cwd: root, env, stdio: 'inherit' });
const viteEnv = { ...env, VITE_WORKBENCH_MODE: workbenchMode };
delete viteEnv.DEEPSEEK_API_KEY;
const vite = spawn(process.execPath, [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], {
  cwd: root,
  env: viteEnv,
  stdio: 'inherit',
});

let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  if (api.exitCode === null) api.kill();
  if (vite.exitCode === null) vite.kill();
  process.exitCode = code;
}

api.once('error', () => stop(1));
vite.once('error', () => stop(1));
api.once('exit', (code) => { if (!stopping) stop(code || 0); });
vite.once('exit', (code) => { if (!stopping) stop(code || 0); });
process.once('SIGINT', () => stop(0));
process.once('SIGTERM', () => stop(0));
