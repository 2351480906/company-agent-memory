import { spawn } from 'node:child_process';
import { isAbsolute, join } from 'node:path';

const configPath = process.env.COMPANY_AGENT_HOST_CONFIG;
if (!configPath || !isAbsolute(configPath)) {
  process.stderr.write('Set COMPANY_AGENT_HOST_CONFIG to an absolute trusted host config path.\n');
  process.exit(1);
}

const root = process.cwd();
const env = { ...process.env };
const api = spawn(process.execPath, [join(root, 'dist-agent', 'agent', 'workbench-host.js')], { cwd: root, env, stdio: 'inherit' });
const vite = spawn(process.execPath, [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), '--host', '127.0.0.1', '--port', '5173', '--strictPort'], {
  cwd: root,
  env: { ...env, VITE_WORKBENCH_MODE: 'local' },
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
