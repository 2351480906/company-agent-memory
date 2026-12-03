[CmdletBinding()]
param(
  [string]$HostConfigPath,
  [string]$WorkspaceId,
  [int]$ApiPort = 4318,
  [switch]$SetupSecrets
)

function Invoke-WorkbenchWithModels {
  [CmdletBinding()]
  param(
    [string]$HostConfigPath,
    [string]$WorkspaceId,
    [int]$ApiPort = 4318,
    [switch]$SetupSecrets
  )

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

  if ([string]::IsNullOrWhiteSpace($HostConfigPath) -or -not (Test-Path -LiteralPath $HostConfigPath -PathType Leaf)) {
    throw 'Pass -HostConfigPath with the trusted local workbench host config.'
  }
  if ($ApiPort -lt 1 -or $ApiPort -gt 65535) { throw 'ApiPort must be between 1 and 65535.' }
  if ([string]::IsNullOrWhiteSpace($WorkspaceId)) { $WorkspaceId = Read-Host 'DashScope Beijing Workspace ID' }
  if ($WorkspaceId -notmatch '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$') { throw 'Invalid DashScope Workspace ID.' }

  if ([string]::IsNullOrWhiteSpace($env:DEEPSEEK_API_KEY) -and -not (Test-Path -LiteralPath $deepSeekCredentialPath -PathType Leaf)) {
    throw "DeepSeek API key is missing. Set DEEPSEEK_API_KEY or run: .\scripts\run-workbench-with-models.ps1 -SetupSecrets"
  }
  if ([string]::IsNullOrWhiteSpace($env:QWEN_EMBEDDING_API_KEY) -and -not (Test-Path -LiteralPath $dashScopeCredentialPath -PathType Leaf)) {
    throw "DashScope API key is missing. Set QWEN_EMBEDDING_API_KEY or run: .\scripts\run-workbench-with-models.ps1 -SetupSecrets"
  }
  if (-not (Get-Command pnpm.cmd -ErrorAction SilentlyContinue)) { throw 'pnpm.cmd was not found. Install pnpm, then reopen PowerShell.' }

  $hostConfig = Get-Content -LiteralPath $HostConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
  $hostConfig | Add-Member -NotePropertyName allow_model_outbound -NotePropertyValue $true -Force
  $hostConfig | Add-Member -NotePropertyName embedding_provider -NotePropertyValue 'dashscope' -Force
  $configDirectory = Join-Path $env:TEMP 'CompanyAgentMemory'
  New-Item -ItemType Directory -Path $configDirectory -Force | Out-Null
  $configCopyPath = Join-Path $configDirectory ("workbench-host-{0}.json" -f [guid]::NewGuid().ToString('N'))
  $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
  [System.IO.File]::WriteAllText($configCopyPath, ($hostConfig | ConvertTo-Json -Depth 50), $utf8NoBom)

  $environmentNames = @(
    'DEEPSEEK_API_KEY', 'QWEN_EMBEDDING_API_KEY', 'QWEN_EMBEDDING_MODEL',
    'QWEN_EMBEDDING_WORKSPACE_ID', 'QWEN_EMBEDDING_REVISION', 'QWEN_EMBEDDING_DIMENSIONS',
    'QWEN_EMBEDDING_RUNTIME', 'COMPANY_AGENT_HOST_CONFIG', 'WORKBENCH_API_PORT'
  )
  $previousEnvironment = @{}
  foreach ($name in $environmentNames) { $previousEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }

  $deepSeekPlain = $null
  $dashScopePlain = $null
  $exitCode = 1
  try {
    $deepSeekPlain = $env:DEEPSEEK_API_KEY
    if ([string]::IsNullOrWhiteSpace($deepSeekPlain)) { $deepSeekPlain = (Import-Clixml -LiteralPath $deepSeekCredentialPath).GetNetworkCredential().Password }
    $dashScopePlain = $env:QWEN_EMBEDDING_API_KEY
    if ([string]::IsNullOrWhiteSpace($dashScopePlain)) { $dashScopePlain = (Import-Clixml -LiteralPath $dashScopeCredentialPath).GetNetworkCredential().Password }
    $env:DEEPSEEK_API_KEY = $deepSeekPlain
    $env:QWEN_EMBEDDING_API_KEY = $dashScopePlain
    $env:QWEN_EMBEDDING_MODEL = 'qwen3.7-text-embedding'
    $env:QWEN_EMBEDDING_WORKSPACE_ID = $WorkspaceId
    $env:QWEN_EMBEDDING_REVISION = 'qwen3.7-text-embedding-dashscope-beijing'
    $env:QWEN_EMBEDDING_DIMENSIONS = '1024'
    $env:QWEN_EMBEDDING_RUNTIME = 'dashscope'
    $env:COMPANY_AGENT_HOST_CONFIG = $configCopyPath
    $env:WORKBENCH_API_PORT = [string]$ApiPort

    $repositoryRoot = Split-Path -Parent $PSScriptRoot
    Push-Location $repositoryRoot
    try {
      Write-Host 'Starting the local workbench with DeepSeek chat and DashScope qwen3.7 embeddings.'
      Write-Host 'This enables model outbound for the local host; source text and queries will be sent to those providers.'
      & pnpm.cmd workbench:dev
      $exitCode = $LASTEXITCODE
    }
    finally {
      Pop-Location
    }
  }
  finally {
    foreach ($name in $environmentNames) {
      $prior = $previousEnvironment[$name]
      if ($null -eq $prior) { [Environment]::SetEnvironmentVariable($name, $null, 'Process') }
      else { [Environment]::SetEnvironmentVariable($name, $prior, 'Process') }
    }
    $deepSeekPlain = $null
    $dashScopePlain = $null
    Remove-Item -LiteralPath $configCopyPath -Force -ErrorAction SilentlyContinue
  }
  return [int]$exitCode
}

if ($MyInvocation.InvocationName -ne '.') {
  exit (Invoke-WorkbenchWithModels -HostConfigPath $HostConfigPath -WorkspaceId $WorkspaceId -ApiPort $ApiPort -SetupSecrets:$SetupSecrets)
}
