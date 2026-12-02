[CmdletBinding()]
param(
  [switch]$SetupSecrets
)

function Invoke-LiveModelSmoke {
  [CmdletBinding()]
  param([switch]$SetupSecrets)

  $ErrorActionPreference = 'Stop'
  $secretDirectory = Join-Path $env:LOCALAPPDATA 'CompanyAgentMemory'
  $deepSeekCredentialPath = Join-Path $secretDirectory 'deepseek-api-key.xml'
  $dashScopeCredentialPath = Join-Path $secretDirectory 'dashscope-api-key.xml'

  if ($SetupSecrets) {
    New-Item -ItemType Directory -Path $secretDirectory -Force | Out-Null

    foreach ($entry in @(
      @{ Name = 'DeepSeek API Key'; Path = $deepSeekCredentialPath },
      @{ Name = 'DashScope API Key'; Path = $dashScopeCredentialPath }
    )) {
      $secureKey = Read-Host "Enter $($entry.Name)" -AsSecureString
      if ($secureKey.Length -eq 0) { throw "$($entry.Name) cannot be empty" }
      try {
        [PSCredential]::new($entry.Name, $secureKey) | Export-Clixml -LiteralPath $entry.Path -Force
      }
      finally {
        $secureKey.Dispose()
      }
    }

    Write-Host 'API keys saved encrypted for this Windows user.'
    return 0
  }

  foreach ($path in @($deepSeekCredentialPath, $dashScopeCredentialPath)) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
      throw "Encrypted API key is missing. Run: .\scripts\run-live-model-smoke.ps1 -SetupSecrets"
    }
  }

  if (-not (Get-Command pnpm.cmd -ErrorAction SilentlyContinue)) {
    throw 'pnpm.cmd was not found. Install pnpm 11.25.0, then reopen PowerShell.'
  }

  $environmentNames = @(
    'DEEPSEEK_API_KEY', 'QWEN_EMBEDDING_API_KEY', 'QWEN_EMBEDDING_MODEL',
    'QWEN_EMBEDDING_ENDPOINT', 'QWEN_EMBEDDING_REVISION', 'QWEN_EMBEDDING_DIMENSIONS',
    'QWEN_EMBEDDING_RUNTIME', 'RUN_LIVE_LLM_TEST'
  )
  $previousEnvironment = @{}
  foreach ($name in $environmentNames) {
    $previousEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
  }

  $repositoryRoot = Split-Path -Parent $PSScriptRoot
  $deepSeekPlain = $null
  $dashScopePlain = $null
  $exitCode = 1

  try {
    $deepSeekPlain = (Import-Clixml -LiteralPath $deepSeekCredentialPath).GetNetworkCredential().Password
    $dashScopePlain = (Import-Clixml -LiteralPath $dashScopeCredentialPath).GetNetworkCredential().Password

    $env:DEEPSEEK_API_KEY = $deepSeekPlain
    $env:QWEN_EMBEDDING_API_KEY = $dashScopePlain
    $env:QWEN_EMBEDDING_MODEL = 'text-embedding-v4'
    $env:QWEN_EMBEDDING_ENDPOINT = 'https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings'
    $env:QWEN_EMBEDDING_REVISION = 'text-embedding-v4'
    $env:QWEN_EMBEDDING_DIMENSIONS = '1024'
    $env:QWEN_EMBEDDING_RUNTIME = 'dashscope'
    $env:RUN_LIVE_LLM_TEST = '1'

    Push-Location $repositoryRoot
    try {
      & pnpm.cmd exec vitest run `
        tests/providers/qwen-live.test.ts `
        tests/extraction/extraction-live.test.ts `
        tests/update/update-live.test.ts `
        tests/profile/synthesis-live.test.ts `
        --maxWorkers=1 | Out-Host
      $exitCode = $LASTEXITCODE
    }
    finally {
      Pop-Location
    }
  }
  finally {
    foreach ($name in $environmentNames) {
      $prior = $previousEnvironment[$name]
      if ($null -eq $prior) {
        [Environment]::SetEnvironmentVariable($name, $null, 'Process')
      }
      else {
        [Environment]::SetEnvironmentVariable($name, $prior, 'Process')
      }
    }
    $deepSeekPlain = $null
    $dashScopePlain = $null
  }

  return [int]$exitCode
}

if ($MyInvocation.InvocationName -ne '.') {
  exit (Invoke-LiveModelSmoke -SetupSecrets:$SetupSecrets)
}
