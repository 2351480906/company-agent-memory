import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const temporaryRoots: string[] = [];
afterEach(async () => { for (const root of temporaryRoots.splice(0)) await rm(root, { recursive: true, force: true }); });

const windowsOnly = process.platform === 'win32' ? it : it.skip;
const quote = (value: string): string => `'${value.replaceAll("'", "''")}'`;

describe('Windows local workbench model launcher', () => {
  windowsOnly('passes both model keys and trusted qwen3.7 configuration without changing the source host config', async () => {
    const root = await mkdtemp(join(process.cwd(), '.tmp-workbench-models-'));
    temporaryRoots.push(root);
    const appData = join(root, 'appdata');
    const credentials = join(appData, 'CompanyAgentMemory');
    const bin = join(root, 'bin');
    const scripts = join(root, 'scripts');
    await mkdir(credentials, { recursive: true });
    await mkdir(bin, { recursive: true });
    await mkdir(scripts, { recursive: true });
    for (const name of ['deepseek-api-key.xml', 'dashscope-api-key.xml']) await writeFile(join(credentials, name), 'fixture');
    const sourceConfig = join(root, 'host-config.json');
    await writeFile(sourceConfig, JSON.stringify({
      root,
      allow_model_outbound: false,
      auth: { authorized_company_ids: ['cmp_test'] },
      managed_companies: [{ company_id: 'cmp_test', company_name: '内蒙古旭阳新材料股份有限公司', aliases: [] }],
    }));
    const source = await readFile(join(process.cwd(), 'scripts', 'run-workbench-with-models.ps1'), 'utf8');
    const testSource = source
      .replace("$deepSeekPlain = (Import-Clixml -LiteralPath $deepSeekCredentialPath).GetNetworkCredential().Password", "$deepSeekPlain = 'synthetic-deepseek-key'")
      .replace("$dashScopePlain = (Import-Clixml -LiteralPath $dashScopeCredentialPath).GetNetworkCredential().Password", "$dashScopePlain = 'synthetic-dashscope-key'");
    if (testSource.includes('Import-Clixml -LiteralPath')) throw new Error('Fixture must replace credential reads with synthetic values');
    await writeFile(join(scripts, 'run-workbench-with-models.ps1'), testSource);
    await writeFile(join(bin, 'pnpm.cmd'), [
      '@echo off',
      'if not "%DEEPSEEK_API_KEY%"=="preexisting-deepseek-key" exit /b 91',
      'if not "%QWEN_EMBEDDING_API_KEY%"=="preexisting-dashscope-key" exit /b 92',
      'if not "%QWEN_EMBEDDING_MODEL%"=="qwen3.7-text-embedding" exit /b 93',
      'if not "%QWEN_EMBEDDING_WORKSPACE_ID%"=="ws-demo" exit /b 94',
      'node -e "const fs=require(\'fs\');const c=JSON.parse(fs.readFileSync(process.env.COMPANY_AGENT_HOST_CONFIG,\'utf8\'));if(c.allow_model_outbound!==true||c.embedding_provider!==\'dashscope\')process.exit(95)"',
      'node -e "const fs=require(\'fs\');const c=JSON.parse(fs.readFileSync(process.env.COMPANY_AGENT_HOST_CONFIG,\'utf8\'));const n=String.fromCharCode(20869,33945,21476,26093,38451,26032,26448,26009,32929,20221,26377,38480,20844,21496);if(c.managed_companies[0].company_name!==n)process.exit(96)"',
      'exit /b %MOCK_PNPM_EXIT%',
    ].join('\r\n'));

    const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const harness = join(root, 'invoke.ps1');
    await writeFile(harness, [
      `$env:LOCALAPPDATA = ${quote(appData)}`,
      `$env:TEMP = ${quote(root)}`,
      `$env:PATH = ${quote(bin + ';' + process.env.PATH)}`,
      `$env:DEEPSEEK_API_KEY = 'preexisting-deepseek-key'`,
      `$env:QWEN_EMBEDDING_API_KEY = 'preexisting-dashscope-key'`,
      `$env:MOCK_PNPM_EXIT = '0'`,
      `. ${quote(join(scripts, 'run-workbench-with-models.ps1'))}`,
      `$code = @(Invoke-WorkbenchWithModels -HostConfigPath ${quote(sourceConfig)} -WorkspaceId 'ws-demo')`,
      "if ($env:DEEPSEEK_API_KEY -ne 'preexisting-deepseek-key' -or $env:QWEN_EMBEDDING_API_KEY -ne 'preexisting-dashscope-key') { exit 97 }",
      'if ($code.Count -ne 1 -or [int]$code[0] -ne 0) { exit 96 }',
      'exit 0',
    ].join('\r\n'));
    const result = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', harness], {
      encoding: 'utf8', timeout: 30_000, env: { ...process.env, LOCALAPPDATA: appData, TEMP: root, PATH: bin + ';' + process.env.PATH, MOCK_PNPM_EXIT: '0' },
    });
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(JSON.parse(await readFile(sourceConfig, 'utf8')).allow_model_outbound).toBe(false);
  });
});
