import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const temporaryRoots: string[] = [];
afterEach(async () => { for (const root of temporaryRoots.splice(0)) await rm(root, { recursive: true, force: true }); });

const windowsOnly = process.platform === 'win32' ? it : it.skip;

async function fakeSmokeEnvironment() {
  const root = await mkdtemp(join(process.cwd(), '.tmp-live-smoke-'));
  temporaryRoots.push(root);
  const localAppData = join(root, 'appdata');
  const credentialDir = join(localAppData, 'CompanyAgentMemory');
  const bin = join(root, 'bin');
  const scripts = join(root, 'scripts');
  await mkdir(credentialDir, { recursive: true });
  await mkdir(bin, { recursive: true });
  await mkdir(scripts, { recursive: true });
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  for (const name of ['deepseek-api-key.xml', 'dashscope-api-key.xml']) {
    await writeFile(join(credentialDir, name), 'synthetic credential fixture');
  }
  const source = await readFile(join(process.cwd(), 'scripts', 'run-live-model-smoke.ps1'), 'utf8');
  const testSource = source
    .replace('$deepSeekPlain = (Import-Clixml -LiteralPath $deepSeekCredentialPath).GetNetworkCredential().Password', "$deepSeekPlain = 'synthetic-test-key'")
    .replace('$dashScopePlain = (Import-Clixml -LiteralPath $dashScopeCredentialPath).GetNetworkCredential().Password', "$dashScopePlain = 'synthetic-test-key'");
  if (testSource.includes('Import-Clixml -LiteralPath')) throw new Error('Live smoke test fixture must replace credential reads with synthetic values');
  await writeFile(join(scripts, 'run-live-model-smoke.ps1'), testSource);
  await writeFile(join(bin, 'pnpm.cmd'), [
    '@echo off',
    'if not "%DEEPSEEK_API_KEY%"=="synthetic-test-key" exit /b 91',
    'if not "%QWEN_EMBEDDING_API_KEY%"=="synthetic-test-key" exit /b 92',
    'if not "%QWEN_EMBEDDING_MODEL%"=="text-embedding-v4" exit /b 93',
    'echo synthetic pnpm output line one',
    'echo synthetic pnpm output line two',
    'exit /b %MOCK_PNPM_EXIT%',
  ].join('\r\n'));
  return { root, localAppData, bin, powershell, script: join(scripts, 'run-live-model-smoke.ps1') };
}

function powershellQuote(value: string): string { return `'${value.replaceAll("'", "''")}'`; }

describe('Windows live model smoke launcher', () => {
  windowsOnly('returns the child pnpm exit code and restores caller environment on success and failure', async () => {
    const fixture = await fakeSmokeEnvironment();
    for (const expectedCode of [0, 17]) {
      const harness = join(fixture.root, `invoke-${expectedCode}.ps1`);
      const vars = [
        'DEEPSEEK_API_KEY', 'QWEN_EMBEDDING_API_KEY', 'QWEN_EMBEDDING_MODEL',
        'QWEN_EMBEDDING_ENDPOINT', 'QWEN_EMBEDDING_REVISION', 'QWEN_EMBEDDING_DIMENSIONS',
        'QWEN_EMBEDDING_RUNTIME', 'RUN_LIVE_LLM_TEST',
      ];
      const setup = vars.map((name, index) => `$env:${name} = 'original-${index}'`).join('\r\n');
      const verify = vars.map((name, index) => `if ($env:${name} -ne 'original-${index}') { exit 94 }`).join('\r\n');
      await writeFile(harness, [
        `$env:LOCALAPPDATA = ${powershellQuote(fixture.localAppData)}`,
        `$env:PATH = ${powershellQuote(fixture.bin + ';' + process.env.PATH)}`,
        `$env:MOCK_PNPM_EXIT = '${expectedCode}'`,
        setup,
        `. ${powershellQuote(fixture.script)}`,
        `$actual = @(Invoke-LiveModelSmoke)`,
        `if ($actual.Count -ne 1 -or [int]$actual[0] -ne ${expectedCode}) { exit 95 }`,
        verify,
        `exit [int]$actual[0]`,
      ].join('\r\n'));
      const env = { ...process.env, LOCALAPPDATA: fixture.localAppData, PATH: fixture.bin + ';' + process.env.PATH, MOCK_PNPM_EXIT: String(expectedCode) };
      const direct = spawnSync(fixture.powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', fixture.script], { encoding: 'utf8', timeout: 30_000, env });
      expect(direct.status, direct.stderr || direct.stdout).toBe(expectedCode);
      const restored = spawnSync(fixture.powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', harness], { encoding: 'utf8', timeout: 30_000, env });
      expect(restored.status, restored.stderr || restored.stdout).toBe(expectedCode);
    }

    const setupHarness = join(fixture.root, 'setup-secrets.ps1');
    await writeFile(setupHarness, [
      `$env:LOCALAPPDATA = ${powershellQuote(fixture.localAppData)}`,
      'function Read-Host { param([string]$Prompt, [switch]$AsSecureString); $value = [System.Security.SecureString]::new(); $value.AppendChar("x"); return $value }',
      'function Export-Clixml { param([string]$LiteralPath, [switch]$Force, [Parameter(ValueFromPipeline=$true)]$InputObject); process { [System.IO.File]::WriteAllText($LiteralPath, "synthetic credential") } }',
      `. ${powershellQuote(fixture.script)}`,
      '$setupResult = @(Invoke-LiveModelSmoke -SetupSecrets)',
      'if ($setupResult.Count -ne 1 -or [int]$setupResult[0] -ne 0) { exit 96 }',
      'exit [int]$setupResult[0]',
    ].join('\r\n'));
    const setup = spawnSync(fixture.powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', setupHarness], { encoding: 'utf8', timeout: 30_000 });
    expect(setup.status, setup.stderr || setup.stdout).toBe(0);
  });
});
