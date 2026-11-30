<#
.SYNOPSIS
    Start the local FastAPI PDF auto-ingest & dataset deduplication service (127.0.0.1:8765).

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File .\start_pdf_service.ps1
#>
param(
    [string]$BindHost = '127.0.0.1',
    [int]$Port = 8765,
    [string]$DatasetRoot = ''
)

$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$RuntimeRoot = Split-Path -Parent $ProjectRoot
$Python = Join-Path $RuntimeRoot '.venv_mineru\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $Python)) {
    throw 'Python environment .venv_mineru is missing. Run .\setup_env.ps1 first.'
}

$env:USERPROFILE = $RuntimeRoot
$env:MINERU_HOME = Join-Path $RuntimeRoot '.mineru_home'
$env:HF_HOME = Join-Path $RuntimeRoot '.mineru_models'
$env:MODELSCOPE_CACHE = Join-Path $RuntimeRoot '.modelscope_cache'
$env:PDF_SERVICE_HOST = $BindHost
$env:PDF_SERVICE_PORT = "$Port"
if ($DatasetRoot) {
    $env:PDF_DATASET_ROOT = (Resolve-Path -LiteralPath $DatasetRoot).Path
}

Write-Host "Starting PDF Auto-Ingest Service at http://${BindHost}:${Port}"
Write-Host "Health check: http://${BindHost}:${Port}/api/pdf/health"
& $Python (Join-Path $ProjectRoot 'pdf_ingest_server.py')
exit $LASTEXITCODE
