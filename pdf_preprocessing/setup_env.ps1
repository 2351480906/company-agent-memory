<#
.SYNOPSIS
    Initialize local Python virtual environments (.venv_mineru / .venv_mineru_dml)
    and MinerU runtime configuration under the parent workspace directory.

.EXAMPLE
    # Install default environment (.venv_mineru)
    powershell -NoProfile -ExecutionPolicy Bypass -File .\setup_env.ps1

.EXAMPLE
    # Install both default and DirectML environments using a China PyPI mirror
    powershell -NoProfile -ExecutionPolicy Bypass -File .\setup_env.ps1 -Target all -IndexUrl https://pypi.tuna.tsinghua.edu.cn/simple
#>
param(
    [ValidateSet('default', 'dml', 'all')][string]$Target = 'default',
    [string]$PythonExe = '',
    [ValidateSet('modelscope', 'huggingface')][string]$ModelSource = 'modelscope',
    [string]$IndexUrl = '',
    [switch]$Recreate
)

$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$RuntimeRoot = Split-Path -Parent $ProjectRoot
$MineruHome = Join-Path $RuntimeRoot '.mineru_home'
$UvCache = Join-Path $RuntimeRoot '.mineru_cache'
$LocalUv = Join-Path $RuntimeRoot '.mineru_tools\bin\uv.exe'

function Resolve-UvPath {
    if (Test-Path -LiteralPath $LocalUv) { return $LocalUv }
    $cmd = Get-Command uv -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    return $null
}

function Resolve-BasePython {
    param([string]$Requested)
    if ($Requested) {
        if (-not (Test-Path -LiteralPath $Requested)) {
            throw "Specified Python executable not found: $Requested"
        }
        return (Resolve-Path -LiteralPath $Requested).Path
    }
    $localPythons = Get-ChildItem -Path (Join-Path $RuntimeRoot '.mineru_python') -Filter 'python.exe' -Recurse -ErrorAction SilentlyContinue
    if ($localPythons) {
        return $localPythons[0].FullName
    }
    foreach ($candidate in @('python', 'py')) {
        $cmd = Get-Command $candidate -ErrorAction SilentlyContinue
        if ($cmd) { return $cmd.Source }
    }
    throw 'Python 3.12+ not found. Install Python 3.12+ or pass -PythonExe <path\to\python.exe>.'
}

function Assert-PythonVersion {
    param([string]$PyExe)
    $ver = & $PyExe -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')"
    if ($LASTEXITCODE -ne 0) { throw "Failed to query Python version from: $PyExe" }
    $parts = $ver.Trim().Split('.')
    $major = [int]$parts[0]
    $minor = [int]$parts[1]
    if ($major -ne 3 -or $minor -lt 11 -or $minor -ge 15) {
        throw "Unsupported Python version $ver (MinerU 4.2.3 requires Python >=3.11,<3.15; Python 3.12 is recommended)."
    }
    Write-Host "Using base Python $ver ($PyExe)"
}

function Install-Venv {
    param(
        [string]$EnvDirName,
        [string]$ReqFile,
        [string]$UvExe,
        [string]$BasePython
    )
    $VenvDir = Join-Path $RuntimeRoot $EnvDirName
    if ($Recreate -and (Test-Path -LiteralPath $VenvDir)) {
        Write-Host "Removing existing environment: $VenvDir"
        Remove-Item -LiteralPath $VenvDir -Recurse -Force
    }

    if (-not (Test-Path -LiteralPath (Join-Path $VenvDir 'Scripts\python.exe'))) {
        Write-Host "Creating virtual environment: $VenvDir"
        if ($UvExe) {
            $env:UV_CACHE_DIR = $UvCache
            if ($BasePython) {
                & $UvExe venv --python $BasePython $VenvDir
            } else {
                & $UvExe venv --python 3.12 $VenvDir
            }
            if ($LASTEXITCODE -ne 0) { throw "uv venv failed for $VenvDir" }
        } else {
            & $BasePython -m venv $VenvDir
            if ($LASTEXITCODE -ne 0) { throw "python -m venv failed for $VenvDir" }
        }
    } else {
        Write-Host "Reusing existing virtual environment: $VenvDir"
    }

    $VenvPython = Join-Path $VenvDir 'Scripts\python.exe'
    $ReqPath = Join-Path $ProjectRoot $ReqFile
    Write-Host "Installing dependencies from $ReqFile into $EnvDirName ..."
    if ($UvExe) {
        $env:UV_CACHE_DIR = $UvCache
        $uvArgs = @('pip', 'install', '--python', $VenvPython, '-r', $ReqPath)
        if ($IndexUrl) { $uvArgs += @('--index-url', $IndexUrl) }
        & $UvExe @uvArgs
        if ($LASTEXITCODE -ne 0) { throw "uv pip install failed for $EnvDirName" }
    } else {
        $pipArgs = @('-m', 'pip', 'install', '-r', $ReqPath)
        if ($IndexUrl) { $pipArgs += @('-i', $IndexUrl) }
        & $VenvPython @pipArgs
        if ($LASTEXITCODE -ne 0) { throw "pip install failed for $EnvDirName" }
    }

    $MineruExe = Join-Path $VenvDir 'Scripts\mineru-kit.exe'
    if (-not (Test-Path -LiteralPath $MineruExe)) {
        throw "Installation finished, but mineru-kit.exe was not found at $MineruExe"
    }
    Write-Host "Environment ready: $VenvDir"
}

$UvPath = Resolve-UvPath
$BasePy = $null
$LocalPyCandidate = Get-ChildItem -Path (Join-Path $RuntimeRoot '.mineru_python') -Filter 'python.exe' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
if ($PythonExe) {
    $BasePy = Resolve-BasePython -Requested $PythonExe
    Assert-PythonVersion -PyExe $BasePy
} elseif ($LocalPyCandidate) {
    $BasePy = $LocalPyCandidate.FullName
    Assert-PythonVersion -PyExe $BasePy
} elseif (-not $UvPath) {
    $BasePy = Resolve-BasePython -Requested ''
    Assert-PythonVersion -PyExe $BasePy
}
if ($UvPath) {
    Write-Host "Using uv: $UvPath"
}

New-Item -ItemType Directory -Path $MineruHome -Force | Out-Null
$ConfigPath = Join-Path $MineruHome 'config.yaml'
if (-not (Test-Path -LiteralPath $ConfigPath) -or $PSBoundParameters.ContainsKey('ModelSource')) {
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($ConfigPath, "model:`n  source: $ModelSource`n", $utf8NoBom)
    Write-Host "Wrote MinerU config: $ConfigPath (source=$ModelSource)"
}

if ($Target -in @('default', 'all')) {
    Install-Venv -EnvDirName '.venv_mineru' -ReqFile 'requirements.txt' -UvExe $UvPath -BasePython $BasePy
}
if ($Target -in @('dml', 'all')) {
    Install-Venv -EnvDirName '.venv_mineru_dml' -ReqFile 'requirements-dml.txt' -UvExe $UvPath -BasePython $BasePy
}

Write-Host ''
Write-Host 'Next step: download and verify MinerU model weights:'
Write-Host "  powershell -NoProfile -ExecutionPolicy Bypass -File .\download_mineru_models.ps1 -Tier standard -Source $ModelSource"
