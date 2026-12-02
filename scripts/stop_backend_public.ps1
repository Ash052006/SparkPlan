<#
.SYNOPSIS
    Stop the backend and Cloudflare Quick Tunnel started by start_backend_public.

.DESCRIPTION
    Only stops processes recorded in .public-demo/state.json whose command line
    still matches SparkPlan/cloudflared. A backend that was already running before
    the script started is left untouched.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Root = Split-Path -Parent $ScriptDir
$StateDir = Join-Path $Root ".public-demo"
$StateFile = Join-Path $StateDir "state.json"
$PublicUrlFile = Join-Path $StateDir "public_url.txt"

function Write-Step {
    param([string]$Message)
    Write-Host "[sparkplan] $Message"
}

function Get-ProcessCommandLine {
    param([int]$ProcessId)
    try {
        $process = Get-CimInstance Win32_Process -Filter "ProcessId = $ProcessId" -ErrorAction Stop
        if ($process) {
            return [string]$process.CommandLine
        }
    } catch {
        return $null
    }
    return $null
}

function Stop-RecordedProcess {
    param(
        [int]$ProcessId,
        [string]$ExpectedPattern,
        [string]$Label
    )

    $process = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
    if (-not $process) {
        Write-Step "$Label is not running (PID $ProcessId)."
        return
    }

    $commandLine = Get-ProcessCommandLine -ProcessId $ProcessId
    if (-not $commandLine -or $commandLine -notmatch $ExpectedPattern) {
        Write-Step "Skipping $Label PID ${ProcessId}: command line does not match '$ExpectedPattern'."
        return
    }

    try {
        Stop-Process -Id $ProcessId -Force -ErrorAction Stop
        Write-Step "Stopped $Label (PID $ProcessId)."
    } catch {
        Write-Step "Could not stop $Label PID ${ProcessId}: $($_.Exception.Message)"
    }
}

if (-not (Test-Path $StateFile)) {
    Write-Step "No state file at $StateFile. Nothing to stop."
    exit 0
}

$state = Get-Content $StateFile -Raw | ConvertFrom-Json

if ($state.tunnel -and $state.tunnel.pid) {
    Stop-RecordedProcess -ProcessId ([int]$state.tunnel.pid) -ExpectedPattern "cloudflared" -Label "Cloudflare tunnel"
}

if ($state.backend -and $state.backend.pid) {
    if ([bool]$state.backend.started_by_script) {
        Stop-RecordedProcess -ProcessId ([int]$state.backend.pid) -ExpectedPattern "uvicorn" -Label "SparkPlan backend"
        if ($state.backend.launcher_pid -and ([int]$state.backend.launcher_pid -ne [int]$state.backend.pid)) {
            Stop-RecordedProcess -ProcessId ([int]$state.backend.launcher_pid) -ExpectedPattern "uvicorn" -Label "backend launcher"
        }
    } else {
        Write-Step "Backend PID $($state.backend.pid) was already running before the script; leaving it untouched."
    }
}

Remove-Item $StateFile -Force -ErrorAction SilentlyContinue
Remove-Item $PublicUrlFile -Force -ErrorAction SilentlyContinue

Write-Host ""
Write-Step "Public access removed. Local services that the script did not start are still running."
