<#
.SYNOPSIS
    Download, show, or verify local MinerU 4.x model weights under ..\.mineru_home\models.

.DESCRIPTION
    Model weights (~1.5 GB) are intentionally excluded from Git. Run this script once
    after setup_env.ps1 to download the required ONNX and VLM (GGUF) weights from
    ModelScope (recommended in mainland China) or HuggingFace.

    Tier guide:
      - basic    : MinerU-4_models_onnx (for flash / basic parsing of native PDFs)
      - standard : MinerU-4_models_onnx + MinerU2.5-Pro-2605-1.2B-GGUF
                   (recommended; covers both native flash and scanned standard+ocr PDFs)

.EXAMPLE
    # Check local model readiness without downloading
    powershell -NoProfile -ExecutionPolicy Bypass -File .\download_mineru_models.ps1 -ShowOnly

.EXAMPLE
    # Download full standard bundle from ModelScope and verify
    powershell -NoProfile -ExecutionPolicy Bypass -File .\download_mineru_models.ps1 -Tier standard -Source modelscope

.EXAMPLE
    # Verify existing local models only (offline)
    powershell -NoProfile -ExecutionPolicy Bypass -File .\download_mineru_models.ps1 -VerifyOnly -Tier standard
#>
param(
    [ValidateSet('basic', 'standard')][string]$Tier = 'standard',
    [ValidateSet('modelscope', 'huggingface', 'auto')][string]$Source = 'modelscope',
    [ValidateSet('onnx', 'auto', 'torch')][string]$SmallBackend = 'onnx',
    [ValidateSet('llama-cpp', 'auto', 'vllm', 'lmdeploy', 'mlx')][string]$VlmEngine = 'llama-cpp',
    [string]$Repo = '',
    [switch]$UseDirectML,
    [switch]$ShowOnly,
    [switch]$VerifyOnly,
    [switch]$SkipVerify,
    [switch]$VerboseOutput
)

$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$RuntimeRoot = Split-Path -Parent $ProjectRoot
$EnvironmentName = if ($UseDirectML) { '.venv_mineru_dml' } else { '.venv_mineru' }
$MinerU = Join-Path $RuntimeRoot "$EnvironmentName\Scripts\mineru-kit.exe"

if (-not (Test-Path -LiteralPath $MinerU)) {
    throw "MinerU executable not found at $MinerU. Run .\setup_env.ps1 first."
}

$MineruHome = Join-Path $RuntimeRoot '.mineru_home'
New-Item -ItemType Directory -Path $MineruHome -Force | Out-Null

$env:USERPROFILE = $RuntimeRoot
$env:MINERU_HOME = $MineruHome
$env:HF_HOME = Join-Path $RuntimeRoot '.mineru_models'
$env:MODELSCOPE_CACHE = Join-Path $RuntimeRoot '.modelscope_cache'

if ($Source -ne 'auto') {
    $env:MINERU_MODEL_SOURCE = $Source
    $ConfigPath = Join-Path $MineruHome 'config.yaml'
    if (-not (Test-Path -LiteralPath $ConfigPath) -or $PSBoundParameters.ContainsKey('Source')) {
        $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
        [System.IO.File]::WriteAllText($ConfigPath, "model:`n  source: $Source`n", $utf8NoBom)
    }
}

Write-Host "MINERU_HOME = $MineruHome"
Write-Host "Models dir  = $(Join-Path $MineruHome 'models')"

if ($ShowOnly) {
    $showArgs = @('models', 'show', '--small-backend', $SmallBackend, '--vlm-engine', $VlmEngine)
    & $MinerU @showArgs
    exit $LASTEXITCODE
}

if (-not $VerifyOnly) {
    $dlArgs = @('models', 'download', '--source', $Source)
    if ($Repo) {
        $dlArgs += $Repo
    } else {
        $dlArgs += @('--tier', $Tier, '--small-backend', $SmallBackend, '--vlm-engine', $VlmEngine)
    }
    if ($VerboseOutput) { $dlArgs += '--verbose' }
    Write-Host "Running: mineru-kit $($dlArgs -join ' ')"
    & $MinerU @dlArgs
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

if (-not $SkipVerify -or $VerifyOnly) {
    $verifyArgs = @('models', 'verify')
    if ($Repo) {
        $verifyArgs += $Repo
    } else {
        $verifyArgs += @('--tier', $Tier, '--small-backend', $SmallBackend, '--vlm-engine', $VlmEngine)
    }
    Write-Host "Running: mineru-kit $($verifyArgs -join ' ')"
    & $MinerU @verifyArgs
    exit $LASTEXITCODE
}
