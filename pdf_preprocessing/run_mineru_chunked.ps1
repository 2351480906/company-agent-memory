param(
    [Parameter(Mandatory = $true)][string]$InputPath,
    [ValidateRange(1, 1000)][int]$ChunkSize = 50,
    [ValidateSet('flash','basic','standard','advanced')][string]$Tier = 'flash',
    [ValidateSet('auto','txt','ocr')][string]$OcrMode = 'txt',
    [ValidateSet('auto','modelscope','huggingface','local')][string]$ModelSource = 'auto',
    [string]$OutputDir = '',
    [switch]$UseDirectML,
    [switch]$MergeOnly
)

$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$RuntimeRoot = Split-Path -Parent $ProjectRoot
$EnvironmentName = if ($UseDirectML) { '.venv_mineru_dml' } else { '.venv_mineru' }
$Python = Join-Path $RuntimeRoot "$EnvironmentName\Scripts\python.exe"
$MinerU = Join-Path $RuntimeRoot "$EnvironmentName\Scripts\mineru-kit.exe"
if (-not (Test-Path -LiteralPath $Python)) { throw 'Python environment is missing. Run .\setup_env.ps1 first.' }
if (-not $MergeOnly -and -not (Test-Path -LiteralPath $MinerU)) { throw 'MinerU is missing. Run .\setup_env.ps1 first.' }
$Source = (Resolve-Path -LiteralPath $InputPath).Path
$env:USERPROFILE = $RuntimeRoot
$env:MINERU_HOME = Join-Path $RuntimeRoot '.mineru_home'
$env:HF_HOME = Join-Path $RuntimeRoot '.mineru_models'
$env:MODELSCOPE_CACHE = Join-Path $RuntimeRoot '.modelscope_cache'
if ($UseDirectML) { $env:MINERU_MODEL_ONNX_DEVICE = 'gpu' }

$Arguments = @((Join-Path $ProjectRoot 'chunked_mineru.py'), $Source,
    '--chunk-size', "$ChunkSize", '--tier', $Tier, '--ocr-mode', $OcrMode,
    '--mineru', $MinerU)
if ($ModelSource -ne 'auto') { $Arguments += @('--model-source', $ModelSource) }
if ($OutputDir) { $Arguments += @('--output', $OutputDir) }
if ($MergeOnly) { $Arguments += '--merge-only' }
& $Python @Arguments
exit $LASTEXITCODE
