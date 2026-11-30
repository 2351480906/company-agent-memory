param(
    [Parameter(Mandatory = $true)][string]$InputPath,
    [ValidateSet('flash','basic','standard','advanced')][string]$Tier = 'basic',
    [ValidateSet('auto','txt','ocr')][string]$OcrMode = 'auto',
    [ValidateSet('auto','modelscope','huggingface','local')][string]$ModelSource = 'auto',
    [string]$Pages = 'all',
    [string]$OutputDir = '',
    [switch]$UseDirectML,
    [switch]$All
)

$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$RuntimeRoot = Split-Path -Parent $ProjectRoot
$EnvironmentName = if ($UseDirectML) { '.venv_mineru_dml' } else { '.venv_mineru' }
$Python = Join-Path $RuntimeRoot "$EnvironmentName\Scripts\python.exe"
$MinerU = Join-Path $RuntimeRoot "$EnvironmentName\Scripts\mineru-kit.exe"
if (-not (Test-Path -LiteralPath $Python) -or -not (Test-Path -LiteralPath $MinerU)) {
    throw 'MinerU environment is missing. Run .\setup_env.ps1 first.'
}
$Source = (Resolve-Path -LiteralPath $InputPath).Path
$env:USERPROFILE = $RuntimeRoot
$env:MINERU_HOME = Join-Path $RuntimeRoot '.mineru_home'
$env:HF_HOME = Join-Path $RuntimeRoot '.mineru_models'
$env:MODELSCOPE_CACHE = Join-Path $RuntimeRoot '.modelscope_cache'
if ($UseDirectML) { $env:MINERU_MODEL_ONNX_DEVICE = 'gpu' }

$Arguments = @((Join-Path $ProjectRoot 'parse_pdfs_mineru.py'), $Source,
    '--mineru', $MinerU,
    '--tier', $Tier, '--ocr-mode', $OcrMode, '--pages', $Pages)
if ($ModelSource -ne 'auto') { $Arguments += @('--model-source', $ModelSource) }
if ($OutputDir) { $Arguments += @('--output', $OutputDir) }
if ($All) { $Arguments += '--all' }
& $Python @Arguments
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

if (Test-Path -LiteralPath $Source -PathType Leaf) {
    $Pdf = Get-Item -LiteralPath $Source
    $ResultRoot = if ($OutputDir) { $OutputDir } elseif ($Pdf.Directory.Name -ieq 'original') {
        Join-Path $Pdf.Directory.Parent.FullName 'parsed'
    } else { Join-Path $Pdf.Directory.FullName 'parsed' }
    $Suffix = if ($Pages -eq 'all') { '' } else {
        '__pages_' + $Pages.Replace(',', '_').Replace('-', 'to') + '__' + $Tier + '_' + $OcrMode
    }
    $Result = Join-Path $ResultRoot ($Pdf.BaseName + $Suffix)
    & $Python (Join-Path $ProjectRoot 'verify_mineru_output.py') $Source $Result --strict
    $QualityExitCode = $LASTEXITCODE
    & $Python (Join-Path $ProjectRoot 'make_hybrid_markdown.py') $Source $Result
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    if ($QualityExitCode -ne 0) { exit $QualityExitCode }
}
